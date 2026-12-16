use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};

use super::caps::{Capabilities, VideoEncoderKind};
use super::visual::{
    fit_canvas_chain, image_video_chain_rotated, should_blur_background_rotated,
    slide_lavfi_spec, slide_video_chain,
};
use crate::project::{resolve_timeline, Clip, MusicTrack, Project, ResolvedTimeline};

/// Speed/quality preset controlling encoder tuning flags.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ExportPreset {
    /// Quickest export: NVENC `p4` without lookahead/AQ overhead (`veryfast` on CPU).
    Fast,
    /// Good speed with HQ tuning: NVENC `p4 -tune hq` with lookahead & AQ (`fast` on CPU).
    #[default]
    Balanced,
    /// Highest quality, slowest: NVENC `p6 -tune hq` with lookahead & AQ (`medium` on CPU).
    Quality,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExportSettings {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    /// `"h264"` or `"hevc"`.
    pub codec: String,
    /// NVENC constant-quality target; lower is better quality.
    pub quality: u32,
    pub bitrate_mbps: u32,
    pub audio_bitrate_kbps: u32,
    /// Decode with NVDEC. Frames still round-trip to system memory for the CPU
    /// `xfade`, so this is a measured win rather than an assumed one.
    pub use_nvdec: bool,
    /// Speed/quality encoder preset (defaults to `Balanced` when omitted).
    #[serde(default)]
    pub preset: ExportPreset,
}

impl Default for ExportSettings {
    fn default() -> Self {
        Self {
            output_path: String::new(),
            width: 3840,
            height: 2160,
            fps: 30.0,
            codec: "h264".into(),
            quality: 19,
            bitrate_mbps: 45,
            audio_bitrate_kbps: 384,
            use_nvdec: false,
            preset: ExportPreset::Balanced,
        }
    }
}

pub struct BuiltCommand {
    pub args: Vec<String>,
    pub total_duration: f64,
}

impl BuiltCommand {
    /// Move the filtergraph out of the argument vector and into a file.
    ///
    /// Windows caps an entire command line at 32,767 characters, and the graph
    /// for a timeline of more than a few dozen clips blows past that on its own
    /// — `CreateProcess` then fails with "The filename or extension is too
    /// long." `-/filter_complex` makes ffmpeg read the graph from `path`
    /// instead, which takes the timeline length out of the command line budget
    /// entirely.
    ///
    /// Returns the graph text, which the caller must write to `path` before
    /// spawning ffmpeg. The graph never contains file paths (inputs are
    /// referenced by index), so it needs no escaping.
    pub fn use_filter_script(&mut self, path: &str) -> Option<String> {
        let idx = self.args.iter().position(|a| a == "-filter_complex")?;
        let graph = self.args.get(idx + 1)?.clone();
        self.args[idx] = "-/filter_complex".into();
        self.args[idx + 1] = path.to_string();
        Some(graph)
    }
}

pub(crate) const SAMPLE_RATE: u32 = 48000;
pub(crate) const LOUDNORM_FILTER: &str = "loudnorm=I=-16:TP=-1.5:LRA=11";
pub(crate) const DUCK_SIDECHAIN_FILTER: &str =
    "sidechaincompress=threshold=0.03:ratio=4:attack=50:release=400";

/// FFmpeg video transpose filter for manual 90° clockwise rotation steps.
/// Applied before `scale`/`pad` so rotated clips fit the target aspect ratio.
pub(crate) fn rotation_filter(rotation: u16) -> Option<&'static str> {
    match rotation % 360 {
        90 => Some("transpose=1"),
        180 => Some("transpose=1,transpose=1"),
        270 => Some("transpose=2"),
        _ => None,
    }
}

/// FFmpeg audio tempo filter chain for supported speed presets (`0.5`, `1.0`, `2.0`, `4.0`).
pub(crate) fn atempo_filter(speed: f64) -> Option<&'static str> {
    if (speed - 0.5).abs() < 1e-6 {
        Some("atempo=0.5")
    } else if (speed - 2.0).abs() < 1e-6 {
        Some("atempo=2.0")
    } else if (speed - 4.0).abs() < 1e-6 {
        Some("atempo=2.0,atempo=2.0")
    } else {
        None
    }
}

/// Video speed PTS expression suffix (e.g. `,setpts=PTS/2`) when `speed != 1.0`.
pub(crate) fn video_speed_suffix(clip: &Clip) -> String {
    let speed = clip.effective_speed();
    if (speed - 1.0).abs() > 1e-6 {
        format!(",setpts=PTS/{}", fmt(speed))
    } else {
        String::new()
    }
}

/// Audio speed (`atempo`) and per-clip volume (`volume=<v>`) suffix for non-silent clip audio.
pub(crate) fn clip_audio_effects(clip: &Clip) -> String {
    let mut out = String::new();
    if let Some(atempo) = atempo_filter(clip.effective_speed()) {
        out.push(',');
        out.push_str(atempo);
    }
    let vol = clip.effective_volume();
    if (vol - 1.0).abs() > 1e-6 {
        out.push_str(&format!(",volume={}", fmt(vol)));
    }
    out
}

/// Mix `[music]` with the timeline clip audio stream `clip_label`, optionally
/// sidechain-ducking the music underneath active clip audio, producing `[aout]`.
pub(crate) fn mix_music_filters(clip_label: &str, music: &MusicTrack) -> Vec<String> {
    if music.duck_music {
        vec![
            format!("[{clip_label}]asplit=2[clip_mix][clip_sc]"),
            format!("[music][clip_sc]{DUCK_SIDECHAIN_FILTER}[music_ducked]"),
            // normalize=0 keeps amix from halving the clip audio when music joins.
            "[clip_mix][music_ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]"
                .to_string(),
        ]
    } else {
        vec![format!(
            "[{clip_label}][music]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]"
        )]
    }
}

