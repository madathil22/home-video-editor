//! Shared visual filtergraph builders for slides, still photos (with optional
//! Ken Burns zoom), and blurred background fill for portrait/narrow clips.
//!
//! Used by both [`super::segmented`] (chunked/segmented export) and
//! [`super::filtergraph`] (single-graph export) so the two paths always produce
//! identical visual output.

use std::path::Path;

use super::filtergraph::fmt;
use crate::project::{MediaItem, SlideConfig};

/// Color palette for a generated Title / Chapter / Ending slide.
#[derive(Clone, Copy, Debug)]
pub struct SlideThemeSpec {
    pub c0: &'static str,
    pub c1: &'static str,
    pub accent: &'static str,
    pub title_color: &'static str,
    pub subtitle_color: &'static str,
}

pub fn slide_theme(name: &str) -> SlideThemeSpec {
    match name {
        "sunset" => SlideThemeSpec {
            c0: "0x26101e",
            c1: "0x4a1d24",
            accent: "0xfb923c",
            title_color: "white",
            subtitle_color: "0xfde68a",
        },
        "ocean" => SlideThemeSpec {
            c0: "0x061b26",
            c1: "0x0f3b4c",
            accent: "0x2dd4bf",
            title_color: "white",
            subtitle_color: "0xbae6fd",
        },
        "cinema" => SlideThemeSpec {
            c0: "0x0a0a0d",
            c1: "0x1a1a22",
            accent: "0xeab308",
            title_color: "white",
            subtitle_color: "0xd4d4d8",
        },
        // "midnight" and any unrecognised preset fall back here.
        _ => SlideThemeSpec {
            c0: "0x0b1021",
            c1: "0x162447",
            accent: "0x22d3ee",
            title_color: "white",
            subtitle_color: "0xcbd5e1",
        },
    }
}

/// Escape user-supplied text for `drawtext=expansion=none:text='...'`.
///
/// Single quotes cannot be escaped cleanly inside single-quoted ffmpeg filter
/// option values, so ASCII apostrophes are mapped to the typographic right
/// single quote (`’`), which renders crisply in Segoe UI and keeps filtergraph
/// quoting unambiguous.
pub fn escape_drawtext(text: &str) -> String {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut out = String::with_capacity(normalized.len());
    for ch in normalized.chars() {
        match ch {
            '\'' => out.push('\u{2019}'),
            '\\' => out.push_str("\\\\"),
            ':' => out.push_str("\\:"),
            _ => out.push(ch),
        }
    }
    out
}

/// Resolve a readable system TrueType font for `drawtext` on Windows, falling
/// back cleanly to fontconfig defaults on platforms without Windows Fonts.
fn fontfile_option(bold: bool) -> String {
    let candidates: &[&str] = if bold {
        &[
            "C:/Windows/Fonts/segoeuib.ttf",
            "C:/Windows/Fonts/arialbd.ttf",
            "C:/Windows/Fonts/segoeui.ttf",
        ]
    } else {
        &[
            "C:/Windows/Fonts/segoeui.ttf",
            "C:/Windows/Fonts/arial.ttf",
        ]
    };

    for path in candidates {
        if Path::new(path).exists() {
            let escaped = path.replace(':', "\\:");
            return format!("fontfile='{escaped}':");
        }
    }
    String::new()
}

/// Whether a clip should receive a blurred zoomed background fill instead of
/// black pillarbox bars.
///
/// `MediaItem` already stores display dimensions (swapped for 90°/270°
/// rotation by `probe.rs`), so comparing aspect ratios directly handles both
/// native vertical files and rotated phone videos.
pub fn should_blur_background(media: &MediaItem, out_w: u32, out_h: u32, enabled: bool) -> bool {
    if !enabled || media.width == 0 || media.height == 0 || out_w == 0 || out_h == 0 {
        return false;
    }
    let src_ar = media.width as f64 / media.height as f64;
    let dst_ar = out_w as f64 / out_h as f64;
    src_ar < dst_ar - 0.05
}

/// Like [`should_blur_background`], but accounts for a manual per-clip
/// rotation override (`90`/`270` swap the frame's width and height).
pub fn should_blur_background_rotated(
    media: &MediaItem,
    clip_rotation: u16,
    out_w: u32,
    out_h: u32,
    enabled: bool,
) -> bool {
    if clip_rotation == 90 || clip_rotation == 270 {
        let mut swapped = media.clone();
        std::mem::swap(&mut swapped.width, &mut swapped.height);
        should_blur_background(&swapped, out_w, out_h, enabled)
    } else {
        should_blur_background(media, out_w, out_h, enabled)
    }
}

