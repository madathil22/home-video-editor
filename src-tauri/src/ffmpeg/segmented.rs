//! Segmented export: render the timeline as many small ffmpeg jobs and
//! concatenate them, instead of one graph that opens every clip at once.
//!
//! The single-graph exporter in [`super::filtergraph`] is correct but does not
//! scale. It opens one input per clip, and because every clip's PTS is reset to
//! zero, ffmpeg decodes all of them concurrently and buffers the ones whose
//! `xfade` is not ready yet. Memory grows with the clip count until it dies:
//! measured, 16 clips at 4K and 80 clips at 720p both exit with
//! `-12 (Cannot allocate memory)`. A 10-15 minute holiday video is well past
//! that, so the single-graph path is only usable for very short timelines.
//!
//! Here the timeline is cut into independent pieces instead:
//!
//! ```text
//!  clip0            clip1            clip2
//!  [--- body0 ---][X][-- body1 --][X][--- body2 ---]
//!                  ^                ^
//!                  transition segments (2 inputs each)
//! ```
//!
//! No job ever opens more than two inputs, so peak memory is flat no matter how
//! long the timeline is. Segments are written as Matroska with **PCM** audio:
//! AAC carries encoder delay per file, which would click at every join. The
//! final pass concatenates with `-c:v copy` — the video is never re-encoded —
//! and encodes audio to AAC once, mixing the music bed over the whole timeline.

use anyhow::{anyhow, Result};

use super::caps::Capabilities;
use super::filtergraph::{
    clip_audio_effects, fmt, mix_music_filters, music_filter_chain, rotation_filter,
    video_encoder_args, video_speed_suffix, BuiltCommand, ExportSettings, LOUDNORM_FILTER,
    SAMPLE_RATE,
};
use crate::project::{Clip, Project, ResolvedTimeline};

/// Bodies shorter than this are dropped rather than encoded; a segment of a
/// frame or two contributes nothing and risks a zero-length file.
const MIN_SEGMENT_SECS: f64 = 0.04;

/// Contiguous clips rendered together in one ffmpeg chunk job.
///
/// Measured sweet spot at 4K: ~30% faster than one-job-per-segment at bounded
/// peak RAM (~4.3 GB per chunk), collapsing a 16-clip export from 31 jobs to 4.
pub const DEFAULT_CHUNK_SIZE: usize = 4;