/// Build ffmpeg arguments to extract a single crisp cover/thumbnail frame at
/// timeline position `time` into `output_path` (PNG or JPEG).
pub fn capture_frame_args(project: &Project, time: f64, output_path: &str) -> Result<Vec<String>> {
    if output_path.trim().is_empty() {
        return Err(anyhow!("No output path provided for the cover image."));
    }
    let resolved = resolve_timeline(project);
    if resolved.clips.is_empty() {
        return Err(anyhow!("The timeline is empty - add some clips first."));
    }

    let t = if time.is_finite() {
        time.clamp(0.0, resolved.total_duration.max(0.0))
    } else {
        0.0
    };

    // Find which clip is visually dominant at `t`. During an overlap, pick the
    // incoming clip once the transition is at least halfway through.
    let mut active_idx: Option<usize> = None;
    for (i, layout) in resolved.clips.iter().enumerate() {
        if t >= layout.start && t < layout.end {
            if active_idx.is_none() {
                active_idx = Some(i);
            } else if let Some(tr) = resolved
                .boundaries
                .get(i - 1)
                .and_then(|b| b.transition.as_ref())
            {
                let p = if tr.duration > 0.0 {
                    (t - layout.start) / tr.duration
                } else {
                    1.0
                };
                if p >= 0.5 {
                    active_idx = Some(i);
                }
            }
        }
    }
    let idx = active_idx.unwrap_or(resolved.clips.len() - 1);
    let layout = &resolved.clips[idx];
    let clip = &project.timeline[idx];
    let w = project.settings.width.max(2);
    let h = project.settings.height.max(2);
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-v".into(),
        "error".into(),
        "-y".into(),
    ];

    if let Some(slide) = clip.slide.as_ref() {
        // Generated title/chapter/ending slide: render it and grab the frame
        // at the requested offset.
        let fps = if project.settings.fps > 0.0 { project.settings.fps } else { 30.0 };
        let clip_len = (layout.end - layout.start).max(0.1);
        let offset = (t - layout.start).clamp(0.0, (clip_len - 1.0 / fps).max(0.0));
        let chain = slide_video_chain(0, slide, clip_len, w, h, fps);
        args.extend([
            "-f".into(),
            "lavfi".into(),
            "-i".into(),
            slide_lavfi_spec(slide, w, h, fps),
            "-filter_complex".into(),
            format!("{chain},trim=start={},setpts=PTS-STARTPTS[cover]", fmt(offset)),
            "-map".into(),
            "[cover]".into(),
            "-frames:v".into(),
            "1".into(),
        ]);
    } else {
        let media = project
            .media_for(&clip.media_id)
            .ok_or_else(|| anyhow!("Clip references media that is no longer in the project."))?;
        let rotation = clip.effective_rotation();
        let blur = should_blur_background_rotated(
            media,
            rotation,
            w,
            h,
            project.settings.blur_vertical_background,
        );

        if !media.is_image() {
            let speed = clip.effective_speed();
            let raw_src_time = clip.in_point + (t - layout.start).max(0.0) * speed;
            // Back off slightly from exact `out_point` so seeking at timeline end still decodes a frame.
            let max_src = (clip.out_point - 0.001).max(clip.in_point);
            let src_time = raw_src_time.clamp(clip.in_point, max_src);
            args.push("-ss".into());
            args.push(fmt(src_time));
        }
        args.push("-i".into());
        args.push(media.path.clone());
        args.push("-frames:v".into());
        args.push("1".into());

        if blur {
            let rot = rotation_filter(rotation)
                .map(|r| format!("{r},"))
                .unwrap_or_default();
            let prefix = format!("[0:v:0]{rot}");
            let fitted = fit_canvas_chain(&prefix, w, h, true, "cover");
            args.push("-filter_complex".into());
            args.push(format!("{fitted}[cover]"));
            args.push("-map".into());
            args.push("[cover]".into());
        } else {
            let mut vf_parts: Vec<String> = Vec::new();
            if let Some(rot) = rotation_filter(rotation) {
                vf_parts.push(rot.to_string());
            }
            vf_parts.push(format!(
                "scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1"
            ));
            args.push("-vf".into());
            args.push(vf_parts.join(","));
        }
    }

    let lower = output_path.to_ascii_lowercase();
    if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        args.push("-q:v".into());
        args.push("2".into());
    }
    args.push(output_path.to_string());
    Ok(args)
}

/// Format a float for a filtergraph without scientific notation or a long tail
/// of float noise, which ffmpeg's parser rejects or misreads.
pub(crate) fn fmt(v: f64) -> String {
    let s = format!("{:.6}", v);
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s.is_empty() || s == "-" {
        "0".to_string()
    } else {
        s.to_string()
    }
}

/// The video encoder flags, shared by the single-pass export and by every
/// segment of a segmented export.
///
/// Segments are concatenated with `-c:v copy`, which requires every segment to
/// carry identical codec parameters — so this must be the only place these
/// flags are decided.
pub fn video_encoder_args(caps: &Capabilities, settings: &ExportSettings, fps: f64) -> Vec<String> {
    let mut args: Vec<String> = Vec::new();
    let prefer_hevc = settings.codec.eq_ignore_ascii_case("hevc");
    let encoder = caps.video_encoder(prefer_hevc);
    args.push("-c:v".into());
    args.push(encoder.into());

    match caps.encoder_kind(prefer_hevc) {
        VideoEncoderKind::Nvenc => {
            let nvenc_preset = match settings.preset {
                ExportPreset::Fast | ExportPreset::Balanced => "p4",
                ExportPreset::Quality => "p6",
            };
            let profile = if prefer_hevc { "main" } else { "high" };

            args.push("-preset".into());
            args.push(nvenc_preset.into());
            if !matches!(settings.preset, ExportPreset::Fast) {
                args.push("-tune".into());
                args.push("hq".into());
            }
            args.extend(
                ["-rc", "vbr", "-profile:v", profile]
                    .iter()
                    .map(|s| s.to_string()),
            );
            args.push("-cq".into());
            args.push(settings.quality.to_string());
            args.push("-b:v".into());
            args.push(format!("{}M", settings.bitrate_mbps));
            args.push("-maxrate".into());
            args.push(format!("{}M", (settings.bitrate_mbps as f64 * 1.5) as u32));
            args.push("-bufsize".into());
            args.push(format!("{}M", settings.bitrate_mbps * 3));

            if !matches!(settings.preset, ExportPreset::Fast) {
                args.push("-bf".into());
                args.push("3".into());
                if caps.b_ref_mode {
                    args.push("-b_ref_mode".into());
                    args.push("middle".into());
                }
                args.extend(
                    [
                        "-rc-lookahead",
                        "20",
                        "-spatial-aq",
                        "1",
                        "-aq-strength",
                        "8",
                        "-temporal-aq",
                        "1",
                    ]
                    .iter()
                    .map(|s| s.to_string()),
                );
            }
        }
        VideoEncoderKind::VideoToolbox => {
            let profile = if prefer_hevc { "main" } else { "high" };
            args.extend(
                [
                    "-profile:v",
                    profile,
                    "-allow_sw",
                    "1",
                    "-realtime",
                    "0",
                ]
                .iter()
                .map(|s| s.to_string()),
            );

            match settings.preset {
                ExportPreset::Fast => {
                    args.extend(["-prio_speed", "1"].iter().map(|s| s.to_string()));
                }
                ExportPreset::Balanced => {
                    args.extend(["-prio_speed", "0"].iter().map(|s| s.to_string()));
                }
                ExportPreset::Quality => {
                    args.extend(
                        ["-prio_speed", "0", "-frames_before", "1", "-frames_after", "1"]
                            .iter()
                            .map(|s| s.to_string()),
                    );
                }
            }

            args.push("-b:v".into());
            args.push(format!("{}M", settings.bitrate_mbps));
            args.push("-maxrate".into());
            args.push(format!("{}M", (settings.bitrate_mbps as f64 * 1.5) as u32));
            args.push("-bufsize".into());
            args.push(format!("{}M", settings.bitrate_mbps * 3));

            if prefer_hevc {
                // `hvc1` tag ensures native playback in QuickTime, Finder, and iOS.
                args.extend(["-tag:v", "hvc1"].iter().map(|s| s.to_string()));
            }
        }
        VideoEncoderKind::Software => {
            // Software fallback keeps the export working without a usable hardware encoder.
            let sw_preset = match settings.preset {
                ExportPreset::Fast => "veryfast",
                ExportPreset::Balanced => "fast",
                ExportPreset::Quality => "medium",
            };
            args.push("-preset".into());
            args.push(sw_preset.into());
            args.push("-crf".into());
            args.push(settings.quality.to_string());
        }
    }

    args.push("-g".into());
    args.push(((fps * 4.0).round() as u32).to_string());
    args.push("-pix_fmt".into());
    args.push("yuv420p".into());
    args
}

