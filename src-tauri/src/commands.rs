use parking_lot::Mutex;
use tauri::{AppHandle, State};

use crate::disk::{check_export_disk_space_for, DiskSpaceReport};
use crate::ffmpeg::caps::Capabilities;
use crate::ffmpeg::export::{
    run_segmented_export, ExportState, SegmentJob, GPU_CHUNK_CONCURRENCY,
};
use crate::ffmpeg::filtergraph::{capture_frame_args, ExportSettings};
use crate::ffmpeg::probe::{probe_audio, probe_video, AudioInfo};
use crate::ffmpeg::proxy::{
    cache_stats, clear_cache, ensure_proxy, CacheStats, ProxyQueue, ProxyResult,
};
use crate::ffmpeg::segmented::{
    chunk_args, concat_args, concat_list, plan_chunks, DEFAULT_CHUNK_SIZE,
};
use crate::ffmpeg::{caps as caps_mod, proxy};
use crate::project::{resolve_timeline, MediaItem, Project, ResolvedTimeline};
use crate::updater::{self, UpdateCheckResult};

/// Tauri commands must return a serialisable error, and `anyhow::Error` is not.
/// Everything user-facing is funnelled through a plain string so the UI can show
/// ffmpeg's own words rather than a generic failure.
type CmdResult<T> = Result<T, String>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

#[derive(Default)]
pub struct CapsCache(pub Mutex<Option<Capabilities>>);

/// Holds a `.hveproj` file path passed on the command line (e.g. when the user
/// double-clicks a saved project file in Explorer or Finder).
#[derive(Default)]
pub struct StartupProject(pub Mutex<Option<String>>);

impl StartupProject {
    pub fn from_env() -> Self {
        Self(Mutex::new(extract_project_arg(std::env::args().skip(1))))
    }
}

/// Find the first `.hveproj` file path in CLI arguments, ignoring flags (`-...`).
pub fn extract_project_arg<I, S>(args: I) -> Option<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    for raw in args {
        let trimmed = raw.as_ref().trim();
        if trimmed.is_empty() || trimmed.starts_with('-') {
            continue;
        }
        let path = std::path::Path::new(trimmed);
        let is_hveproj = path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("hveproj"));
        if is_hveproj {
            if path.is_relative() {
                if let Ok(cwd) = std::env::current_dir() {
                    return Some(cwd.join(path).to_string_lossy().to_string());
                }
            }
            return Some(trimmed.to_string());
        }
    }
    None
}

#[tauri::command]
pub fn get_startup_project(state: State<'_, StartupProject>) -> Option<String> {
    state.0.lock().clone()
}

/// Capability probing runs trial encodes, so it is done once and reused.
///
/// The lock is deliberately taken and released inside its own scope: holding a
/// `parking_lot` guard across an `.await` would make the command future
/// non-`Send`, which Tauri rejects.
async fn caps_for(app: &AppHandle, cache: &CapsCache) -> Capabilities {
    let cached = cache.0.lock().clone();
    if let Some(c) = cached {
        return c;
    }
    let detected = caps_mod::detect(app).await;
    *cache.0.lock() = Some(detected.clone());
    detected
}

#[tauri::command]
pub async fn detect_capabilities(
    app: AppHandle,
    cache: State<'_, CapsCache>,
) -> CmdResult<Capabilities> {
    Ok(caps_for(&app, &cache).await)
}

#[tauri::command]
pub async fn probe_media(app: AppHandle, path: String) -> CmdResult<MediaItem> {
    probe_video(&app, &path).await.map_err(err)
}

#[tauri::command]
pub async fn probe_music(app: AppHandle, path: String) -> CmdResult<AudioInfo> {
    probe_audio(&app, &path).await.map_err(err)
}

#[tauri::command]
pub async fn generate_proxy(
    app: AppHandle,
    queue: State<'_, ProxyQueue>,
    cache: State<'_, CapsCache>,
    media_id: String,
    path: String,
    duration: f64,
) -> CmdResult<ProxyResult> {
    let caps = caps_for(&app, &cache).await;

    // Bound concurrency so a 40-clip import does not spawn 40 transcodes.
    let _permit = queue.semaphore.acquire().await.map_err(err)?;
    ensure_proxy(&app, &media_id, &path, duration, &caps)
        .await
        .map_err(err)
}