/// Build the canvas-fitting filter chain (either plain letterbox/pillarbox pad
/// or blurred zoomed backdrop fill) starting from `in_prefix` and leaving the
/// final output pad unlabelled so callers can chain further filters.
pub fn fit_canvas_chain(
    in_prefix: &str,
    out_w: u32,
    out_h: u32,
    blur: bool,
    tag: &str,
) -> String {
    if blur {
        format!(
            "{in_prefix}split[vbg_{tag}][vfg_{tag}];\
             [vbg_{tag}]scale={out_w}:{out_h}:force_original_aspect_ratio=increase,crop={out_w}:{out_h},gblur=sigma=28[vbgb_{tag}];\
             [vfg_{tag}]scale={out_w}:{out_h}:force_original_aspect_ratio=decrease[vfgs_{tag}];\
             [vbgb_{tag}][vfgs_{tag}]overlay=(W-w)/2:(H-h)/2,setsar=1"
        )
    } else {
        format!(
            "{in_prefix}scale={out_w}:{out_h}:force_original_aspect_ratio=decrease,\
             pad={out_w}:{out_h}:(ow-iw)/2:(oh-ih)/2,setsar=1"
        )
    }
}

/// lavfi source spec for a slide background gradient. Only 0.2s is requested
/// because the filter chain freezes frame 0, renders text once, and loops it.
pub fn slide_lavfi_spec(slide: &SlideConfig, w: u32, h: u32, fps: f64) -> String {
    let theme = slide_theme(&slide.theme);
    format!(
        "gradients=s={w}x{h}:r={}:d=0.2:c0={}:c1={}:x0=0:y0=0:x1={w}:y1={h}:speed=0",
        fmt(fps),
        theme.c0,
        theme.c1,
    )
}

/// Build the video filter chain for a generated slide covering `[0..clip_len]`.
///
/// The background, accent divider, title, and subtitle are rendered onto a
/// single frame and then looped for `clip_len` before applying `fade` in/out,
/// keeping 4K slide rendering fast while remaining frame-accurate across chunk
/// boundaries.
pub fn slide_video_chain(
    input_idx: usize,
    slide: &SlideConfig,
    clip_len: f64,
    w: u32,
    h: u32,
    fps: f64,
) -> String {
    let theme = slide_theme(&slide.theme);
    let title_text = slide.title.trim();
    let sub_text = slide.subtitle.trim();
    let has_title = !title_text.is_empty();
    let has_sub = !sub_text.is_empty();

    let title_size = ((h as f64 * 0.068).round() as u32).max(20);
    let sub_size = ((h as f64 * 0.032).round() as u32).max(14);
    let bar_w = ((w as f64 * 0.10).round() as u32).max(40);
    let bar_h = ((h as f64 * 0.0045).round() as u32).max(2);

    let bar_y = if has_sub { "h*0.51" } else { "h*0.57" };
    let title_y = if has_sub {
        "h*0.47-text_h"
    } else {
        "(h-text_h)/2-h*0.02"
    };
    let sub_y = if has_title {
        "h*0.55"
    } else {
        "(h-text_h)/2"
    };

    let mut chain = format!(
        "[{input_idx}:v:0]trim=end_frame=1,setpts=PTS-STARTPTS,\
         drawbox=x=(w-{bar_w})/2:y={bar_y}:w={bar_w}:h={bar_h}:color={}@0.85:t=fill",
        theme.accent
    );

    if has_title {
        let font = fontfile_option(true);
        let escaped = escape_drawtext(title_text);
        chain.push_str(&format!(
            ",drawtext={font}expansion=none:text='{escaped}':text_align=M+C:\
             fontcolor={}:fontsize={title_size}:line_spacing=10:\
             x=(w-text_w)/2:y={title_y}",
            theme.title_color
        ));
    }

    if has_sub {
        let font = fontfile_option(false);
        let escaped = escape_drawtext(sub_text);
        chain.push_str(&format!(
            ",drawtext={font}expansion=none:text='{escaped}':text_align=M+C:\
             fontcolor={}:fontsize={sub_size}:line_spacing=8:\
             x=(w-text_w)/2:y={sub_y}",
            theme.subtitle_color
        ));
    }

    let total_frames = ((clip_len * fps).ceil() as u64).max(1) + 1;
    let extra_loops = total_frames.saturating_sub(1);
    let fps_s = fmt(fps);

    chain.push_str(&format!(
        ",format=yuv444p,loop=loop={extra_loops}:size=1:start=0,\
         setpts=N/({fps_s}*TB),fps={fps_s},trim=start=0:end={},setpts=PTS-STARTPTS",
        fmt(clip_len),
    ));

    let max_fade = (clip_len / 2.0).max(0.0);
    let fade_in = slide.fade_in.clamp(0.0, max_fade);
    let fade_out = slide.fade_out.clamp(0.0, max_fade);

    if fade_in > 0.01 {
        chain.push_str(&format!(",fade=t=in:st=0:d={}", fmt(fade_in)));
    }
    if fade_out > 0.01 {
        let fade_out_start = (clip_len - fade_out).max(0.0);
        chain.push_str(&format!(
            ",fade=t=out:st={}:d={}",
            fmt(fade_out_start),
            fmt(fade_out)
        ));
    }

    chain.push_str(",setsar=1,settb=AVTB");
    chain
}

