use std::path::{Path, PathBuf};
use std::process::Command;

use hve_lib::ffmpeg::caps::Capabilities;
use hve_lib::ffmpeg::filtergraph::{
    build_export_args, capture_frame_args, ExportPreset, ExportSettings,
};
use hve_lib::ffmpeg::segmented::{chunk_args, concat_args, concat_list, plan_chunks};
use hve_lib::project::{
    resolve_timeline, Clip, MediaItem, MediaKind, MusicTrack, Project, ProjectSettings,
    TransitionSpec,
};

struct TempDir(PathBuf);

impl TempDir {
    fn new(prefix: &str) -> Self {
        let base = std::env::var_os("HVE_SMOKE_TMP_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let dir = base.join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("create temp test dir");
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn bundled_binary(stem: &str) -> Option<PathBuf> {
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let exe = format!("{stem}-x86_64-pc-windows-msvc.exe");
    let candidate = manifest.join("binaries").join(exe);
    candidate.exists().then_some(candidate)
}

fn run_ok(bin: &Path, args: &[String]) -> String {
    let out = Command::new(bin)
        .args(args)
        .output()
        .unwrap_or_else(|e| panic!("failed to spawn {}: {e}", bin.display()));
    assert!(
        out.status.success(),
        "{} failed (exit {:?}):\nargs: {:?}\nstderr:\n{}",
        bin.display(),
        out.status.code(),
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).to_string()
}

fn generate_clip(ffmpeg: &Path, out: &Path, duration_secs: u32, freq_hz: u32, color: &str) {
    let dur = duration_secs.to_string();
    let v_src = format!("color=c={color}:s=640x360:r=30:d={dur}");
    let a_src = format!("sine=frequency={freq_hz}:sample_rate=48000:duration={dur}");
    let args: Vec<String> = [
        "-hide_banner",
        "-v",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        v_src.as_str(),
        "-f",
        "lavfi",
        "-i",
        a_src.as_str(),
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-ar",
        "48000",
        "-ac",
        "2",
        out.to_str().unwrap(),
    ]
    .into_iter()
    .map(String::from)
    .collect();
    run_ok(ffmpeg, &args);
}

fn generate_music(ffmpeg: &Path, out: &Path, duration_secs: u32) {
    let a_src = format!("sine=frequency=220:sample_rate=48000:duration={duration_secs}");
    let args: Vec<String> = [
        "-hide_banner",
        "-v",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        a_src.as_str(),
        "-c:a",
        "libmp3lame",
        "-ar",
        "48000",
        "-ac",
        "2",
        out.to_str().unwrap(),
    ]
    .into_iter()
    .map(String::from)
    .collect();
    run_ok(ffmpeg, &args);
}

fn probe_json(ffprobe: &Path, path: &Path) -> serde_json::Value {
    let args: Vec<String> = [
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        path.to_str().unwrap(),
    ]
    .into_iter()
    .map(String::from)
    .collect();
    let stdout = run_ok(ffprobe, &args);
    serde_json::from_str(&stdout).expect("valid ffprobe json")
}

#[test]
fn real_ffmpeg_smoke_volume_loudnorm_ducking_rotation_speed_and_cover() {
    let Some(ffmpeg) = bundled_binary("ffmpeg") else {
        eprintln!("skipping real ffmpeg smoke test: bundled ffmpeg not present");
        return;
    };
    let Some(ffprobe) = bundled_binary("ffprobe") else {
        eprintln!("skipping real ffmpeg smoke test: bundled ffprobe not present");
        return;
    };

    let tmp = TempDir::new("hve-smoke");
    let c0_path = tmp.path().join("c0.mp4");
    let c1_path = tmp.path().join("c1.mp4");
    let c2_path = tmp.path().join("c2.mp4");
    let music_path = tmp.path().join("music.mp3");

    generate_clip(&ffmpeg, &c0_path, 4, 440, "blue");
    generate_clip(&ffmpeg, &c1_path, 8, 660, "green");
    generate_clip(&ffmpeg, &c2_path, 8, 880, "red");
    generate_music(&ffmpeg, &music_path, 16);

    let make_media = |id: &str, path: &Path, dur: f64| MediaItem {
        id: id.into(),
        path: path.to_string_lossy().to_string(),
        file_name: path.file_name().unwrap().to_string_lossy().to_string(),
        kind: MediaKind::Video,
        proxy_path: None,
        thumbnail_path: None,
        duration: dur,
        width: 640,
        height: 360,
        fps: 30.0,
        has_audio: true,
        rotation: 0,
        video_codec: "h264".into(),
        creation_time: None,
    };

    let project = Project {
        version: 1,
        settings: ProjectSettings {
            width: 640,
            height: 360,
            fps: 30.0,
            normalize_audio: true,
            blur_vertical_background: false,
        },
        media: vec![
            make_media("m0", &c0_path, 4.0),
            make_media("m1", &c1_path, 8.0),
            make_media("m2", &c2_path, 8.0),
        ],
        timeline: vec![
            // 4s @ 0.5x = 8s timeline, rotated 90 deg, volume 160%
            Clip {
                id: "c0".into(),
                media_id: "m0".into(),
                in_point: 0.0,
                out_point: 4.0,
                muted: false,
                volume: 1.6,
                rotation: 90,
                speed: 0.5,
                ken_burns: false,
                slide: None,
            },
            // 8s @ 2x = 4s timeline, rotated 180 deg, volume 50%
            Clip {
                id: "c1".into(),
                media_id: "m1".into(),
                in_point: 0.0,
                out_point: 8.0,
                muted: false,
                volume: 0.5,
                rotation: 180,
                speed: 2.0,
                ken_burns: false,
                slide: None,
            },
            // 8s @ 4x = 2s timeline, rotated 270 deg, volume 100%
            Clip {
                id: "c2".into(),
                media_id: "m2".into(),
                in_point: 0.0,
                out_point: 8.0,
                muted: false,
                volume: 1.0,
                rotation: 270,
                speed: 4.0,
                ken_burns: false,
                slide: None,
            },
        ],
        default_transition: TransitionSpec {
            kind: "fade".into(),
            duration: 1.0,
            enabled: true,
        },
        transition_overrides: vec![],
        music: Some(MusicTrack {
            path: music_path.to_string_lossy().to_string(),
            file_name: "music.mp3".into(),
            volume: 0.25,
            fade_in: 1.0,
            fade_out: 1.0,
            start_offset: 0.0,
            duration: 16.0,
            loop_to_fit: false,
            duck_music: true,
        }),
    };

    let resolved = resolve_timeline(&project);
    // 8 + 4 + 2 - 1 - 1 = 12.0s
    assert!((resolved.total_duration - 12.0).abs() < 1e-6);

    let caps = Capabilities::default();
    let out_chunked = tmp.path().join("export_chunked.mp4");
    let export_settings = ExportSettings {
        output_path: out_chunked.to_string_lossy().to_string(),
        width: 640,
        height: 360,
        fps: 30.0,
        codec: "h264".into(),
        quality: 28,
        bitrate_mbps: 4,
        audio_bitrate_kbps: 128,
        use_nvdec: false,
        preset: ExportPreset::Fast,
    };

    // 1. Run chunked export (chunk_size=2 to force a multi-chunk boundary across a transition!)
    let chunks = plan_chunks(&project, &resolved, 2).unwrap();
    assert_eq!(chunks.len(), 2);
    let mut chunk_paths = Vec::new();
    for (i, chunk) in chunks.iter().enumerate() {
        let p = tmp.path().join(format!("chunk{i:05}.mkv"));
        let built = chunk_args(
            &project,
            &resolved,
            chunk,
            &caps,
            &export_settings,
            p.to_str().unwrap(),
        )
        .unwrap();
        run_ok(&ffmpeg, &built.args);
        chunk_paths.push(p.to_string_lossy().to_string());
    }
    let list_path = tmp.path().join("chunks.txt");
    std::fs::write(&list_path, concat_list(&chunk_paths)).unwrap();
    let concat = concat_args(
        &project,
        &export_settings,
        list_path.to_str().unwrap(),
        resolved.total_duration,
    );
    run_ok(&ffmpeg, &concat);

    let probed = probe_json(&ffprobe, &out_chunked);
    let streams = probed["streams"].as_array().unwrap();
    let v = streams
        .iter()
        .find(|s| s["codec_type"] == "video")
        .expect("video stream");
    let a = streams
        .iter()
        .find(|s| s["codec_type"] == "audio")
        .expect("audio stream");
    assert_eq!(v["width"].as_u64(), Some(640));
    assert_eq!(v["height"].as_u64(), Some(360));
    assert_eq!(a["codec_name"].as_str(), Some("aac"));
    assert_eq!(a["sample_rate"].as_str(), Some("48000"));
    let dur: f64 = probed["format"]["duration"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!(
        (dur - resolved.total_duration).abs() < 0.35,
        "chunked output duration {dur} drifted from resolved {}",
        resolved.total_duration
    );

    // 2. Also verify single-pass filtergraph export runs cleanly through real FFmpeg 8.1.4.
    let out_single = tmp.path().join("export_single.mp4");
    let single_settings = ExportSettings {
        output_path: out_single.to_string_lossy().to_string(),
        ..export_settings
    };
    let single = build_export_args(&project, &resolved, &caps, &single_settings).unwrap();
    run_ok(&ffmpeg, &single.args);
    let probed_single = probe_json(&ffprobe, &out_single);
    let dur_single: f64 = probed_single["format"]["duration"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!(
        (dur_single - resolved.total_duration).abs() < 0.35,
        "single-pass duration {dur_single} drifted from resolved {}",
        resolved.total_duration
    );

    // 3. Extract a real cover frame PNG (from rotated 90 deg 0.5x clip 0) and JPG (from clip 2).
    let cover_png = tmp.path().join("cover.png");
    let png_args = capture_frame_args(&project, 3.0, cover_png.to_str().unwrap()).unwrap();
    run_ok(&ffmpeg, &png_args);
    let probed_png = probe_json(&ffprobe, &cover_png);
    let pv = &probed_png["streams"][0];
    assert_eq!(pv["codec_name"].as_str(), Some("png"));
    assert_eq!(pv["width"].as_u64(), Some(640));
    assert_eq!(pv["height"].as_u64(), Some(360));

    let cover_jpg = tmp.path().join("cover.jpg");
    let jpg_args = capture_frame_args(&project, 11.5, cover_jpg.to_str().unwrap()).unwrap();
    run_ok(&ffmpeg, &jpg_args);
    let probed_jpg = probe_json(&ffprobe, &cover_jpg);
    let jv = &probed_jpg["streams"][0];
    assert_eq!(jv["codec_name"].as_str(), Some("mjpeg"));
    assert_eq!(jv["width"].as_u64(), Some(640));
    assert_eq!(jv["height"].as_u64(), Some(360));
}