/// The single source of truth for timeline layout. The UI calls this on every
/// project mutation so preview and export can never drift apart.
#[tauri::command]
pub fn resolve_project(project: Project) -> ResolvedTimeline {
    resolve_timeline(&project)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPlan {
    pub total_duration: f64,
    pub encoder: String,
    pub hardware: bool,
    pub command_preview: String,
}

/// Resolve what an export *would* do without running it, so the export dialog
/// can show the encoder, the true output length, and the exact command.
#[tauri::command]
pub async fn plan_export(
    app: AppHandle,
    cache: State<'_, CapsCache>,
    project: Project,
    settings: ExportSettings,
) -> CmdResult<ExportPlan> {
    let caps = caps_for(&app, &cache).await;

    let resolved = resolve_timeline(&project);
    let chunks = plan_chunks(&project, &resolved, DEFAULT_CHUNK_SIZE).map_err(err)?;
    let prefer_hevc = settings.codec.eq_ignore_ascii_case("hevc");
    let hardware = caps.uses_hardware(prefer_hevc);
    let concurrency = if hardware { GPU_CHUNK_CONCURRENCY } else { 1 };

    let transitions: usize = chunks.iter().map(|c| c.transition_count).sum();
    let first = chunks
        .first()
        .map(|c| chunk_args(&project, &resolved, c, &caps, &settings, "chunk00000.mkv"))
        .transpose()
        .map_err(err)?
        .map(|b| b.args)
        .unwrap_or_default();
    let concat = concat_args(&project, &settings, "chunks.txt", resolved.total_duration);
    let parallel_note = if concurrency > 1 && chunks.len() > 1 {
        format!(", {concurrency} parallel")
    } else {
        String::new()
    };

    Ok(ExportPlan {
        total_duration: resolved.total_duration,
        encoder: caps.video_encoder(prefer_hevc).to_string(),
        hardware,
        command_preview: format!(
            "{} chunks ({} transitions{}), then one concat pass.\n\n\
             # first chunk\nffmpeg {}\n\n# stitch\nffmpeg {}",
            chunks.len(),
            transitions,
            parallel_note,
            first.join(" "),
            concat.join(" ")
        ),
    })
}

#[tauri::command]
pub fn check_export_disk_space(
    output_path: String,
    duration_secs: f64,
    bitrate_mbps: u32,
    audio_bitrate_kbps: u32,
) -> CmdResult<DiskSpaceReport> {
    check_export_disk_space_for(&output_path, duration_secs, bitrate_mbps, audio_bitrate_kbps)
}

#[tauri::command]
pub async fn start_export(
    app: AppHandle,
    state: State<'_, ExportState>,
    cache: State<'_, CapsCache>,
    project: Project,
    settings: ExportSettings,
) -> CmdResult<()> {
    let caps = caps_for(&app, &cache).await;

    let resolved = resolve_timeline(&project);
    let chunks = plan_chunks(&project, &resolved, DEFAULT_CHUNK_SIZE).map_err(err)?;
    let prefer_hevc = settings.codec.eq_ignore_ascii_case("hevc");
    let concurrency = if caps.uses_hardware(prefer_hevc) {
        GPU_CHUNK_CONCURRENCY
    } else {
        1
    };

    // Each chunk renders to its own file in a scratch directory that is
    // removed when the export ends.
    let workdir = std::env::temp_dir().join(format!("hve-export-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&workdir)
        .map_err(|e| format!("could not create the working directory: {e}"))?;

    let mut jobs = Vec::with_capacity(chunks.len());
    let mut paths = Vec::with_capacity(chunks.len());
    for (i, chunk) in chunks.iter().enumerate() {
        let path = workdir.join(format!("chunk{i:05}.mkv"));
        let path_str = path.to_string_lossy().to_string();
        let graph_path = workdir.join(format!("chunk{i:05}.graph"));
        let mut built =
            chunk_args(&project, &resolved, chunk, &caps, &settings, &path_str).map_err(err)?;
        if let Some(graph) = built.use_filter_script(&graph_path.to_string_lossy()) {
            std::fs::write(&graph_path, graph)
                .map_err(|e| format!("could not write the chunk filtergraph: {e}"))?;
        }
        jobs.push(SegmentJob {
            args: built.args,
            duration: chunk.duration,
        });
        paths.push(path_str);
    }

    let list_path = workdir.join("chunks.txt");
    std::fs::write(&list_path, concat_list(&paths))
        .map_err(|e| format!("could not write the chunk list: {e}"))?;

    let concat = concat_args(
        &project,
        &settings,
        &list_path.to_string_lossy(),
        resolved.total_duration,
    );

    run_segmented_export(
        &app,
        &state,
        jobs,
        concat,
        resolved.total_duration,
        settings.output_path.clone(),
        workdir,
        concurrency,
    )
    .await
    .map_err(err)
}

#[tauri::command]
pub fn cancel_export(state: State<'_, ExportState>) -> CmdResult<()> {
    state.cancel().map_err(err)
}

#[tauri::command]
pub fn save_project(path: String, project: Project) -> CmdResult<()> {
    let json = serde_json::to_string_pretty(&project).map_err(err)?;
    std::fs::write(&path, json).map_err(err)
}

#[tauri::command]
pub fn load_project(path: String) -> CmdResult<Project> {
    let text = std::fs::read_to_string(&path).map_err(err)?;
    serde_json::from_str(&text).map_err(|e| format!("This is not a valid project file: {e}"))
}

#[tauri::command]
pub fn proxy_cache_stats(app: AppHandle) -> CmdResult<CacheStats> {
    cache_stats(&app).map_err(err)
}

#[tauri::command]
pub fn clear_proxy_cache(app: AppHandle) -> CmdResult<()> {
    clear_cache(&app).map_err(err)
}

/// Report which referenced source files no longer exist, so the UI can offer a
/// relink flow instead of failing at export time.
#[tauri::command]
pub fn missing_media(project: Project) -> Vec<String> {
    project
        .media
        .iter()
        .filter(|m| !std::path::Path::new(&m.path).exists())
        .map(|m| m.id.clone())
        .collect()
}

#[tauri::command]
pub fn proxy_concurrency() -> usize {
    proxy::PROXY_CONCURRENCY
}

#[tauri::command]
pub async fn check_for_update(app: AppHandle) -> CmdResult<UpdateCheckResult> {
    Ok(updater::check_for_update(&app).await)
}

#[tauri::command]
pub async fn download_and_install_update(
    app: AppHandle,
    download_url: String,
    version: String,
) -> CmdResult<()> {
    updater::download_and_install_update(&app, download_url, version)
        .await
        .map_err(err)
}

#[tauri::command]
pub fn restart_app(app: AppHandle) {
    app.restart();
}

/// Extract a single crisp cover/thumbnail frame at timeline position `time`
/// into `output_path` (PNG or JPEG) via the bundled ffmpeg sidecar.
#[tauri::command]
pub async fn capture_frame(
    app: AppHandle,
    project: Project,
    time: f64,
    output_path: String,
) -> CmdResult<String> {
    let args = capture_frame_args(&project, time, &output_path).map_err(err)?;
    let out = crate::ffmpeg::capture(&app, crate::ffmpeg::FFMPEG, args)
        .await
        .map_err(err)?;
    if !out.success {
        return Err(format!(
            "Could not save cover frame: {}",
            crate::ffmpeg::tail(&out.stderr, 6)
        ));
    }
    Ok(output_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_hveproj_path_from_cli_args() {
        let found = extract_project_arg(["--flag", "C:\\Videos\\trip.hveproj", "other.mp4"]);
        assert_eq!(found.as_deref(), Some("C:\\Videos\\trip.hveproj"));
    }

    #[test]
    fn matches_hveproj_case_insensitively() {
        let found = extract_project_arg(["D:\\Holiday\\VACATION.HVEPROJ"]);
        assert_eq!(found.as_deref(), Some("D:\\Holiday\\VACATION.HVEPROJ"));
    }

    #[test]
    fn ignores_flags_and_non_project_files() {
        assert_eq!(extract_project_arg(["--devtools", "clip.mp4", "-v"]), None);
        assert_eq!(extract_project_arg(Vec::<String>::new()), None);
    }
}