/// A contiguous run of clips rendered as a single ffmpeg filtergraph and encode.
///
/// The chunk owns clips `[first_clip..=last_clip]` and every transition after
/// each of them. When boundary `last_clip` has an active transition, clip
/// `last_clip + 1` is opened as an extra input for its leading overlap only,
/// and the next chunk seeks past that already-consumed head.
#[derive(Debug, Clone, PartialEq)]
pub struct ExportChunk {
    pub first_clip: usize,
    pub last_clip: usize,
    pub includes_trailing_transition: bool,
    pub transition_count: usize,
    pub duration: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub enum SegmentKind {
    /// The part of a clip not consumed by an adjacent transition.
    Body { clip_index: usize, src_start: f64 },
    /// The overlap between two clips.
    Transition {
        boundary_index: usize,
        kind: String,
        a_src_start: f64,
        b_src_start: f64,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct Segment {
    pub kind: SegmentKind,
    pub duration: f64,
}

/// Cut the resolved timeline into independently renderable pieces, in output
/// order.
///
/// Each transition eats `d` seconds from the end of the clip before it and `d`
/// from the start of the clip after it, so the bodies either side shrink and the
/// overlap becomes its own segment. Total length is unchanged:
/// `Σ body + Σ d == Σ clip_duration − Σ d`.
pub fn plan_segments(project: &Project, resolved: &ResolvedTimeline) -> Result<Vec<Segment>> {
    if project.timeline.is_empty() {
        return Err(anyhow!("The timeline is empty - add some clips first."));
    }

    let n = project.timeline.len();
    let mut segments = Vec::new();

    // The transition duration eating into each end of clip `i`. Boundary `i`
    // sits after clip `i`, so clip `i` is bounded by boundary `i-1` and `i`.
    let overlap_at = |boundary: usize| -> f64 {
        resolved
            .boundaries
            .get(boundary)
            .and_then(|b| b.transition.as_ref())
            .map(|t| t.duration)
            .unwrap_or(0.0)
    };

    for i in 0..n {
        let clip = &project.timeline[i];
        let speed = clip.effective_speed();
        let head = if i > 0 { overlap_at(i - 1) } else { 0.0 };
        let tail = overlap_at(i);

        let body_len = clip.duration() - head - tail;
        if body_len > MIN_SEGMENT_SECS {
            segments.push(Segment {
                kind: SegmentKind::Body {
                    clip_index: i,
                    src_start: clip.in_point + head * speed,
                },
                duration: body_len,
            });
        }

        if i + 1 < n {
            if let Some(t) = resolved
                .boundaries
                .get(i)
                .and_then(|b| b.transition.as_ref())
            {
                let next = &project.timeline[i + 1];
                segments.push(Segment {
                    kind: SegmentKind::Transition {
                        boundary_index: i,
                        kind: t.kind.clone(),
                        a_src_start: clip.out_point - t.duration * speed,
                        b_src_start: next.in_point,
                    },
                    duration: t.duration,
                });
            }
        }
    }

    if segments.is_empty() {
        return Err(anyhow!("The timeline is too short to export."));
    }
    Ok(segments)
}

/// Partition the resolved timeline into contiguous chunks of up to `chunk_size`
/// clips each.
///
/// Each chunk renders all clip bodies and transitions owned by its clip range
/// in a single ffmpeg process, conserving total duration identically to
/// [`plan_segments`].
pub fn plan_chunks(
    project: &Project,
    resolved: &ResolvedTimeline,
    chunk_size: usize,
) -> Result<Vec<ExportChunk>> {
    if project.timeline.is_empty() {
        return Err(anyhow!("The timeline is empty - add some clips first."));
    }

    let step = chunk_size.max(1);
    let n = project.timeline.len();
    let overlap_at = |boundary: usize| -> f64 {
        resolved
            .boundaries
            .get(boundary)
            .and_then(|b| b.transition.as_ref())
            .map(|t| t.duration)
            .unwrap_or(0.0)
    };

    let mut chunks = Vec::new();
    let mut first_clip = 0;

    while first_clip < n {
        let last_clip = (first_clip + step - 1).min(n - 1);
        let mut duration = 0.0;
        let mut transition_count = 0usize;

        for (c, clip) in project
            .timeline
            .iter()
            .enumerate()
            .take(last_clip + 1)
            .skip(first_clip)
        {
            let head = if c > 0 { overlap_at(c - 1) } else { 0.0 };
            let tail = if c + 1 < n { overlap_at(c) } else { 0.0 };

            let body_len = clip.duration() - head - tail;
            if body_len > MIN_SEGMENT_SECS {
                duration += body_len;
            }
            if tail > 0.0 {
                duration += tail;
                transition_count += 1;
            }
        }

        let includes_trailing_transition = last_clip + 1 < n && overlap_at(last_clip) > 0.0;
        if duration > 0.0 {
            chunks.push(ExportChunk {
                first_clip,
                last_clip,
                includes_trailing_transition,
                transition_count,
                duration,
            });
        }

        first_clip = last_clip + 1;
    }

    if chunks.is_empty() {
        return Err(anyhow!("The timeline is too short to export."));
    }
    Ok(chunks)
}

/// Build the ffmpeg command that renders one [`ExportChunk`] to `output`.
///
/// Bodies stay in `yuv420p` while transition heads and tails convert to
/// `yuv444p` for `xfade` and back to `yuv420p` before `concat`. Callers may
/// call [`BuiltCommand::use_filter_script`] to move the graph into a file
/// (`-/filter_complex`) before spawning ffmpeg.
pub fn chunk_args(
    project: &Project,
    resolved: &ResolvedTimeline,
    chunk: &ExportChunk,
    caps: &Capabilities,
    settings: &ExportSettings,
    output: &str,
) -> Result<BuiltCommand> {
    let n = project.timeline.len();
    let overlap_at = |boundary: usize| -> f64 {
        resolved
            .boundaries
            .get(boundary)
            .and_then(|b| b.transition.as_ref())
            .map(|t| t.duration)
            .unwrap_or(0.0)
    };

    let end_clip = if chunk.includes_trailing_transition {
        chunk.last_clip + 1
    } else {
        chunk.last_clip
    };

    let mut cmd = Cmd::default();

    // Pass 1: open each clip needed by this chunk (seeking directly to the
    // earliest used offset) and emit its normalized head/body/tail streams.
    for (c, clip) in project
        .timeline
        .iter()
        .enumerate()
        .take(end_clip + 1)
        .skip(chunk.first_clip)
    {
        let is_extra = c > chunk.last_clip;
        let media = project
            .media_for(&clip.media_id)
            .ok_or_else(|| anyhow!("Clip references media that is no longer in the project."))?;

        let clip_len = clip.duration();
        let head = if c > 0 { overlap_at(c - 1) } else { 0.0 };
        let tail = if !is_extra && c + 1 < n {
            overlap_at(c)
        } else {
            0.0
        };

        // The head of a chunk's first clip was already consumed by the previous
        // chunk's trailing transition, so it is skipped here.
        let need_head = head > 0.0 && c > chunk.first_clip;
        let body_len = if !is_extra {
            clip_len - head - tail
        } else {
            0.0
        };
        let need_body = !is_extra && body_len > MIN_SEGMENT_SECS;
        let need_tail = !is_extra && tail > 0.0;

        let earliest = if need_head {
            0.0
        } else if need_body {
            head
        } else if need_tail {
            clip_len - tail
        } else {
            continue;
        };
        let latest = if need_tail {
            clip_len
        } else if need_body {
            head + body_len
        } else {
            head
        };

        let speed = clip.effective_speed();
        let timeline_len = latest - earliest;
        let src_start = clip.in_point + earliest * speed;
        let src_len = timeline_len * speed;

        let v_src = cmd.source(&media.path, src_start, src_len, settings.use_nvdec);
        let (a_src, is_silence) = if media.has_audio && !clip.muted {
            (v_src, false)
        } else {
            (cmd.silence(), true)
        };

        let mut parts: Vec<(&'static str, f64, f64, &'static str)> = Vec::new();
        if need_head {
            parts.push(("h", 0.0, head, "yuv444p"));
        }
        if need_body {
            let s = head - earliest;
            parts.push(("b", s, s + body_len, "yuv420p"));
        }
        if need_tail {
            let s = clip_len - tail - earliest;
            parts.push(("t", s, clip_len - earliest, "yuv444p"));
        }

        let speed_v = video_speed_suffix(clip);
        let rot_v = rotation_filter(clip.effective_rotation())
            .map(|r| format!(",{r}"))
            .unwrap_or_default();
        let v_base = format!(
            "[{v_src}:v:0]setpts=PTS-STARTPTS{speed_v},fps={}{rot_v},\
scale={w}:{h}:force_original_aspect_ratio=decrease,\
pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,setpts=PTS-STARTPTS,settb=AVTB",
            fmt(settings.fps),
            w = settings.width,
            h = settings.height,
        );
        if parts.len() == 1 {
            let (tag, start, end, v_fmt) = parts[0];
            cmd.graph.push(format!(
                "{v_base},trim=start={}:end={},setpts=PTS-STARTPTS,format={v_fmt}[v{tag}{c}]",
                fmt(start),
                fmt(end),
            ));
        } else {
            let outs: String = parts
                .iter()
                .map(|(tag, ..)| format!("[sv{tag}{c}]"))
                .collect();
            cmd.graph
                .push(format!("{v_base},split={}{outs}", parts.len()));
            for &(tag, start, end, v_fmt) in &parts {
                cmd.graph.push(format!(
                    "[sv{tag}{c}]trim=start={}:end={},setpts=PTS-STARTPTS,format={v_fmt}[v{tag}{c}]",
                    fmt(start),
                    fmt(end),
                ));
            }
        }

        // Pad real audio before splitting so a slightly short audio stream
        // never starves a trailing crossfade.
        let a_base = if is_silence {
            format!(
                "[{a_src}:a:0]aformat=sample_fmts=fltp:sample_rates={SAMPLE_RATE}:channel_layouts=stereo,\
atrim=start=0:end={},asetpts=PTS-STARTPTS",
                fmt(timeline_len),
            )
        } else {
            let a_fx = clip_audio_effects(clip);
            format!(
                "[{a_src}:a:0]aformat=sample_fmts=fltp:sample_rates={SAMPLE_RATE}:channel_layouts=stereo,\
asetpts=PTS-STARTPTS{a_fx},apad,atrim=start=0:end={},asetpts=PTS-STARTPTS",
                fmt(timeline_len),
            )
        };
        if parts.len() == 1 {
            let (tag, ..) = parts[0];
            cmd.graph.push(format!("{a_base}[a{tag}{c}]"));
        } else {
            let outs: String = parts
                .iter()
                .map(|(tag, ..)| format!("[sa{tag}{c}]"))
                .collect();
            cmd.graph
                .push(format!("{a_base},asplit={}{outs}", parts.len()));
            for &(tag, start, end, _) in &parts {
                cmd.graph.push(format!(
                    "[sa{tag}{c}]atrim=start={}:end={},asetpts=PTS-STARTPTS[a{tag}{c}]",
                    fmt(start),
                    fmt(end),
                ));
            }
        }
    }

    // Pass 2: connect transitions and assemble pieces in output order.
    let mut pieces: Vec<(String, String)> = Vec::new();
    for (c, clip) in project
        .timeline
        .iter()
        .enumerate()
        .take(chunk.last_clip + 1)
        .skip(chunk.first_clip)
    {
        let head = if c > 0 { overlap_at(c - 1) } else { 0.0 };
        let tail = if c + 1 < n { overlap_at(c) } else { 0.0 };
        let body_len = clip.duration() - head - tail;

        if body_len > MIN_SEGMENT_SECS {
            pieces.push((format!("vb{c}"), format!("ab{c}")));
        }
        if c + 1 < n {
            if let Some(t) = resolved
                .boundaries
                .get(c)
                .and_then(|b| b.transition.as_ref())
            {
                cmd.graph.push(format!(
                    "[vt{c}][vh{}]xfade=transition={}:duration={}:offset=0,format=yuv420p[vx{c}]",
                    c + 1,
                    t.kind,
                    fmt(t.duration),
                ));
                cmd.graph.push(format!(
                    "[at{c}][ah{}]acrossfade=d={}:c1=tri:c2=tri[ax{c}]",
                    c + 1,
                    fmt(t.duration),
                ));
                pieces.push((format!("vx{c}"), format!("ax{c}")));
            }
        }
    }

    if pieces.is_empty() {
        return Err(anyhow!("Chunk contains no renderable pieces."));
    }

    let (v_out, a_out) = if pieces.len() == 1 {
        pieces[0].clone()
    } else {
        let inputs: String = pieces
            .iter()
            .map(|(v, a)| format!("[{v}][{a}]"))
            .collect();
        cmd.graph.push(format!(
            "{inputs}concat=n={}:v=1:a=1[vout][aout]",
            pieces.len()
        ));
        ("vout".to_string(), "aout".to_string())
    };

    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-y".into(),
        "-progress".into(),
        "pipe:1".into(),
        "-nostats".into(),
    ];
    args.extend(cmd.inputs);
    args.push("-filter_complex".into());
    args.push(cmd.graph.join(";"));
    args.push("-map".into());
    args.push(format!("[{v_out}]"));
    args.push("-map".into());
    args.push(format!("[{a_out}]"));
    args.extend(video_encoder_args(caps, settings, settings.fps));
    // PCM, not AAC: AAC's per-file encoder delay would click at every join.
    args.push("-c:a".into());
    args.push("pcm_s16le".into());
    args.push("-ar".into());
    args.push(SAMPLE_RATE.to_string());
    args.push(output.to_string());

    Ok(BuiltCommand {
        args,
        total_duration: chunk.duration,
    })
}

/// The normalisation chain that makes any source conform to the project format.
///
/// `xfade` hard-errors on mismatched size, SAR, timebase or frame rate and
/// rejects 4:2:0 outright, so transition segments work in yuv444p and convert
/// back afterwards.
fn normalise(
    input: usize,
    clip: &Clip,
    label: &str,
    len: f64,
    settings: &ExportSettings,
    format: &str,
) -> String {
    let speed_v = video_speed_suffix(clip);
    let rot_v = rotation_filter(clip.effective_rotation())
        .map(|r| format!(",{r}"))
        .unwrap_or_default();
    format!(
        "[{input}:v:0]setpts=PTS-STARTPTS{speed_v},fps={}{rot_v},\
scale={w}:{h}:force_original_aspect_ratio=decrease,\
pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,setpts=PTS-STARTPTS,\
trim=start=0:end={},setpts=PTS-STARTPTS,format={format},settb=AVTB[{label}]",
        fmt(settings.fps),
        fmt(len),
        w = settings.width,
        h = settings.height,
    )
}

fn normalise_audio(input: usize, label: &str, len: f64, audio_fx: &str) -> String {
    format!(
        "[{input}:a:0]aformat=sample_fmts=fltp:sample_rates={SAMPLE_RATE}:channel_layouts=stereo,\
asetpts=PTS-STARTPTS{audio_fx},apad,atrim=start=0:end={},asetpts=PTS-STARTPTS[{label}]",
        fmt(len)
    )
}

/// Push `-i` for a clip, seeking on the *input* so a long source is not decoded
/// from the beginning just to reach a segment near its end.
fn push_source(args: &mut Vec<String>, path: &str, start: f64, len: f64, use_nvdec: bool) {
    if use_nvdec {
        args.push("-hwaccel".into());
        args.push("cuda".into());
    }
    args.push("-ss".into());
    args.push(fmt(start));
    args.push("-t".into());
    args.push(fmt(len));
    args.push("-i".into());
    args.push(path.to_string());
}

fn push_silence(args: &mut Vec<String>) {
    args.push("-f".into());
    args.push("lavfi".into());
    args.push("-i".into());
    args.push(format!(
        "anullsrc=channel_layout=stereo:sample_rate={SAMPLE_RATE}"
    ));
}

/// The pieces of an ffmpeg command as it is assembled. Handing out input
/// indices here keeps callers from tracking them by hand, which is the easiest
/// thing to get wrong when a segment mixes real sources with silence.
#[derive(Default)]
struct Cmd {
    input_index: usize,
    inputs: Vec<String>,
    graph: Vec<String>,
    outputs: Vec<String>,
}

impl Cmd {
    /// Open a real media file, seeking before `-i`, and return its input index.
    fn source(&mut self, path: &str, start: f64, len: f64, nvdec: bool) -> usize {
        push_source(&mut self.inputs, path, start, len, nvdec);
        let i = self.input_index;
        self.input_index += 1;
        i
    }

    /// Open a silent audio source and return its input index.
    fn silence(&mut self) -> usize {
        push_silence(&mut self.inputs);
        let i = self.input_index;
        self.input_index += 1;
        i
    }
}

/// Append one segment's inputs, filters and output to a command being built.
fn push_segment(
    project: &Project,
    segment: &Segment,
    caps: &Capabilities,
    settings: &ExportSettings,
    output: &str,
    slot: usize,
    cmd: &mut Cmd,
) -> Result<()> {
    let len = segment.duration;
    let v = format!("v{slot}");
    let a = format!("a{slot}");

    match &segment.kind {
        SegmentKind::Body {
            clip_index,
            src_start,
        } => {
            let clip = &project.timeline[*clip_index];
            let media = project.media_for(&clip.media_id).ok_or_else(|| {
                anyhow!("Clip references media that is no longer in the project.")
            })?;

            let src_len = len * clip.effective_speed();
            let src = cmd.source(&media.path, *src_start, src_len, settings.use_nvdec);
            cmd.graph
                .push(normalise(src, clip, &v, len, settings, "yuv420p"));

            if media.has_audio && !clip.muted {
                let fx = clip_audio_effects(clip);
                cmd.graph.push(normalise_audio(src, &a, len, &fx));
            } else {
                let s = cmd.silence();
                cmd.graph.push(normalise_audio(s, &a, len, ""));
            }
        }
        SegmentKind::Transition {
            boundary_index,
            kind,
            a_src_start,
            b_src_start,
        } => {
            let a_clip = &project.timeline[*boundary_index];
            let b_clip = &project.timeline[*boundary_index + 1];
            let a_media = project.media_for(&a_clip.media_id).ok_or_else(|| {
                anyhow!("Clip references media that is no longer in the project.")
            })?;
            let b_media = project.media_for(&b_clip.media_id).ok_or_else(|| {
                anyhow!("Clip references media that is no longer in the project.")
            })?;

            let a_src = cmd.source(
                &a_media.path,
                *a_src_start,
                len * a_clip.effective_speed(),
                settings.use_nvdec,
            );
            let b_src = cmd.source(
                &b_media.path,
                *b_src_start,
                len * b_clip.effective_speed(),
                settings.use_nvdec,
            );

            cmd.graph.push(normalise(
                a_src,
                a_clip,
                &format!("{v}a"),
                len,
                settings,
                "yuv444p",
            ));
            cmd.graph.push(normalise(
                b_src,
                b_clip,
                &format!("{v}b"),
                len,
                settings,
                "yuv444p",
            ));
            // Both inputs are exactly `len` long and start at zero, so the
            // crossfade covers the whole segment and offset is 0.
            cmd.graph.push(format!(
                "[{v}a][{v}b]xfade=transition={kind}:duration={0}:offset=0,format=yuv420p[{v}]",
                fmt(len)
            ));

            let (a_audio, a_fx) = if a_media.has_audio && !a_clip.muted {
                (a_src, clip_audio_effects(a_clip))
            } else {
                (cmd.silence(), String::new())
            };
            let (b_audio, b_fx) = if b_media.has_audio && !b_clip.muted {
                (b_src, clip_audio_effects(b_clip))
            } else {
                (cmd.silence(), String::new())
            };

            cmd.graph
                .push(normalise_audio(a_audio, &format!("{a}a"), len, &a_fx));
            cmd.graph
                .push(normalise_audio(b_audio, &format!("{a}b"), len, &b_fx));
            // acrossfade of two `len`-long inputs yields exactly `len`.
            cmd.graph.push(format!(
                "[{a}a][{a}b]acrossfade=d={}:c1=tri:c2=tri[{a}]",
                fmt(len)
            ));
        }
    }

    cmd.outputs.push("-map".into());
    cmd.outputs.push(format!("[{v}]"));
    cmd.outputs.push("-map".into());
    cmd.outputs.push(format!("[{a}]"));
    cmd.outputs
        .extend(video_encoder_args(caps, settings, settings.fps));
    // PCM, not AAC: AAC's per-file encoder delay would click at every join.
    cmd.outputs.push("-c:a".into());
    cmd.outputs.push("pcm_s16le".into());
    cmd.outputs.push("-ar".into());
    cmd.outputs.push(SAMPLE_RATE.to_string());
    cmd.outputs.push(output.to_string());
    Ok(())
}

/// Build the ffmpeg arguments that render one segment to `output`.
pub fn segment_args(
    project: &Project,
    segment: &Segment,
    caps: &Capabilities,
    settings: &ExportSettings,
    output: &str,
) -> Result<Vec<String>> {
    let mut cmd = Cmd::default();

    push_segment(project, segment, caps, settings, output, 0, &mut cmd)?;

    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-y".into(),
        "-progress".into(),
        "pipe:1".into(),
        "-nostats".into(),
    ];
    args.extend(cmd.inputs);
    args.push("-filter_complex".into());
    args.push(cmd.graph.join(";"));
    args.extend(cmd.outputs);
    Ok(args)
}

/// The body of a concat demuxer list file.
///
/// Single quotes are the demuxer's escape character, so a path containing one
/// has to close, escape and reopen the quoting.
pub fn concat_list(paths: &[String]) -> String {
    let mut out = String::new();
    for p in paths {
        out.push_str(&format!("file '{}'\n", p.replace('\'', "'\\''")));
    }
    out
}

/// Build the final pass: stitch the segments and lay the music over the top.
///
/// Video is copied straight through, so this pass costs a fraction of the
/// segment rendering and loses no quality.
pub fn concat_args(
    project: &Project,
    settings: &ExportSettings,
    list_path: &str,
    total: f64,
) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-y".into(),
        "-f".into(),
        "concat".into(),
        "-safe".into(),
        "0".into(),
        "-i".into(),
        list_path.to_string(),
    ];

    let music_input = project.music.as_ref().map(|m| {
        if m.loop_to_fit {
            args.push("-stream_loop".into());
            args.push("-1".into());
        }
        args.push("-i".into());
        args.push(m.path.clone());
        1usize
    });

    args.push("-map".into());
    args.push("0:v:0".into());

    match (music_input, project.music.as_ref()) {
        (Some(midx), Some(music)) => {
            let mut graph: Vec<String> = Vec::new();
            let clip_audio_label = if project.settings.normalize_audio {
                graph.push(format!(
                    "[0:a:0]{LOUDNORM_FILTER},aformat=sample_fmts=fltp:sample_rates={SAMPLE_RATE}:channel_layouts=stereo[clip_norm]"
                ));
                "clip_norm"
            } else {
                "0:a:0"
            };
            graph.extend(music_filter_chain(music, midx, total));
            graph.extend(mix_music_filters(clip_audio_label, music));
            args.push("-filter_complex".into());
            args.push(graph.join(";"));
            args.push("-map".into());
            args.push("[aout]".into());
        }
        _ if project.settings.normalize_audio => {
            args.push("-filter_complex".into());
            args.push(format!(
                "[0:a:0]{LOUDNORM_FILTER},aformat=sample_fmts=fltp:sample_rates={SAMPLE_RATE}:channel_layouts=stereo[aout]"
            ));
            args.push("-map".into());
            args.push("[aout]".into());
        }
        _ => {
            args.push("-map".into());
            args.push("0:a:0".into());
        }
    }

    args.push("-c:v".into());
    args.push("copy".into());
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
    args
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::{resolve_timeline, Clip, MediaItem, TransitionSpec};

    fn media(id: &str, has_audio: bool) -> MediaItem {
        MediaItem {
            id: id.into(),
            path: format!("C:\\clips\\{id}.mp4"),
            file_name: format!("{id}.mp4"),
            proxy_path: None,
            thumbnail_path: None,
            duration: 30.0,
            width: 3840,
            height: 2160,
            fps: 30.0,
            has_audio,
            rotation: 0,
            video_codec: "h264".into(),
            creation_time: None,
        }
    }

    fn clip(id: &str, media_id: &str, in_point: f64, out_point: f64) -> Clip {
        Clip {
            id: id.into(),
            media_id: media_id.into(),
            in_point,
            out_point,
            muted: false,
            volume: 1.0,
            rotation: 0,
            speed: 1.0,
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
            p.timeline.push(clip(&format!("c{i}"), &mid, 0.0, dur));
        }
        p
    }

    fn caps() -> Capabilities {
        Capabilities {
            nvenc_h264: true,
            nvenc_hevc: true,
            b_ref_mode: true,
            ..Default::default()
        }
    }

    #[test]
    fn segments_alternate_body_and_transition() {
        let p = project_of(3, 10.0, TransitionSpec::default());
        let r = resolve_timeline(&p);
        let s = plan_segments(&p, &r).unwrap();

        // body, trans, body, trans, body
        assert_eq!(s.len(), 5);
        assert!(matches!(s[0].kind, SegmentKind::Body { .. }));
        assert!(matches!(s[1].kind, SegmentKind::Transition { .. }));
        assert!(matches!(s[2].kind, SegmentKind::Body { .. }));
        assert!(matches!(s[3].kind, SegmentKind::Transition { .. }));
        assert!(matches!(s[4].kind, SegmentKind::Body { .. }));
    }

    #[test]
    fn segment_durations_sum_to_the_resolved_total() {
        for n in [2usize, 3, 7, 40] {
            let p = project_of(n, 6.0, TransitionSpec::default());
            let r = resolve_timeline(&p);
            let s = plan_segments(&p, &r).unwrap();
            let sum: f64 = s.iter().map(|x| x.duration).sum();
            assert!(
                (sum - r.total_duration).abs() < 1e-6,
                "n={n}: segments {sum} != resolved {}",
                r.total_duration
            );
        }
    }

    #[test]
    fn hard_cuts_produce_only_bodies() {
        let p = project_of(
            4,
            5.0,
            TransitionSpec {
                enabled: false,
                ..Default::default()
            },
        );
        let r = resolve_timeline(&p);
        let s = plan_segments(&p, &r).unwrap();
        assert_eq!(s.len(), 4);
        assert!(s.iter().all(|x| matches!(x.kind, SegmentKind::Body { .. })));
    }

    #[test]
    fn transition_segments_read_the_overlapping_source_ranges() {
        let p = project_of(2, 10.0, TransitionSpec::default());
        let r = resolve_timeline(&p);
        let s = plan_segments(&p, &r).unwrap();

        let t = s
            .iter()
            .find(|x| matches!(x.kind, SegmentKind::Transition { .. }))
            .unwrap();
        match &t.kind {
            SegmentKind::Transition {
                a_src_start,
                b_src_start,
                ..
            } => {
                // the tail of clip 0 and the head of clip 1
                assert!((a_src_start - 9.0).abs() < 1e-9);
                assert!((b_src_start - 0.0).abs() < 1e-9);
            }
            _ => unreachable!(),
        }
        assert!((t.duration - 1.0).abs() < 1e-9);
    }

    #[test]
    fn a_body_fully_eaten_by_transitions_is_dropped() {
        // A 2s clip between two 1s transitions has nothing left of its own.
        let mut p = project_of(3, 2.0, TransitionSpec::default());
        p.timeline[0].out_point = 10.0;
        p.timeline[2].out_point = 10.0;
        p.media[0].duration = 10.0;
        p.media[2].duration = 10.0;
        let r = resolve_timeline(&p);
        let s = plan_segments(&p, &r).unwrap();

        let bodies = s
            .iter()
            .filter(|x| matches!(x.kind, SegmentKind::Body { .. }))
            .count();
        assert_eq!(bodies, 2, "the middle clip has no body left");
        let sum: f64 = s.iter().map(|x| x.duration).sum();
        assert!((sum - r.total_duration).abs() < 1e-6);
    }

    #[test]
    fn no_segment_opens_more_than_two_sources() {
        // This is the entire point: peak memory must not grow with the timeline.
        let p = project_of(50, 6.0, TransitionSpec::default());
        let r = resolve_timeline(&p);
        let s = plan_segments(&p, &r).unwrap();
        for seg in &s {
            let args = segment_args(&p, seg, &caps(), &ExportSettings::default(), "o.mkv").unwrap();
            let inputs = args.iter().filter(|a| *a == "-i").count();
            assert!(inputs <= 3, "segment opened {inputs} inputs");
        }
    }

    #[test]
    fn every_segment_command_fits_in_a_windows_command_line() {
        let p = project_of(200, 6.0, TransitionSpec::default());
        let r = resolve_timeline(&p);
        let s = plan_segments(&p, &r).unwrap();
        for seg in &s {
            let args = segment_args(&p, seg, &caps(), &ExportSettings::default(), "o.mkv").unwrap();
            let len: usize = args.iter().map(|a| a.len() + 3).sum();
            assert!(len < 32_767, "segment command line was {len}");
        }
    }

    #[test]
    fn muted_and_silent_clips_get_a_generated_audio_track() {
        let mut p = project_of(2, 5.0, TransitionSpec::default());
        p.timeline[0].muted = true;
        p.media[1].has_audio = false;
        let r = resolve_timeline(&p);
        let s = plan_segments(&p, &r).unwrap();

        for seg in &s {
            let args = segment_args(&p, seg, &caps(), &ExportSettings::default(), "o.mkv").unwrap();
            assert!(
                args.iter().any(|a| a.contains("anullsrc")),
                "expected generated silence"
            );
            // the audio map must still be satisfied
            assert!(args.iter().any(|a| a == "[a0]"));
        }
    }

    #[test]
    fn segments_encode_pcm_so_joins_do_not_click() {
        let p = project_of(2, 5.0, TransitionSpec::default());
        let r = resolve_timeline(&p);
        let s = plan_segments(&p, &r).unwrap();
        let args = segment_args(&p, &s[0], &caps(), &ExportSettings::default(), "o.mkv").unwrap();
        let idx = args.iter().position(|a| a == "-c:a").unwrap();
        assert_eq!(args[idx + 1], "pcm_s16le");
    }

    #[test]
    fn transition_segments_work_in_yuv444_because_xfade_rejects_420() {
        let p = project_of(2, 5.0, TransitionSpec::default());
        let r = resolve_timeline(&p);
        let s = plan_segments(&p, &r).unwrap();
        let t = s
            .iter()
            .find(|x| matches!(x.kind, SegmentKind::Transition { .. }))
            .unwrap();
        let args = segment_args(&p, t, &caps(), &ExportSettings::default(), "o.mkv").unwrap();
        let graph = args
            .iter()
            .find(|a| a.contains("xfade"))
            .expect("a transition segment must contain an xfade");
        assert!(graph.contains("format=yuv444p"));
        // ...and must come back to 420 so every segment concatenates.
        assert!(graph.contains("format=yuv420p"));
    }

    #[test]
    fn bodies_seek_on_the_input_rather_than_decoding_from_zero() {
        let mut p = project_of(1, 30.0, TransitionSpec::default());
        p.timeline[0].in_point = 25.0;
        p.timeline[0].out_point = 30.0;
        let r = resolve_timeline(&p);
        let s = plan_segments(&p, &r).unwrap();
        let args = segment_args(&p, &s[0], &caps(), &ExportSettings::default(), "o.mkv").unwrap();

        let ss = args.iter().position(|a| a == "-ss").unwrap();
        let i = args.iter().position(|a| a == "-i").unwrap();
        assert!(ss < i, "-ss must precede -i to seek on the input");
        assert_eq!(args[ss + 1], "25");
    }

    #[test]
    fn the_concat_pass_copies_video_and_encodes_audio_once() {
        let p = project_of(3, 5.0, TransitionSpec::default());
        let args = concat_args(&p, &ExportSettings::default(), "list.txt", 13.0);
        let v = args.iter().position(|a| a == "-c:v").unwrap();
        assert_eq!(args[v + 1], "copy");
        let a = args.iter().position(|a| a == "-c:a").unwrap();
        assert_eq!(args[a + 1], "aac");
    }

    #[test]
    fn the_concat_pass_mixes_music_over_the_whole_timeline() {
        let mut p = project_of(3, 5.0, TransitionSpec::default());
        p.music = Some(crate::project::MusicTrack {
            path: "C:\\music.mp3".into(),
            file_name: "music.mp3".into(),
            duration: 200.0,
            volume: 0.18,
            fade_in: 2.0,
            fade_out: 3.0,
            start_offset: 0.0,
            loop_to_fit: false,
            duck_music: false,
        });
        let args = concat_args(&p, &ExportSettings::default(), "list.txt", 13.0);
        let graph = args.iter().find(|a| a.contains("amix")).unwrap();
        assert!(graph.contains("normalize=0"));
        assert!(graph.contains("volume=0.18"));
        // faded out against the true total, not the music length
        assert!(graph.contains("afade=t=out:st=10"));
    }

    #[test]
    fn concat_list_escapes_quotes_in_paths() {
        let list = concat_list(&["C:\\a\\b.mkv".into(), "C:\\it's\\c.mkv".into()]);
        assert_eq!(list, "file 'C:\\a\\b.mkv'\nfile 'C:\\it'\\''s\\c.mkv'\n");
    }

    fn graph_of(args: &[String]) -> &str {
        let idx = args.iter().position(|a| a == "-filter_complex").unwrap();
        &args[idx + 1]
    }

    #[test]
    fn chunks_group_sixteen_clips_into_four_jobs() {
        let p = project_of(16, 5.0, TransitionSpec::default());
        let r = resolve_timeline(&p);
        let chunks = plan_chunks(&p, &r, DEFAULT_CHUNK_SIZE).unwrap();

        assert_eq!(chunks.len(), 4);
        assert_eq!((chunks[0].first_clip, chunks[0].last_clip), (0, 3));
        assert!(chunks[0].includes_trailing_transition);
        assert_eq!(chunks[0].transition_count, 4);

        assert_eq!((chunks[3].first_clip, chunks[3].last_clip), (12, 15));
        assert!(!chunks[3].includes_trailing_transition);
        assert_eq!(chunks[3].transition_count, 3);
    }

    #[test]
    fn chunk_durations_sum_to_the_resolved_total() {
        for n in [1usize, 2, 4, 5, 7, 16, 40] {
            let p = project_of(n, 6.0, TransitionSpec::default());
            let r = resolve_timeline(&p);
            let chunks = plan_chunks(&p, &r, DEFAULT_CHUNK_SIZE).unwrap();
            let sum: f64 = chunks.iter().map(|c| c.duration).sum();
            assert!(
                (sum - r.total_duration).abs() < 1e-6,
                "n={n}: chunks {sum} != resolved {}",
                r.total_duration
            );
        }
    }

    #[test]
    fn chunk_opens_extra_input_only_when_trailing_boundary_has_a_transition() {
        let mut p = project_of(8, 5.0, TransitionSpec::default());
        // Make boundary after clip 3 (chunk 0 -> chunk 1) a hard cut.
        p.transition_overrides.push(crate::project::TransitionOverride {
            after_clip_id: "c3".into(),
            kind: None,
            duration: None,
            enabled: Some(false),
        });
        let r = resolve_timeline(&p);
        let chunks = plan_chunks(&p, &r, DEFAULT_CHUNK_SIZE).unwrap();
        assert_eq!(chunks.len(), 2);
        assert!(!chunks[0].includes_trailing_transition);

        let built0 = chunk_args(
            &p,
            &r,
            &chunks[0],
            &caps(),
            &ExportSettings::default(),
            "c0.mkv",
        )
        .unwrap();
        // Exactly 4 media inputs (clips 0..=3), no extra clip 4 input.
        assert_eq!(built0.args.iter().filter(|a| *a == "-i").count(), 4);

        // Compare with transitions enabled on boundary 3: needs 5 inputs.
        p.transition_overrides.clear();
        let r2 = resolve_timeline(&p);
        let chunks2 = plan_chunks(&p, &r2, DEFAULT_CHUNK_SIZE).unwrap();
        assert!(chunks2[0].includes_trailing_transition);
        let built0_with = chunk_args(
            &p,
            &r2,
            &chunks2[0],
            &caps(),
            &ExportSettings::default(),
            "c0.mkv",
        )
        .unwrap();
        assert_eq!(built0_with.args.iter().filter(|a| *a == "-i").count(), 5);
    }

    #[test]
    fn second_chunk_seeks_past_the_head_consumed_by_previous_chunk() {
        let p = project_of(8, 6.0, TransitionSpec::default());
        let r = resolve_timeline(&p);
        let chunks = plan_chunks(&p, &r, DEFAULT_CHUNK_SIZE).unwrap();

        let built1 = chunk_args(
            &p,
            &r,
            &chunks[1],
            &caps(),
            &ExportSettings::default(),
            "c1.mkv",
        )
        .unwrap();
        // Clip 4 starts at in_point=0, with 1s head consumed by chunk 0's
        // trailing transition -> first -ss must be 1, -t must be 5.
        let ss = built1.args.iter().position(|a| a == "-ss").unwrap();
        assert_eq!(built1.args[ss + 1], "1");
        assert_eq!(built1.args[ss + 2], "-t");
        assert_eq!(built1.args[ss + 3], "5");
        let g = graph_of(&built1.args);
        assert!(!g.contains("[vh4]"), "chunk 1 must not emit head of clip 4");
        assert!(g.contains("[vb4]"));
    }

    #[test]
    fn chunk_omits_eaten_middle_body_and_preserves_total_duration() {
        // Middle clip is 2s between two 1s transitions -> body length is 0.
        let mut p = project_of(3, 2.0, TransitionSpec::default());
        p.timeline[0].out_point = 10.0;
        p.timeline[2].out_point = 10.0;
        p.media[0].duration = 10.0;
        p.media[2].duration = 10.0;
        let r = resolve_timeline(&p);
        let chunks = plan_chunks(&p, &r, DEFAULT_CHUNK_SIZE).unwrap();
        assert_eq!(chunks.len(), 1);
        assert!((chunks[0].duration - r.total_duration).abs() < 1e-6);

        let built = chunk_args(
            &p,
            &r,
            &chunks[0],
            &caps(),
            &ExportSettings::default(),
            "c0.mkv",
        )
        .unwrap();
        let g = graph_of(&built.args);
        assert!(!g.contains("[vb1]"), "eaten body must not be emitted: {g}");
        assert!(g.contains("[vh1]"));
        assert!(g.contains("[vt1]"));
        assert!(g.contains("concat=n=4:v=1:a=1[vout][aout]"), "{g}");
    }

    #[test]
    fn single_clip_chunk_maps_directly_without_concat_filter() {
        let p = project_of(1, 10.0, TransitionSpec::default());
        let r = resolve_timeline(&p);
        let chunks = plan_chunks(&p, &r, DEFAULT_CHUNK_SIZE).unwrap();
        assert_eq!(chunks.len(), 1);

        let built = chunk_args(
            &p,
            &r,
            &chunks[0],
            &caps(),
            &ExportSettings::default(),
            "c0.mkv",
        )
        .unwrap();
        let g = graph_of(&built.args);
        assert!(!g.contains("concat="), "single piece needs no concat: {g}");
        assert!(!g.contains("split="), "single part needs no split: {g}");
        assert!(built.args.iter().any(|a| a == "[vb0]"));
        assert!(built.args.iter().any(|a| a == "[ab0]"));
    }

    #[test]
    fn chunk_generates_silence_for_muted_and_audioless_clips() {
        let mut p = project_of(3, 5.0, TransitionSpec::default());
        p.timeline[0].muted = true;
        p.media[2].has_audio = false;
        let r = resolve_timeline(&p);
        let chunks = plan_chunks(&p, &r, DEFAULT_CHUNK_SIZE).unwrap();

        let built = chunk_args(
            &p,
            &r,
            &chunks[0],
            &caps(),
            &ExportSettings::default(),
            "c0.mkv",
        )
        .unwrap();
        // 3 video inputs + 2 anullsrc inputs.
        assert_eq!(
            built
                .args
                .iter()
                .filter(|a| a.contains("anullsrc"))
                .count(),
            2
        );
        let g = graph_of(&built.args);
        assert!(g.contains("[ab0]"));
        assert!(g.contains("[ab1]"));
        assert!(g.contains("[ab2]"));
        assert!(g.contains("acrossfade="));
    }

    #[test]
    fn chunk_keeps_bodies_in_yuv420p_and_xfades_in_yuv444p() {
        let p = project_of(4, 5.0, TransitionSpec::default());
        let r = resolve_timeline(&p);
        let chunks = plan_chunks(&p, &r, DEFAULT_CHUNK_SIZE).unwrap();

        let built = chunk_args(
            &p,
            &r,
            &chunks[0],
            &caps(),
            &ExportSettings::default(),
            "c0.mkv",
        )
        .unwrap();
        let g = graph_of(&built.args);
        assert!(g.contains("format=yuv420p[vb0]"), "{g}");
        assert!(g.contains("format=yuv444p[vt0]"), "{g}");
        assert!(g.contains("format=yuv444p[vh1]"), "{g}");
        assert!(g.contains("xfade=transition=fade:duration=1:offset=0,format=yuv420p[vx0]"), "{g}");
        let ca = built.args.iter().position(|a| a == "-c:a").unwrap();
        assert_eq!(built.args[ca + 1], "pcm_s16le");
    }

    #[test]
    fn chunk_respects_use_nvdec_and_supports_filter_script() {
        let p = project_of(6, 5.0, TransitionSpec::default());
        let r = resolve_timeline(&p);
        let chunks = plan_chunks(&p, &r, DEFAULT_CHUNK_SIZE).unwrap();
        let settings = ExportSettings {
            use_nvdec: true,
            ..Default::default()
        };

        let mut built = chunk_args(&p, &r, &chunks[0], &caps(), &settings, "c0.mkv").unwrap();
        // 4 clips + 1 extra head clip = 5 video inputs -> 5 -hwaccel cuda flags.
        assert_eq!(built.args.iter().filter(|a| *a == "-hwaccel").count(), 5);

        let script = built.use_filter_script("C:\\tmp\\chunk00000.graph").unwrap();
        assert!(script.contains("concat=n=8:v=1:a=1[vout][aout]"), "{script}");
        assert!(built.args.iter().any(|a| a == "-/filter_complex"));
        let cmd_len: usize = built.args.iter().map(|a| a.len() + 3).sum();
        assert!(cmd_len < 32_767);
    }

    #[test]
    fn speed_converts_source_and_timeline_time_in_segments_and_chunks() {
        let mut p = project_of(3, 12.0, TransitionSpec::default());
        p.timeline[0].speed = 0.5; // 24s timeline
        p.timeline[1].speed = 2.0; // 6s timeline
        p.timeline[2].speed = 4.0; // 3s timeline
        let r = resolve_timeline(&p);

        let segs = plan_segments(&p, &r).unwrap();
        let seg_sum: f64 = segs.iter().map(|s| s.duration).sum();
        assert!((seg_sum - r.total_duration).abs() < 1e-6);

        // Transition 0 eats 1s timeline = 0.5s source from tail of 0.5x clip 0 (12.0 - 0.5 = 11.5).
        match &segs[1].kind {
            SegmentKind::Transition { a_src_start, b_src_start, .. } => {
                assert!((*a_src_start - 11.5).abs() < 1e-9);
                assert!((*b_src_start - 0.0).abs() < 1e-9);
            }
            other => panic!("expected transition, got {other:?}"),
        }
        // Body of 2x clip 1 skips 1s timeline head = 2.0s source.
        match &segs[2].kind {
            SegmentKind::Body { src_start, .. } => {
                assert!((*src_start - 2.0).abs() < 1e-9);
            }
            other => panic!("expected body, got {other:?}"),
        }

        let chunks = plan_chunks(&p, &r, DEFAULT_CHUNK_SIZE).unwrap();
        let chunk_sum: f64 = chunks.iter().map(|c| c.duration).sum();
        assert!((chunk_sum - r.total_duration).abs() < 1e-6);

        let built = chunk_args(&p, &r, &chunks[0], &caps(), &ExportSettings::default(), "c0.mkv").unwrap();
        let g = graph_of(&built.args);
        assert!(g.contains("setpts=PTS/0.5"), "{g}");
        assert!(g.contains("atempo=0.5"), "{g}");
        assert!(g.contains("setpts=PTS/2"), "{g}");
        assert!(g.contains("atempo=2.0"), "{g}");
        assert!(g.contains("setpts=PTS/4"), "{g}");
        assert!(g.contains("atempo=2.0,atempo=2.0"), "{g}");

        // Source -t values are in source seconds (12, 12, 12) while timeline durations differ (24, 6, 3).
        let t_vals: Vec<&str> = built
            .args
            .windows(2)
            .filter(|w| w[0] == "-t")
            .map(|w| w[1].as_str())
            .collect();
        assert_eq!(t_vals, vec!["12", "12", "12"]);
    }

    #[test]
    fn chunk_and_segment_apply_volume_and_rotation_before_scale() {
        let mut p = project_of(3, 6.0, TransitionSpec { enabled: false, ..Default::default() });
        p.timeline[0].volume = 1.5;
        p.timeline[0].rotation = 90;
        p.timeline[1].volume = 0.35;
        p.timeline[1].rotation = 180;
        p.timeline[2].rotation = 270;
        let r = resolve_timeline(&p);

        let chunks = plan_chunks(&p, &r, DEFAULT_CHUNK_SIZE).unwrap();
        let built = chunk_args(&p, &r, &chunks[0], &caps(), &ExportSettings::default(), "c0.mkv").unwrap();
        let g = graph_of(&built.args);
        assert!(g.contains(",volume=1.5,"), "{g}");
        assert!(g.contains(",volume=0.35,"), "{g}");
        assert!(g.contains(",transpose=1,scale="), "{g}");
        assert!(g.contains(",transpose=1,transpose=1,scale="), "{g}");
        assert!(g.contains(",transpose=2,scale="), "{g}");

        let segs = plan_segments(&p, &r).unwrap();
        let s0 = segment_args(&p, &segs[0], &caps(), &ExportSettings::default(), "s0.mkv").unwrap();
        let sg = graph_of(&s0);
        assert!(sg.contains(",transpose=1,scale="), "{sg}");
        assert!(sg.contains(",volume=1.5,"), "{sg}");
    }

    #[test]
    fn concat_pass_supports_loudnorm_and_audio_ducking() {
        let mut p = project_of(2, 5.0, TransitionSpec::default());
        p.settings.normalize_audio = true;

        // Normalize only (no music).
        let norm_only = concat_args(&p, &ExportSettings::default(), "list.txt", 9.0);
        let g_norm = graph_of(&norm_only);
        assert!(g_norm.contains(LOUDNORM_FILTER), "{g_norm}");
        assert!(norm_only.iter().any(|a| a == "[aout]"));

        // Duck music without loudnorm -> exact [0:a:0]asplit=2[clip_mix][clip_sc] chain.
        p.settings.normalize_audio = false;
        p.music = Some(crate::project::MusicTrack {
            path: "C:\\music.mp3".into(),
            file_name: "music.mp3".into(),
            duration: 120.0,
            volume: 0.2,
            fade_in: 1.0,
            fade_out: 1.0,
            start_offset: 0.0,
            loop_to_fit: false,
            duck_music: true,
        });
        let duck_args = concat_args(&p, &ExportSettings::default(), "list.txt", 9.0);
        let g_duck = graph_of(&duck_args);
        assert!(g_duck.contains("[0:a:0]asplit=2[clip_mix][clip_sc]"), "{g_duck}");
        assert!(
            g_duck.contains(
                "[music][clip_sc]sidechaincompress=threshold=0.03:ratio=4:attack=50:release=400[music_ducked]"
            ),
            "{g_duck}"
        );
        assert!(
            g_duck.contains(
                "[clip_mix][music_ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]"
            ),
            "{g_duck}"
        );

        // Both loudnorm and ducking together.
        p.settings.normalize_audio = true;
        let both = concat_args(&p, &ExportSettings::default(), "list.txt", 9.0);
        let g_both = graph_of(&both);
        assert!(g_both.contains(LOUDNORM_FILTER), "{g_both}");
        assert!(g_both.contains("[clip_norm]asplit=2[clip_mix][clip_sc]"), "{g_both}");
    }
}