/// Build the video filter chain for a still photo covering `[0..clip_len]`.
///
/// The source is opened with `-loop 1 -framerate <fps> -t <clip_len> -i <path>`.
/// When Ken Burns or blurred background fill is active, the single image frame
/// is fitted once before zooming or looping so 4K blur/scale never repeats
/// per-frame work.
#[allow(clippy::too_many_arguments)]
pub fn image_video_chain(
    input_idx: usize,
    clip_len: f64,
    w: u32,
    h: u32,
    fps: f64,
    ken_burns: bool,
    blur: bool,
    tag: &str,
) -> String {
    image_video_chain_rotated(input_idx, clip_len, w, h, fps, ken_burns, blur, tag, "")
}

/// [`image_video_chain`] with an optional rotation filter suffix (e.g.
/// `",transpose=1"`) applied to the photo before fitting it to the canvas.
#[allow(clippy::too_many_arguments)]
pub fn image_video_chain_rotated(
    input_idx: usize,
    clip_len: f64,
    w: u32,
    h: u32,
    fps: f64,
    ken_burns: bool,
    blur: bool,
    tag: &str,
    rot: &str,
) -> String {
    let fps_s = fmt(fps);
    if ken_burns {
        let total_frames = ((clip_len * fps).ceil() as u64).max(1);
        let denom = total_frames.saturating_sub(1).max(1);
        let single_prefix = format!("[{input_idx}:v:0]trim=end_frame=1,setpts=PTS-STARTPTS{rot},");
        let fitted = fit_canvas_chain(&single_prefix, w, h, blur, tag);
        format!(
            "{fitted},zoompan=z='1+0.08*on/{denom}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':\
             d={total_frames}:s={w}x{h}:fps={fps_s},setsar=1,setpts=PTS-STARTPTS,settb=AVTB"
        )
    } else if blur {
        let total_frames = ((clip_len * fps).ceil() as u64).max(1) + 1;
        let extra_loops = total_frames.saturating_sub(1);
        let single_prefix = format!("[{input_idx}:v:0]trim=end_frame=1,setpts=PTS-STARTPTS{rot},");
        let fitted = fit_canvas_chain(&single_prefix, w, h, true, tag);
        format!(
            "{fitted},format=yuv444p,loop=loop={extra_loops}:size=1:start=0,\
             setpts=N/({fps_s}*TB),fps={fps_s},trim=start=0:end={},setpts=PTS-STARTPTS,settb=AVTB",
            fmt(clip_len),
        )
    } else {
        let prefix = format!("[{input_idx}:v:0]fps={fps_s}{rot},");
        let fitted = fit_canvas_chain(&prefix, w, h, false, tag);
        format!("{fitted},setpts=PTS-STARTPTS,settb=AVTB")
    }
}

/// Build the video filter chain for a standard video clip (with optional
/// blurred background fill for portrait/narrow clips).
pub fn video_clip_chain(
    input_idx: usize,
    w: u32,
    h: u32,
    fps: f64,
    blur: bool,
    tag: &str,
) -> String {
    let prefix = format!("[{input_idx}:v:0]fps={},", fmt(fps));
    let fitted = fit_canvas_chain(&prefix, w, h, blur, tag);
    format!("{fitted},setpts=PTS-STARTPTS,settb=AVTB")
}