/// The music chain and the `amix` that folds it under the clip audio.
///
/// `music_label` is the already-normalized clip audio to mix into, and the
/// result is left on `[aout]`.
pub fn music_filter_chain(music: &MusicTrack, music_input: usize, total: f64) -> Vec<String> {
    let fade_out_start = (total - music.fade_out).max(0.0);
    let mut chain = format!(
        "[{music_input}:a:0]atrim=start={},asetpts=PTS-STARTPTS,\
aformat=sample_fmts=fltp:sample_rates={SAMPLE_RATE}:channel_layouts=stereo,\
volume={}",
        fmt(music.start_offset),
        fmt(music.volume)
    );
    if music.fade_in > 0.0 {
        chain.push_str(&format!(",afade=t=in:st=0:d={}", fmt(music.fade_in)));
    }
    if music.fade_out > 0.0 {
        chain.push_str(&format!(
            ",afade=t=out:st={}:d={}",
            fmt(fade_out_start),
            fmt(music.fade_out)
        ));
    }
    // Pad with silence then hard-trim so a short music file still covers the
    // whole timeline and a long one is cut to length.
    chain.push_str(&format!(",apad,atrim=start=0:end={}[music]", fmt(total)));
    vec![chain]
}

/// Build the full ffmpeg argument vector for an export.
///
/// The graph is assembled pairwise from the resolved timeline: every boundary is
/// either an `xfade`/`acrossfade` pair or a `concat`, so hard cuts and
/// transitions can be freely interleaved.
pub fn build_export_args(
    project: &Project,
    resolved: &ResolvedTimeline,
    caps: &Capabilities,
    settings: &ExportSettings,
) -> Result<BuiltCommand> {
    if project.timeline.is_empty() {
        return Err(anyhow!("The timeline is empty - add some clips first."));
    }

    let has_any_transition = resolved.boundaries.iter().any(|b| b.transition.is_some());

    // `xfade` refuses 4:2:0 entirely; its pixel formats are 444/GBRP/GRAY only.
    // Normalising to yuv444p is therefore mandatory whenever a transition
    // exists, but pointless cost when every boundary is a hard cut.
    let work_format = if has_any_transition {
        "yuv444p"
    } else {
        "yuv420p"
    };

    let w = settings.width;
    let h = settings.height;
    let fps = settings.fps;

    let mut args: Vec<String> = vec!["-hide_banner".into(), "-y".into()];

    // ---- inputs -----------------------------------------------------------
    // One input per clip, even when two clips share a source file; duplicate
    // inputs are cheaper to reason about than `split` filters.
    let mut input_index: usize = 0;
    let mut clip_inputs: Vec<usize> = Vec::new();
    // Parallel list of extra silent inputs for clips that are muted or have no
    // audio stream, keeping the audio chain the same length as the video chain.
    let mut silent_inputs: Vec<Option<usize>> = Vec::new();

    for clip in &project.timeline {
        if let Some(slide) = clip.slide.as_ref() {
            args.push("-f".into());
            args.push("lavfi".into());
            args.push("-i".into());
            args.push(slide_lavfi_spec(slide, w, h, fps));
            clip_inputs.push(input_index);
            input_index += 1;
            continue;
        }

        let media = project
            .media_for(&clip.media_id)
            .ok_or_else(|| anyhow!("Clip references media that is no longer in the project."))?;

        if media.is_image() {
            args.push("-loop".into());
            args.push("1".into());
            args.push("-framerate".into());
            args.push(fmt(fps));
            args.push("-t".into());
            args.push(fmt(clip.duration()));
            args.push("-i".into());
            args.push(media.path.clone());
        } else {
            // `-hwaccel` is an input option, so it must be repeated before each -i.
            if settings.use_nvdec {
                args.push("-hwaccel".into());
                args.push("cuda".into());
            }
            args.push("-i".into());
            args.push(media.path.clone());
        }
        clip_inputs.push(input_index);
        input_index += 1;
    }

    for clip in &project.timeline {
        let has_real_audio = if clip.is_slide() {
            false
        } else {
            let media = project.media_for(&clip.media_id).unwrap();
            !media.is_image() && media.has_audio && !clip.muted
        };
        if has_real_audio {
            silent_inputs.push(None);
        } else {
            args.push("-f".into());
            args.push("lavfi".into());
            args.push("-i".into());
            args.push(format!(
                "anullsrc=channel_layout=stereo:sample_rate={SAMPLE_RATE}"
            ));
            silent_inputs.push(Some(input_index));
            input_index += 1;
        }
    }

    let music_input = project.music.as_ref().map(|m| {
        if m.loop_to_fit {
            args.push("-stream_loop".into());
            args.push("-1".into());
        }
        args.push("-i".into());
        args.push(m.path.clone());
        let idx = input_index;
        input_index += 1;
        idx
    });

    // ---- per-clip normalisation ------------------------------------------
    let mut graph: Vec<String> = Vec::new();

    for (i, clip) in project.timeline.iter().enumerate() {
        let src = clip_inputs[i];
        let dur = clip.duration();

        if let Some(slide) = clip.slide.as_ref() {
            let chain = slide_video_chain(src, slide, dur, w, h, fps);
            graph.push(format!("{chain},format={work_format}[v{i}]"));
        } else {
            let media = project.media_for(&clip.media_id).unwrap();
            let rotation = clip.effective_rotation();
            let rot_v = rotation_filter(rotation)
                .map(|r| format!(",{r}"))
                .unwrap_or_default();
            let blur = should_blur_background_rotated(
                media,
                rotation,
                w,
                h,
                project.settings.blur_vertical_background,
            );
            if media.is_image() {
                let chain = image_video_chain_rotated(
                    src,
                    dur,
                    w,
                    h,
                    fps,
                    clip.ken_burns,
                    blur,
                    &format!("i{i}"),
                    &rot_v,
                );
                graph.push(format!("{chain},format={work_format}[v{i}]"));
            } else {
                // Speed and manual rotation are applied before scale+pad (or
                // blurred backdrop fill) so mixed aspect ratios never stretch.
                // setsar/settb/fps satisfy xfade's requirement that both
                // inputs share size, SAR, timebase and constant fps.
                let speed_v = video_speed_suffix(clip);
                let prefix = format!(
                    "[{src}:v:0]trim=start={}:end={},setpts=PTS-STARTPTS{speed_v},fps={}{rot_v},",
                    fmt(clip.in_point),
                    fmt(clip.out_point),
                    fmt(fps),
                );
                let fitted = fit_canvas_chain(&prefix, w, h, blur, &format!("i{i}"));
                graph.push(format!(
                    "{fitted},trim=start=0:end={},setpts=PTS-STARTPTS,format={work_format},settb=AVTB[v{i}]",
                    fmt(dur)
                ));
            }
        }

        let a_fx = clip_audio_effects(clip);
        match silent_inputs[i] {
            Some(silent) => graph.push(format!(
                "[{silent}:a:0]atrim=start=0:end={},asetpts=PTS-STARTPTS,\
aformat=sample_fmts=fltp:sample_rates={SAMPLE_RATE}:channel_layouts=stereo[a{i}]",
                fmt(dur)
            )),
            None => graph.push(format!(
                "[{src}:a:0]atrim=start={}:end={},asetpts=PTS-STARTPTS,\
aformat=sample_fmts=fltp:sample_rates={SAMPLE_RATE}:channel_layouts=stereo{a_fx},\
apad,atrim=start=0:end={},asetpts=PTS-STARTPTS[a{i}]",
                fmt(clip.in_point),
                fmt(clip.out_point),
                fmt(dur)
            )),
        }
    }

    // ---- chain clips together --------------------------------------------
    let mut v_label = "v0".to_string();
    let mut a_label = "a0".to_string();
    // Running length of the accumulated output, which is what `xfade`'s offset
    // is measured against.
    let mut acc = project.timeline[0].duration();

    for (i, boundary) in resolved.boundaries.iter().enumerate() {
        let next_dur = project.timeline[i + 1].duration();
        let out_v = format!("vx{i}");
        let out_a = format!("ax{i}");

        match &boundary.transition {
            Some(t) => {
                // offset_k = (accumulated output length so far) - transition
                let offset = (acc - t.duration).max(0.0);
                graph.push(format!(
                    "[{v_label}][v{}]xfade=transition={}:duration={}:offset={}[{out_v}]",
                    i + 1,
                    t.kind,
                    fmt(t.duration),
                    fmt(offset)
                ));
                // acrossfade has no offset; it always splices at the end of its
                // first input, which lines up because each audio segment is
                // exactly as long as its video segment.
                graph.push(format!(
                    "[{a_label}][a{}]acrossfade=d={}:c1=tri:c2=tri[{out_a}]",
                    i + 1,
                    fmt(t.duration)
                ));
                acc += next_dur - t.duration;
            }
            None => {
                graph.push(format!(
                    "[{v_label}][v{}]concat=n=2:v=1:a=0[{out_v}]",
                    i + 1
                ));
                graph.push(format!(
                    "[{a_label}][a{}]concat=n=2:v=0:a=1[{out_a}]",
                    i + 1
                ));
                acc += next_dur;
            }
        }

        v_label = out_v;
        a_label = out_a;
    }

    let total = acc;

    // ---- loudness normalisation ------------------------------------------
    if project.settings.normalize_audio {
        graph.push(format!(
            "[{a_label}]{LOUDNORM_FILTER},aformat=sample_fmts=fltp:sample_rates={SAMPLE_RATE}:channel_layouts=stereo[anorm]"
        ));
        a_label = "anorm".to_string();
    }

    // ---- music ------------------------------------------------------------
    if let (Some(midx), Some(music)) = (music_input, project.music.as_ref()) {
        graph.extend(music_filter_chain(music, midx, total));
        graph.extend(mix_music_filters(&a_label, music));
        a_label = "aout".to_string();
    }

    // ---- output -----------------------------------------------------------
    args.push("-filter_complex".into());
    args.push(graph.join(";"));
    args.push("-map".into());
    args.push(format!("[{v_label}]"));
    args.push("-map".into());
    args.push(format!("[{a_label}]"));

    args.extend(video_encoder_args(caps, settings, fps));

    args.push("-c:a".into());
    args.push("aac".into());
    args.push("-b:a".into());
    args.push(format!("{}k", settings.audio_bitrate_kbps));
    args.push("-ar".into());
    args.push(SAMPLE_RATE.to_string());
    args.push("-movflags".into());
    args.push("+faststart".into());
    args.push("-progress".into());
    args.push("pipe:1".into());
    args.push("-nostats".into());
    args.push(settings.output_path.clone());

    Ok(BuiltCommand {
        args,
        total_duration: total,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::{
        resolve_timeline, Clip, MediaItem, MusicTrack, TransitionOverride, TransitionSpec,
    };

    fn media(id: &str, has_audio: bool) -> MediaItem {
        MediaItem {
            id: id.into(),
            path: format!("C:\\video\\{id}.mp4"),
            file_name: format!("{id}.mp4"),
            kind: crate::project::MediaKind::Video,
            proxy_path: None,
            thumbnail_path: None,
            duration: 60.0,
            width: 3840,
            height: 2160,
            fps: 30.0,
            has_audio,
            rotation: 0,
            video_codec: "hevc".into(),
            creation_time: None,
        }
    }

    fn clip(id: &str, media_id: &str, dur: f64) -> Clip {
        Clip {
            id: id.into(),
            media_id: media_id.into(),
            in_point: 0.0,
            out_point: dur,
            muted: false,
            volume: 1.0,
            rotation: 0,
            speed: 1.0,
            ken_burns: false,
            slide: None,
        }
    }

    fn hw_caps() -> Capabilities {
        Capabilities {
            nvenc_h264: true,
            nvenc_hevc: true,
            b_ref_mode: true,
            ..Default::default()
        }
    }

    fn project_of(n: usize, dur: f64, transition: TransitionSpec) -> Project {
        let mut p = Project {
            default_transition: transition,
            ..Default::default()
        };
        for i in 0..n {
            let mid = format!("m{i}");
            p.media.push(media(&mid, true));
            p.timeline.push(clip(&format!("c{i}"), &mid, dur));
        }
        p
    }

    fn graph_of(args: &[String]) -> String {
        let idx = args.iter().position(|a| a == "-filter_complex").unwrap();
        args[idx + 1].clone()
    }

    #[test]
    fn rejects_an_empty_timeline() {
        let p = Project::default();
        let r = resolve_timeline(&p);
        let err = build_export_args(&p, &r, &hw_caps(), &ExportSettings::default())
            .err()
            .expect("an empty timeline must be rejected");
        assert!(err.to_string().contains("empty"));
    }

    #[test]
    fn moves_the_graph_into_a_script_file() {
        let p = project_of(3, 5.0, TransitionSpec::default());
        let r = resolve_timeline(&p);
        let mut built = build_export_args(&p, &r, &hw_caps(), &ExportSettings::default()).unwrap();
        let inline = graph_of(&built.args);

        let graph = built
            .use_filter_script("C:\\tmp\\g.txt")
            .expect("the graph must be extractable");

        assert_eq!(graph, inline);
        assert!(!built.args.iter().any(|a| a == "-filter_complex"));
        let idx = built
            .args
            .iter()
            .position(|a| a == "-/filter_complex")
            .expect("the script flag must be present");
        assert_eq!(built.args[idx + 1], "C:\\tmp\\g.txt");
        // the graph itself must be gone from the command line, which is the
        // whole point of the exercise
        assert!(!built.args.iter().any(|a| a.contains("xfade")));
    }

    #[test]
    fn a_long_timeline_fits_in_a_windows_command_line() {
        // Windows' CreateProcess limit. A 120-clip timeline exceeds it on the
        // filtergraph alone, which is the bug this guards against.
        const WINDOWS_LIMIT: usize = 32_767;

        let p = project_of(120, 8.0, TransitionSpec::default());
        let r = resolve_timeline(&p);
        let mut built = build_export_args(&p, &r, &hw_caps(), &ExportSettings::default()).unwrap();

        let inline_len: usize = built.args.iter().map(|a| a.len() + 3).sum();
        assert!(
            inline_len > WINDOWS_LIMIT,
            "expected the inline form to overflow, got {inline_len}"
        );

        built.use_filter_script("C:\\tmp\\g.txt").unwrap();
        let script_len: usize = built.args.iter().map(|a| a.len() + 3).sum();
        assert!(
            script_len < WINDOWS_LIMIT,
            "the script form must fit, got {script_len}"
        );
    }

    #[test]
    fn xfade_offsets_accumulate_across_the_chain() {
        let p = project_of(
            3,
            5.0,
            TransitionSpec {
                kind: "fade".into(),
                duration: 1.0,
                enabled: true,
            },
        );
        let r = resolve_timeline(&p);
        let built = build_export_args(&p, &r, &hw_caps(), &ExportSettings::default()).unwrap();
        let g = graph_of(&built.args);

        // First boundary: 5 - 1 = 4. Second: (5 + 5 - 1) - 1 = 8.
        assert!(
            g.contains("xfade=transition=fade:duration=1:offset=4"),
            "{g}"
        );
        assert!(
            g.contains("xfade=transition=fade:duration=1:offset=8"),
            "{g}"
        );
        assert!((built.total_duration - 13.0).abs() < 1e-9);
    }

    #[test]
    fn total_duration_matches_the_resolver() {
        let p = project_of(
            4,
            7.0,
            TransitionSpec {
                kind: "dissolve".into(),
                duration: 1.5,
                enabled: true,
            },
        );
        let r = resolve_timeline(&p);
        let built = build_export_args(&p, &r, &hw_caps(), &ExportSettings::default()).unwrap();
        // The export and the timeline must never disagree about length.
        assert!((built.total_duration - r.total_duration).abs() < 1e-9);
    }

    #[test]
    fn uses_yuv444p_only_when_a_transition_exists() {
        let with = project_of(2, 5.0, TransitionSpec::default());
        let r = resolve_timeline(&with);
        let g = graph_of(
            &build_export_args(&with, &r, &hw_caps(), &ExportSettings::default())
                .unwrap()
                .args,
        );
        // xfade cannot negotiate 4:2:0 at all.
        assert!(g.contains("format=yuv444p"), "{g}");

        let without = project_of(
            2,
            5.0,
            TransitionSpec {
                kind: "fade".into(),
                duration: 1.0,
                enabled: false,
            },
        );
        let r2 = resolve_timeline(&without);
        let g2 = graph_of(
            &build_export_args(&without, &r2, &hw_caps(), &ExportSettings::default())
                .unwrap()
                .args,
        );
        assert!(g2.contains("format=yuv420p"), "{g2}");
        assert!(!g2.contains("xfade"));
        assert!(g2.contains("concat=n=2:v=1:a=0"), "{g2}");
    }

    #[test]
    fn interleaves_hard_cuts_and_transitions() {
        let mut p = project_of(
            3,
            5.0,
            TransitionSpec {
                kind: "fade".into(),
                duration: 1.0,
                enabled: true,
            },
        );
        // Force a hard cut at the first boundary only.
        p.transition_overrides.push(TransitionOverride {
            after_clip_id: "c0".into(),
            kind: None,
            duration: None,
            enabled: Some(false),
        });
        let r = resolve_timeline(&p);
        let built = build_export_args(&p, &r, &hw_caps(), &ExportSettings::default()).unwrap();
        let g = graph_of(&built.args);

        assert!(g.contains("concat=n=2:v=1:a=0"), "{g}");
        // The surviving transition's offset accounts for the un-shortened cut:
        // 5 + 5 - 1 = 9.
        assert!(g.contains("offset=9"), "{g}");
        assert!((built.total_duration - 14.0).abs() < 1e-9);
    }

    #[test]
    fn silent_input_is_added_for_clips_without_audio() {
        let mut p = project_of(2, 5.0, TransitionSpec::default());
        p.media[1].has_audio = false;
        let r = resolve_timeline(&p);
        let built = build_export_args(&p, &r, &hw_caps(), &ExportSettings::default()).unwrap();
        let joined = built.args.join(" ");
        assert!(
            joined.contains("anullsrc=channel_layout=stereo"),
            "{joined}"
        );
    }

    #[test]
    fn muted_clip_uses_silence_instead_of_its_own_audio() {
        let mut p = project_of(2, 5.0, TransitionSpec::default());
        p.timeline[0].muted = true;
        let r = resolve_timeline(&p);
        let built = build_export_args(&p, &r, &hw_caps(), &ExportSettings::default()).unwrap();
        assert!(built.args.join(" ").contains("anullsrc"));
    }

    #[test]
    fn music_is_mixed_without_normalisation_and_trimmed_to_length() {
        let mut p = project_of(
            2,
            5.0,
            TransitionSpec {
                kind: "fade".into(),
                duration: 1.0,
                enabled: true,
            },
        );
        p.music = Some(MusicTrack {
            path: "C:\\music\\bed.mp3".into(),
            file_name: "bed.mp3".into(),
            volume: 0.18,
            fade_in: 2.0,
            fade_out: 3.0,
            start_offset: 0.0,
            duration: 200.0,
            loop_to_fit: false,
            duck_music: false,
        });
        let r = resolve_timeline(&p);
        let built = build_export_args(&p, &r, &hw_caps(), &ExportSettings::default()).unwrap();
        let g = graph_of(&built.args);

        // normalize=0 stops amix halving the clip audio.
        assert!(
            g.contains("amix=inputs=2:duration=first:dropout_transition=0:normalize=0"),
            "{g}"
        );
        assert!(g.contains("volume=0.18"), "{g}");
        // Timeline is 9s, so the fade-out starts at 9 - 3 = 6.
        assert!(g.contains("afade=t=out:st=6:d=3"), "{g}");
        assert!(g.contains("atrim=start=0:end=9[music]"), "{g}");
        assert!(built.args.iter().any(|a| a == "[aout]"));
    }

    #[test]
    fn looping_music_adds_stream_loop_before_its_input() {
        let mut p = project_of(2, 5.0, TransitionSpec::default());
        p.music = Some(MusicTrack {
            path: "C:\\music\\short.mp3".into(),
            file_name: "short.mp3".into(),
            volume: 0.2,
            fade_in: 0.0,
            fade_out: 0.0,
            start_offset: 0.0,
            duration: 3.0,
            loop_to_fit: true,
            duck_music: false,
        });
        let r = resolve_timeline(&p);
        let built = build_export_args(&p, &r, &hw_caps(), &ExportSettings::default()).unwrap();
        let pos = built.args.iter().position(|a| a == "-stream_loop").unwrap();
        assert_eq!(built.args[pos + 1], "-1");
        assert_eq!(built.args[pos + 2], "-i");
        assert_eq!(built.args[pos + 3], "C:\\music\\short.mp3");
    }

    #[test]
    fn single_clip_produces_no_transition_filters() {
        let p = project_of(1, 12.0, TransitionSpec::default());
        let r = resolve_timeline(&p);
        let built = build_export_args(&p, &r, &hw_caps(), &ExportSettings::default()).unwrap();
        let g = graph_of(&built.args);
        assert!(!g.contains("xfade"));
        assert!(!g.contains("concat"));
        assert!(built.args.contains(&"[v0]".to_string()));
        assert!((built.total_duration - 12.0).abs() < 1e-9);
    }

    #[test]
    fn drops_b_ref_mode_when_the_encoder_rejects_it() {
        let caps = Capabilities {
            nvenc_h264: true,
            b_ref_mode: false,
            ..Default::default()
        };
        let p = project_of(2, 5.0, TransitionSpec::default());
        let r = resolve_timeline(&p);
        let built = build_export_args(&p, &r, &caps, &ExportSettings::default()).unwrap();
        assert!(!built.args.iter().any(|a| a == "-b_ref_mode"));
        assert!(built.args.iter().any(|a| a == "h264_nvenc"));
    }

    #[test]
    fn falls_back_to_libx264_without_nvenc() {
        let caps = Capabilities::default();
        let p = project_of(2, 5.0, TransitionSpec::default());
        let r = resolve_timeline(&p);
        let built = build_export_args(&p, &r, &caps, &ExportSettings::default()).unwrap();
        assert!(built.args.iter().any(|a| a == "libx264"));
        assert!(built.args.iter().any(|a| a == "-crf"));
        assert!(!built.args.iter().any(|a| a == "-cq"));
    }

    #[test]
    fn repeats_hwaccel_before_every_input() {
        let p = project_of(3, 5.0, TransitionSpec::default());
        let r = resolve_timeline(&p);
        let settings = ExportSettings {
            use_nvdec: true,
            ..Default::default()
        };
        let built = build_export_args(&p, &r, &hw_caps(), &settings).unwrap();
        // -hwaccel is an input option, so one per clip input.
        assert_eq!(built.args.iter().filter(|a| *a == "-hwaccel").count(), 3);
    }

    #[test]
    fn always_requests_machine_readable_progress() {
        let p = project_of(2, 5.0, TransitionSpec::default());
        let r = resolve_timeline(&p);
        let built = build_export_args(&p, &r, &hw_caps(), &ExportSettings::default()).unwrap();
        let pos = built.args.iter().position(|a| a == "-progress").unwrap();
        assert_eq!(built.args[pos + 1], "pipe:1");
    }

    #[test]
    fn formats_floats_without_scientific_notation() {
        assert_eq!(fmt(4.0), "4");
        assert_eq!(fmt(1.5), "1.5");
        assert_eq!(fmt(0.0), "0");
        assert_eq!(fmt(29.97), "29.97");
        assert_eq!(fmt(0.0000001), "0");
    }

    #[test]
    fn clamped_boundaries_reach_the_filtergraph() {
        // A 1.5s clip forces the global 1.0s transition down to 0.75s.
        let mut p = project_of(
            3,
            10.0,
            TransitionSpec {
                kind: "fade".into(),
                duration: 1.0,
                enabled: true,
            },
        );
        p.timeline[1].out_point = 1.5;
        let r = resolve_timeline(&p);
        let built = build_export_args(&p, &r, &hw_caps(), &ExportSettings::default()).unwrap();
        let g = graph_of(&built.args);
        assert!(g.contains("duration=0.75"), "{g}");
        assert!(g.contains("acrossfade=d=0.75"), "{g}");
    }

    #[test]
    fn nvenc_presets_map_to_expected_flags() {
        let caps = hw_caps();

        let fast = video_encoder_args(
            &caps,
            &ExportSettings {
                preset: ExportPreset::Fast,
                ..Default::default()
            },
            30.0,
        );
        let p = fast.iter().position(|a| a == "-preset").unwrap();
        assert_eq!(fast[p + 1], "p4");
        assert!(!fast.iter().any(|a| a == "-tune"));
        assert!(!fast.iter().any(|a| a == "-rc-lookahead"));
        assert!(!fast.iter().any(|a| a == "-spatial-aq"));
        assert!(!fast.iter().any(|a| a == "-temporal-aq"));
        assert!(!fast.iter().any(|a| a == "-b_ref_mode"));

        let balanced = video_encoder_args(
            &caps,
            &ExportSettings {
                preset: ExportPreset::Balanced,
                ..Default::default()
            },
            30.0,
        );
        let p = balanced.iter().position(|a| a == "-preset").unwrap();
        assert_eq!(balanced[p + 1], "p4");
        assert!(balanced.iter().any(|a| a == "-tune"));
        assert!(balanced.iter().any(|a| a == "-rc-lookahead"));
        assert!(balanced.iter().any(|a| a == "-spatial-aq"));
        assert!(balanced.iter().any(|a| a == "-b_ref_mode"));

        let quality = video_encoder_args(
            &caps,
            &ExportSettings {
                preset: ExportPreset::Quality,
                ..Default::default()
            },
            30.0,
        );
        let p = quality.iter().position(|a| a == "-preset").unwrap();
        assert_eq!(quality[p + 1], "p6");
        assert!(quality.iter().any(|a| a == "-tune"));
        assert!(quality.iter().any(|a| a == "-rc-lookahead"));
        assert!(quality.iter().any(|a| a == "-b_ref_mode"));
    }

    #[test]
    fn hevc_uses_main_profile_and_h264_uses_high_profile() {
        let caps = hw_caps();
        let h264 = video_encoder_args(&caps, &ExportSettings::default(), 30.0);
        let idx = h264.iter().position(|a| a == "-profile:v").unwrap();
        assert_eq!(h264[idx + 1], "high");

        let hevc = video_encoder_args(
            &caps,
            &ExportSettings {
                codec: "hevc".into(),
                ..Default::default()
            },
            30.0,
        );
        let idx = hevc.iter().position(|a| a == "-profile:v").unwrap();
        assert_eq!(hevc[idx + 1], "main");
    }

    #[test]
    fn software_fallback_maps_all_three_presets() {
        let caps = Capabilities::default();
        for (preset, expected) in [
            (ExportPreset::Fast, "veryfast"),
            (ExportPreset::Balanced, "fast"),
            (ExportPreset::Quality, "medium"),
        ] {
            let args = video_encoder_args(
                &caps,
                &ExportSettings {
                    preset,
                    ..Default::default()
                },
                30.0,
            );
            let idx = args.iter().position(|a| a == "-preset").unwrap();
            assert_eq!(args[idx + 1], expected);
            assert!(args.iter().any(|a| a == "-crf"));
        }
    }

    #[test]
    fn export_settings_defaults_preset_to_balanced_when_omitted_in_json() {
        let json = r#"{
            "outputPath": "out.mp4",
            "width": 3840,
            "height": 2160,
            "fps": 30.0,
            "codec": "h264",
            "quality": 19,
            "bitrateMbps": 45,
            "audioBitrateKbps": 384,
            "useNvdec": false
        }"#;
        let parsed: ExportSettings = serde_json::from_str(json).unwrap();
        assert_eq!(parsed.preset, ExportPreset::Balanced);
    }

    #[test]
    fn videotoolbox_h264_presets_map_to_expected_flags() {
        let caps = Capabilities {
            videotoolbox_h264: true,
            videotoolbox_hevc: true,
            ..Default::default()
        };

        let fast = video_encoder_args(
            &caps,
            &ExportSettings {
                preset: ExportPreset::Fast,
                ..Default::default()
            },
            30.0,
        );
        assert!(fast.iter().any(|a| a == "h264_videotoolbox"));
        let prio = fast.iter().position(|a| a == "-prio_speed").unwrap();
        assert_eq!(fast[prio + 1], "1");
        assert!(!fast.iter().any(|a| a == "-frames_before"));
        assert!(!fast.iter().any(|a| a == "-rc"));
        assert!(!fast.iter().any(|a| a == "-cq"));
        assert!(!fast.iter().any(|a| a == "-tag:v"));

        let balanced = video_encoder_args(
            &caps,
            &ExportSettings {
                preset: ExportPreset::Balanced,
                ..Default::default()
            },
            30.0,
        );
        let prio = balanced.iter().position(|a| a == "-prio_speed").unwrap();
        assert_eq!(balanced[prio + 1], "0");
        assert!(balanced.iter().any(|a| a == "-allow_sw"));
        assert!(!balanced.iter().any(|a| a == "-frames_before"));

        let quality = video_encoder_args(
            &caps,
            &ExportSettings {
                preset: ExportPreset::Quality,
                ..Default::default()
            },
            30.0,
        );
        let prio = quality.iter().position(|a| a == "-prio_speed").unwrap();
        assert_eq!(quality[prio + 1], "0");
        assert!(quality.iter().any(|a| a == "-frames_before"));
        assert!(quality.iter().any(|a| a == "-frames_after"));
        let prof = quality.iter().position(|a| a == "-profile:v").unwrap();
        assert_eq!(quality[prof + 1], "high");
    }

    #[test]
    fn videotoolbox_hevc_uses_main_profile_and_hvc1_tag() {
        let caps = Capabilities {
            videotoolbox_h264: true,
            videotoolbox_hevc: true,
            ..Default::default()
        };
        let hevc = video_encoder_args(
            &caps,
            &ExportSettings {
                codec: "hevc".into(),
                ..Default::default()
            },
            30.0,
        );
        assert!(hevc.iter().any(|a| a == "hevc_videotoolbox"));
        let prof = hevc.iter().position(|a| a == "-profile:v").unwrap();
        assert_eq!(hevc[prof + 1], "main");
        let tag = hevc.iter().position(|a| a == "-tag:v").unwrap();
        assert_eq!(hevc[tag + 1], "hvc1");
        assert!(hevc.iter().any(|a| a == "-b:v"));
        assert!(hevc.iter().any(|a| a == "-pix_fmt"));
    }

    #[test]
    fn per_clip_volume_and_loudnorm_reach_the_filtergraph() {
        let mut p = project_of(2, 5.0, TransitionSpec::default());
        p.timeline[0].volume = 1.6;
        p.timeline[1].volume = 0.4;
        p.settings.normalize_audio = true;
        let r = resolve_timeline(&p);
        let built = build_export_args(&p, &r, &hw_caps(), &ExportSettings::default()).unwrap();
        let g = graph_of(&built.args);
        assert!(g.contains(",volume=1.6,"), "{g}");
        assert!(g.contains(",volume=0.4,"), "{g}");
        assert!(g.contains(LOUDNORM_FILTER), "{g}");
        assert!(built.args.iter().any(|a| a == "[anorm]"));
    }

    #[test]
    fn audio_ducking_splits_clip_audio_into_sidechaincompress() {
        let mut p = project_of(2, 5.0, TransitionSpec::default());
        p.music = Some(MusicTrack {
            path: "C:\\music\\bed.mp3".into(),
            file_name: "bed.mp3".into(),
            volume: 0.25,
            fade_in: 1.0,
            fade_out: 1.0,
            start_offset: 0.0,
            duration: 60.0,
            loop_to_fit: false,
            duck_music: true,
        });
        let r = resolve_timeline(&p);
        let built = build_export_args(&p, &r, &hw_caps(), &ExportSettings::default()).unwrap();
        let g = graph_of(&built.args);
        assert!(g.contains("asplit=2[clip_mix][clip_sc]"), "{g}");
        assert!(
            g.contains(
                "[music][clip_sc]sidechaincompress=threshold=0.03:ratio=4:attack=50:release=400[music_ducked]"
            ),
            "{g}"
        );
        assert!(
            g.contains(
                "[clip_mix][music_ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]"
            ),
            "{g}"
        );
    }

    #[test]
    fn manual_rotation_inserts_transpose_before_scale_and_pad() {
        let mut p = project_of(4, 5.0, TransitionSpec { enabled: false, ..Default::default() });
        p.timeline[0].rotation = 0;
        p.timeline[1].rotation = 90;
        p.timeline[2].rotation = 180;
        p.timeline[3].rotation = 270;
        let r = resolve_timeline(&p);
        let built = build_export_args(&p, &r, &hw_caps(), &ExportSettings::default()).unwrap();
        let g = graph_of(&built.args);

        let segs: Vec<&str> = g.split(';').collect();
        assert!(!segs[0].contains("transpose"), "{}", segs[0]);
        assert!(segs[2].contains(",transpose=1,scale="), "{}", segs[2]);
        assert!(segs[4].contains(",transpose=1,transpose=1,scale="), "{}", segs[4]);
        assert!(segs[6].contains(",transpose=2,scale="), "{}", segs[6]);
    }

    #[test]
    fn clip_speed_applies_setpts_and_atempo_and_scales_xfade_offsets() {
        let mut p = project_of(3, 8.0, TransitionSpec::default());
        p.timeline[0].speed = 0.5; // 16s timeline
        p.timeline[1].speed = 2.0; // 4s timeline
        p.timeline[2].speed = 4.0; // 2s timeline
        let r = resolve_timeline(&p);
        let built = build_export_args(&p, &r, &hw_caps(), &ExportSettings::default()).unwrap();
        let g = graph_of(&built.args);

        assert!(g.contains("setpts=PTS/0.5"), "{g}");
        assert!(g.contains("atempo=0.5"), "{g}");
        assert!(g.contains("setpts=PTS/2"), "{g}");
        assert!(g.contains("atempo=2.0"), "{g}");
        assert!(g.contains("setpts=PTS/4"), "{g}");
        assert!(g.contains("atempo=2.0,atempo=2.0"), "{g}");
        // First xfade at 16 - 1 = 15, second at (16 + 4 - 1) - 1 = 18.
        assert!(g.contains("xfade=transition=fade:duration=1:offset=15"), "{g}");
        assert!(g.contains("xfade=transition=fade:duration=1:offset=18"), "{g}");
        assert!((built.total_duration - 20.0).abs() < 1e-9);
    }

    #[test]
    fn capture_frame_args_maps_speed_rotation_and_output_format() {
        let mut p = project_of(2, 10.0, TransitionSpec { enabled: false, ..Default::default() });
        p.settings.width = 1920;
        p.settings.height = 1080;
        p.timeline[0].in_point = 2.0;
        p.timeline[0].out_point = 10.0;
        p.timeline[0].speed = 2.0; // 4s timeline
        p.timeline[0].rotation = 90;

        // At timeline t=1.5s, source timestamp = 2.0 + 1.5 * 2.0 = 5.0s.
        let png = capture_frame_args(&p, 1.5, "C:\\out\\cover.png").unwrap();
        let ss = png.iter().position(|a| a == "-ss").unwrap();
        assert_eq!(png[ss + 1], "5");
        let vf = png.iter().position(|a| a == "-vf").unwrap();
        assert!(png[vf + 1].starts_with("transpose=1,scale=1920:1080:"));
        assert!(!png.iter().any(|a| a == "-q:v"));
        assert!(png.iter().any(|a| a == "-frames:v"));

        // JPG adds quality flag; seeking to timeline end backs off slightly from out_point.
        let jpg = capture_frame_args(&p, 99.0, "C:\\out\\cover.jpg").unwrap();
        assert!(jpg.iter().any(|a| a == "-q:v"));
        let ss_end = jpg.iter().position(|a| a == "-ss").unwrap();
        assert_eq!(jpg[ss_end + 1], "9.999");

        // Rejects empty timeline.
        assert!(capture_frame_args(&Project::default(), 0.0, "out.png").is_err());
    }

    #[test]
    fn capture_frame_args_handles_slides_and_photos() {
        let mut p = Project::default();
        p.settings.width = 1920;
        p.settings.height = 1080;
        p.media.push(MediaItem {
            id: "p0".into(),
            path: "C:\\photos\\img.jpg".into(),
            file_name: "img.jpg".into(),
            kind: crate::project::MediaKind::Image,
            proxy_path: None,
            thumbnail_path: None,
            duration: 4.0,
            width: 4000,
            height: 3000,
            fps: 0.0,
            has_audio: false,
            rotation: 0,
            video_codec: "mjpeg".into(),
            creation_time: None,
        });
        let mut slide = clip("s0", "", 3.0);
        slide.slide = Some(crate::project::SlideConfig {
            title: "Hello".into(),
            subtitle: String::new(),
            theme: "ocean".into(),
            fade_in: 0.5,
            fade_out: 0.5,
        });
        p.timeline.push(slide);
        let mut photo = clip("c1", "p0", 4.0);
        photo.rotation = 90;
        p.timeline.push(photo);
        p.default_transition.enabled = false;

        let s = capture_frame_args(&p, 1.0, "cover.png").unwrap();
        assert!(s.iter().any(|a| a.contains("gradients=")));
        assert!(s.iter().any(|a| a == "[cover]"));
        assert!(!s.iter().any(|a| a == "-ss"));

        let ph = capture_frame_args(&p, 5.0, "cover.png").unwrap();
        assert!(!ph.iter().any(|a| a == "-ss"));
        assert!(ph.iter().any(|a| a.ends_with("img.jpg")));
        let vf = ph.iter().position(|a| a == "-vf").unwrap();
        assert!(ph[vf + 1].starts_with("transpose=1,scale=1920:1080:"));
    }

    #[test]
    fn single_graph_supports_slides_photos_ken_burns_and_vertical_blur() {
        let mut p = Project::default();
        p.settings.blur_vertical_background = true;

        let mut portrait_vid = media("v0", true);
        portrait_vid.width = 1080;
        portrait_vid.height = 1920;

        let portrait_img = MediaItem {
            id: "p0".into(),
            path: "C:\\photos\\img.png".into(),
            file_name: "img.png".into(),
            kind: crate::project::MediaKind::Image,
            proxy_path: None,
            thumbnail_path: None,
            duration: 4.0,
            width: 1080,
            height: 1920,
            fps: 0.0,
            has_audio: false,
            rotation: 0,
            video_codec: "png".into(),
            creation_time: None,
        };

        p.media.push(portrait_vid);
        p.media.push(portrait_img);

        p.timeline.push(Clip {
            id: "c0".into(),
            media_id: String::new(),
            in_point: 0.0,
            out_point: 3.0,
            muted: true,
            volume: 1.0,
            rotation: 0,
            speed: 1.0,
            ken_burns: false,
            slide: Some(crate::project::SlideConfig {
                title: "Intro Slide".into(),
                subtitle: "Subtitle".into(),
                theme: "sunset".into(),
                fade_in: 0.5,
                fade_out: 0.5,
            }),
        });
        p.timeline.push(clip("c1", "v0", 4.0));
        p.timeline.push(Clip {
            id: "c2".into(),
            media_id: "p0".into(),
            in_point: 0.0,
            out_point: 4.0,
            muted: false,
            volume: 1.0,
            rotation: 0,
            speed: 1.0,
            ken_burns: true,
            slide: None,
        });

        let r = resolve_timeline(&p);
        let settings = ExportSettings {
            use_nvdec: true,
            ..Default::default()
        };
        let built = build_export_args(&p, &r, &hw_caps(), &settings).unwrap();
        let g = graph_of(&built.args);

        assert_eq!(built.args.iter().filter(|a| *a == "-hwaccel").count(), 1);
        assert!(built.args.iter().any(|a| a.contains("gradients=")));
        assert!(built.args.iter().any(|a| a == "-loop"));
        assert!(g.contains("drawtext="), "{g}");
        assert!(g.contains("gblur=sigma=28"), "{g}");
        assert!(g.contains("zoompan=z='1+0.08*on/119'"), "{g}");
        assert!((built.total_duration - 9.0).abs() < 1e-9);
    }
}