/// [`video_clip_chain`] with optional speed (`speed_v`, e.g. `",setpts=PTS/2"`)
/// and manual rotation (`rot_v`, e.g. `",transpose=1"`) suffixes applied
/// before the canvas fit so rotated/retimed clips scale correctly.
#[allow(clippy::too_many_arguments)]
pub fn video_clip_chain_fx(
    input_idx: usize,
    w: u32,
    h: u32,
    fps: f64,
    blur: bool,
    tag: &str,
    speed_v: &str,
    rot_v: &str,
) -> String {
    let prefix = if speed_v.is_empty() {
        format!("[{input_idx}:v:0]fps={}{rot_v},", fmt(fps))
    } else {
        format!(
            "[{input_idx}:v:0]setpts=PTS-STARTPTS{speed_v},fps={}{rot_v},",
            fmt(fps)
        )
    };
    let fitted = fit_canvas_chain(&prefix, w, h, blur, tag);
    format!("{fitted},setpts=PTS-STARTPTS,settb=AVTB")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::MediaKind;

    fn sample_media(w: u32, h: u32) -> MediaItem {
        MediaItem {
            id: "m0".into(),
            path: "C:\\clip.mp4".into(),
            file_name: "clip.mp4".into(),
            kind: MediaKind::Video,
            proxy_path: None,
            thumbnail_path: None,
            duration: 10.0,
            width: w,
            height: h,
            fps: 30.0,
            has_audio: true,
            rotation: 0,
            video_codec: "h264".into(),
            creation_time: None,
        }
    }

    #[test]
    fn escapes_special_characters_for_drawtext() {
        let escaped = escape_drawtext("Mom's Trip: 100% \\ Day 2\r\nYellowstone");
        assert!(!escaped.contains('\''));
        assert!(escaped.contains('\u{2019}'));
        assert!(escaped.contains("\\:"));
        assert!(escaped.contains("\\\\"));
        assert!(!escaped.contains('\r'));
        assert!(escaped.contains('\n'));
    }

    #[test]
    fn detects_narrow_clips_for_blurred_background() {
        let portrait = sample_media(1080, 1920);
        let landscape = sample_media(3840, 2160);
        let square = sample_media(1080, 1080);

        assert!(should_blur_background(&portrait, 3840, 2160, true));
        assert!(should_blur_background(&square, 3840, 2160, true));
        assert!(!should_blur_background(&landscape, 3840, 2160, true));
        assert!(!should_blur_background(&portrait, 3840, 2160, false));
    }

    #[test]
    fn blur_canvas_chain_contains_gblur_and_overlay() {
        let chain = fit_canvas_chain("[0:v:0]fps=30,", 1920, 1080, true, "c0");
        assert!(chain.contains("force_original_aspect_ratio=increase"));
        assert!(chain.contains("crop=1920:1080"));
        assert!(chain.contains("gblur=sigma=28"));
        assert!(chain.contains("force_original_aspect_ratio=decrease"));
        assert!(chain.contains("overlay=(W-w)/2:(H-h)/2,setsar=1"));
    }

    #[test]
    fn slide_chain_includes_text_and_fades() {
        let slide = SlideConfig {
            title: "Day 2 — Yellowstone".into(),
            subtitle: "Family Trip".into(),
            theme: "ocean".into(),
            fade_in: 0.5,
            fade_out: 0.75,
        };
        let chain = slide_video_chain(0, &slide, 4.0, 1920, 1080, 30.0);
        assert!(chain.contains("Day 2 — Yellowstone"));
        assert!(chain.contains("Family Trip"));
        assert!(chain.contains("fade=t=in:st=0:d=0.5"));
        assert!(chain.contains("fade=t=out:st=3.25:d=0.75"));
        assert!(chain.contains("expansion=none"));
    }

    #[test]
    fn ken_burns_image_chain_uses_zoompan() {
        let chain = image_video_chain(0, 4.0, 1920, 1080, 30.0, true, false, "p0");
        assert!(chain.contains("zoompan=z='1+0.08*on/119'"));
        assert!(chain.contains("d=120:s=1920x1080:fps=30"));
    }
}
