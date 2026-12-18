use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Command;

use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Default Tauri v2 `latest.json` endpoint used if `tauri.conf.json` does not
/// specify `plugins.updater.endpoints`.
pub const DEFAULT_UPDATER_ENDPOINT: &str =
    "https://github.com/madathil22/home-video-editor/releases/latest/download/latest.json";

/// Fallback GitHub Releases API endpoint used when `latest.json` has not been
/// uploaded to a release (e.g. unsigned builds).
pub const DEFAULT_GITHUB_RELEASES_API: &str =
    "https://api.github.com/repos/madathil22/home-video-editor/releases/latest";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub version: String,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
    pub download_url: String,
    pub signature: Option<String>,
    pub platform_key: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    /// `"available"`, `"up_to_date"`, `"unconfigured"`, or `"offline"`.
    pub status: String,
    pub current_version: String,
    pub update: Option<UpdateInfo>,
    pub message: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressEvent {
    pub downloaded: u64,
    pub total: Option<u64>,
    pub fraction: Option<f64>,
    /// `"downloading"`, `"installing"`, or `"restarting"`.
    pub stage: String,
}

#[derive(Deserialize, Debug)]
struct ManifestPlatform {
    url: String,
    #[serde(default)]
    signature: Option<String>,
}

#[derive(Deserialize, Debug)]
struct UpdaterManifest {
    version: String,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    pub_date: Option<String>,
    #[serde(default)]
    platforms: HashMap<String, ManifestPlatform>,
}

#[derive(Deserialize, Debug)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
}

#[derive(Deserialize, Debug)]
struct GitHubRelease {
    tag_name: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

/// Platform key matching Tauri v2's `latest.json` manifest format.
pub fn current_platform_key() -> &'static str {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        "windows-x86_64"
    }
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    {
        "windows-aarch64"
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "darwin-aarch64"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "darwin-x86_64"
    }
    #[cfg(not(any(
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "windows", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "x86_64")
    )))]
    {
        "linux-x86_64"
    }
}

/// Parse `major.minor.patch` (and optional prerelease flag) from a version string.
pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64, bool)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let without_build = trimmed.split('+').next()?;
    let (core, has_prerelease) = match without_build.split_once('-') {
        Some((c, _)) => (c, true),
        None => (without_build, false),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch, has_prerelease))
}

/// Returns `true` when `candidate` is strictly newer than `current`.
pub fn is_newer_version(current: &str, candidate: &str) -> bool {
    let Some((c_maj, c_min, c_pat, c_pre)) = parse_semver(current) else {
        return false;
    };
    let Some((r_maj, r_min, r_pat, r_pre)) = parse_semver(candidate) else {
        return false;
    };
    match (r_maj, r_min, r_pat).cmp(&(c_maj, c_min, c_pat)) {
        std::cmp::Ordering::Greater => true,
        std::cmp::Ordering::Less => false,
        // A stable release (`0.3.0`) is newer than a prerelease (`0.3.0-rc.1`).
        std::cmp::Ordering::Equal => c_pre && !r_pre,
    }
}

/// Look up the best matching platform entry in a Tauri v2 `latest.json` manifest.
fn pick_platform<'a>(
    platforms: &'a HashMap<String, ManifestPlatform>,
    platform_key: &str,
) -> Option<(String, &'a ManifestPlatform)> {
    if let Some(entry) = platforms.get(platform_key) {
        return Some((platform_key.to_string(), entry));
    }
    // Tauri v2 NSIS-specific key fallback on Windows and universal fallback on macOS.
    let fallbacks: &[&str] = match platform_key {
        "windows-x86_64" => &["windows-x86_64-nsis"],
        "windows-aarch64" => &["windows-aarch64-nsis"],
        "darwin-aarch64" | "darwin-x86_64" => &["darwin-universal"],
        _ => &[],
    };
    for key in fallbacks {
        if let Some(entry) = platforms.get(*key) {
            return Some(((*key).to_string(), entry));
        }
    }
    None
}

/// Evaluate a downloaded Tauri v2 `latest.json` manifest against the current app version.
pub fn evaluate_manifest(
    manifest_json: &str,
    current_version: &str,
    platform_key: &str,
) -> Result<UpdateCheckResult> {
    let manifest: UpdaterManifest = serde_json::from_str(manifest_json)
        .map_err(|e| anyhow!("invalid update manifest: {e}"))?;

    if !is_newer_version(current_version, &manifest.version) {
        return Ok(UpdateCheckResult {
            status: "up_to_date".into(),
            current_version: current_version.to_string(),
            update: None,
            message: Some(format!("You are on the latest version (v{current_version}).")),
        });
    }

    let Some((matched_key, entry)) = pick_platform(&manifest.platforms, platform_key) else {
        return Ok(UpdateCheckResult {
            status: "up_to_date".into(),
            current_version: current_version.to_string(),
            update: None,
            message: Some(format!(
                "v{} is out, but no package for {platform_key} is published yet.",
                manifest.version.trim_start_matches('v')
            )),
        });
    };

    if !entry.url.starts_with("https://") {
        return Err(anyhow!(
            "refusing insecure update URL (expected https://)"
        ));
    }

    Ok(UpdateCheckResult {
        status: "available".into(),
        current_version: current_version.to_string(),
        update: Some(UpdateInfo {
            current_version: current_version.to_string(),
            version: manifest.version.trim_start_matches('v').to_string(),
            notes: manifest.notes.filter(|n| !n.trim().is_empty()),
            pub_date: manifest.pub_date,
            download_url: entry.url.clone(),
            signature: entry.signature.clone(),
            platform_key: matched_key,
        }),
        message: None,
    })
}

/// Derive the GitHub Releases API URL from a `github.com/<owner>/<repo>/...`
/// updater endpoint, falling back to [`DEFAULT_GITHUB_RELEASES_API`].
pub fn github_api_fallback_url(endpoint: &str) -> String {
    if let Some(rest) = endpoint.strip_prefix("https://github.com/") {
        let mut parts = rest.split('/').filter(|p| !p.is_empty());
        if let (Some(owner), Some(repo)) = (parts.next(), parts.next()) {
            return format!("https://api.github.com/repos/{owner}/{repo}/releases/latest");
        }
    }
    DEFAULT_GITHUB_RELEASES_API.to_string()
}

fn pick_github_asset<'a>(assets: &'a [GitHubAsset], platform_key: &str) -> Option<&'a GitHubAsset> {
    let candidates: Vec<&GitHubAsset> = assets
        .iter()
        .filter(|a| !a.name.to_ascii_lowercase().ends_with(".sig"))
        .collect();

    match platform_key {
        "windows-x86_64" => candidates
            .iter()
            .copied()
            .find(|a| {
                let n = a.name.to_ascii_lowercase();
                n.ends_with(".exe") && n.contains("x64") && n.contains("setup")
            })
            .or_else(|| {
                candidates
                    .iter()
                    .copied()
                    .find(|a| a.name.to_ascii_lowercase().ends_with("-setup.exe"))
            })
            .or_else(|| {
                candidates
                    .iter()
                    .copied()
                    .find(|a| a.name.to_ascii_lowercase().ends_with(".exe"))
            }),
        "windows-aarch64" => candidates
            .iter()
            .copied()
            .find(|a| {
                let n = a.name.to_ascii_lowercase();
                n.ends_with(".exe") && (n.contains("arm64") || n.contains("aarch64"))
            })
            .or_else(|| {
                candidates
                    .iter()
                    .copied()
                    .find(|a| a.name.to_ascii_lowercase().ends_with("-setup.exe"))
            })
            .or_else(|| {
                candidates
                    .iter()
                    .copied()
                    .find(|a| a.name.to_ascii_lowercase().ends_with(".exe"))
            }),
        "darwin-aarch64" => candidates
            .iter()
            .copied()
            .find(|a| {
                let n = a.name.to_ascii_lowercase();
                n.ends_with(".dmg") && (n.contains("aarch64") || n.contains("arm64"))
            })
            .or_else(|| {
                candidates
                    .iter()
                    .copied()
                    .find(|a| a.name.to_ascii_lowercase().ends_with(".dmg"))
            }),
        "darwin-x86_64" => candidates
            .iter()
            .copied()
            .find(|a| {
                let n = a.name.to_ascii_lowercase();
                n.ends_with(".dmg") && (n.contains("x64") || n.contains("x86_64"))
            })
            .or_else(|| {
                candidates
                    .iter()
                    .copied()
                    .find(|a| a.name.to_ascii_lowercase().ends_with(".dmg"))
            }),
        _ => None,
    }
}

/// Evaluate a GitHub Releases API JSON response (`/releases/latest`) as a fallback
/// when a Tauri `latest.json` manifest is unavailable (e.g. unsigned releases).
pub fn evaluate_github_release(
    release_json: &str,
    current_version: &str,
    platform_key: &str,
) -> Result<UpdateCheckResult> {
    let release: GitHubRelease = serde_json::from_str(release_json)
        .map_err(|e| anyhow!("invalid GitHub release payload: {e}"))?;

    if !is_newer_version(current_version, &release.tag_name) {
        return Ok(UpdateCheckResult {
            status: "up_to_date".into(),
            current_version: current_version.to_string(),
            update: None,
            message: Some(format!("You are on the latest version (v{current_version}).")),
        });
    }

    let version = release.tag_name.trim_start_matches(['v', 'V']).to_string();
    let Some(asset) = pick_github_asset(&release.assets, platform_key) else {
        return Ok(UpdateCheckResult {
            status: "up_to_date".into(),
            current_version: current_version.to_string(),
            update: None,
            message: Some(format!(
                "v{version} is out, but no installer for {platform_key} is published yet."
            )),
        });
    };

    if !asset.browser_download_url.starts_with("https://") {
        return Err(anyhow!(
            "refusing insecure update URL (expected https://)"
        ));
    }

    Ok(UpdateCheckResult {
        status: "available".into(),
        current_version: current_version.to_string(),
        update: Some(UpdateInfo {
            current_version: current_version.to_string(),
            version,
            notes: release.body.filter(|n| !n.trim().is_empty()),
            pub_date: release.published_at,
            download_url: asset.browser_download_url.clone(),
            signature: None,
            platform_key: platform_key.to_string(),
        }),
        message: None,
    })
}

fn read_endpoint(app: &AppHandle) -> String {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("endpoints"))
        .and_then(|e| e.as_array())
        .and_then(|arr| arr.first())
        .and_then(|v| v.as_str())
        .filter(|s| s.starts_with("https://"))
        .map(String::from)
        .unwrap_or_else(|| DEFAULT_UPDATER_ENDPOINT.to_string())
}

fn curl_command() -> Command {
    let mut cmd = Command::new("curl");
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

fn fetch_url(url: &str, accept_github_json: bool) -> Result<String, String> {
    let mut args = vec![
        "-fsSL".to_string(),
        "--max-time".to_string(),
        "8".to_string(),
        "-H".to_string(),
        "User-Agent: Home-Video-Editor-Updater".to_string(),
    ];
    if accept_github_json {
        args.push("-H".to_string());
        args.push("Accept: application/vnd.github+json".to_string());
    }
    args.push(url.to_string());

    let out = curl_command().args(&args).output();
    match out {
        Ok(o) if o.status.success() => Ok(String::from_utf8_lossy(&o.stdout).to_string()),
        Ok(o) => Err(String::from_utf8_lossy(&o.stderr).trim().to_string()),
        Err(e) => Err(e.to_string()),
    }
}

/// Check the configured Tauri v2 `latest.json` endpoint for a newer release,
/// automatically falling back to the GitHub Releases API when `latest.json`
/// is missing (such as on unsigned releases).
pub async fn check_for_update(app: &AppHandle) -> UpdateCheckResult {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let endpoint = read_endpoint(app);
    let fallback_url = github_api_fallback_url(&endpoint);
    let platform = current_platform_key().to_string();

    let fetched = tauri::async_runtime::spawn_blocking(move || {
        if let Ok(body) = fetch_url(&endpoint, false) {
            if let Ok(res) = evaluate_manifest(&body, &current_version, &platform) {
                return Ok(res);
            }
        }
        match fetch_url(&fallback_url, true) {
            Ok(body) => evaluate_github_release(&body, &current_version, &platform)
                .map_err(|e| e.to_string()),
            Err(e) => Err(e),
        }
    })
    .await;

    match fetched {
        Ok(Ok(res)) => res,
        _ => UpdateCheckResult {
            status: "offline".into(),
            current_version: env!("CARGO_PKG_VERSION").to_string(),
            update: None,
            message: Some(
                "Could not check for updates right now. Please check your internet connection or visit the GitHub Releases page."
                    .into(),
            ),
        },
    }
}

fn temp_installer_path(download_url: &str, version: &str) -> PathBuf {
    let safe_ver: String = version
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        .collect();
    let lower = download_url.to_ascii_lowercase();
    let ext = if lower.ends_with(".exe") {
        "exe"
    } else if lower.ends_with(".dmg") {
        "dmg"
    } else if lower.ends_with(".app.tar.gz") {
        "app.tar.gz"
    } else if lower.ends_with(".zip") {
        "zip"
    } else if cfg!(target_os = "windows") {
        "exe"
    } else {
        "dmg"
    };
    std::env::temp_dir().join(format!("home-video-editor-update-{safe_ver}.{ext}"))
}

fn probe_content_length(url: &str) -> Option<u64> {
    let out = curl_command()
        .args([
            "-fsSLI",
            "--max-time",
            "8",
            "-H",
            "User-Agent: Home-Video-Editor-Updater",
            url,
        ])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let headers = String::from_utf8_lossy(&out.stdout);
    headers
        .lines()
        .rev()
        .find_map(|line| {
            let (k, v) = line.split_once(':')?;
            if k.trim().eq_ignore_ascii_case("content-length") {
                v.trim().parse::<u64>().ok()
            } else {
                None
            }
        })
        .filter(|&n| n > 0)
}

/// Download the update artifact with progress events, then hand off to the
/// platform installer (silent NSIS upgrade on Windows, or `.dmg` open on macOS).
pub async fn download_and_install_update(
    app: &AppHandle,
    download_url: String,
    version: String,
) -> Result<()> {
    if !download_url.starts_with("https://") {
        return Err(anyhow!("Update URL must use HTTPS."));
    }

    let target_path = temp_installer_path(&download_url, &version);
    let _ = std::fs::remove_file(&target_path);

    let url_for_head = download_url.clone();
    let total = tauri::async_runtime::spawn_blocking(move || probe_content_length(&url_for_head))
        .await
        .ok()
        .flatten();

    let _ = app.emit(
        "updater:progress",
        UpdateProgressEvent {
            downloaded: 0,
            total,
            fraction: Some(0.0),
            stage: "downloading".into(),
        },
    );

    let path_for_dl = target_path.clone();
    let url_for_dl = download_url.clone();
    let mut dl_handle = tauri::async_runtime::spawn_blocking(move || {
        let out = curl_command()
            .args([
                "-fsSL",
                "--retry",
                "2",
                "-H",
                "User-Agent: Home-Video-Editor-Updater",
                "-o",
                &path_for_dl.to_string_lossy(),
                &url_for_dl,
            ])
            .output()
            .map_err(|e| anyhow!("failed to start download: {e}"))?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(anyhow!("update download failed: {err}"));
        }
        Ok(())
    });

    // Poll downloaded byte count smoothly while curl writes to disk.
    let poll_result: Result<()> = loop {
        tokio::select! {
            res = &mut dl_handle => {
                match res {
                    Ok(inner) => break inner,
                    Err(e) => break Err(anyhow!("download task panicked: {e}")),
                }
            }
            _ = tokio::time::sleep(std::time::Duration::from_millis(200)) => {
                let downloaded = std::fs::metadata(&target_path).map(|m| m.len()).unwrap_or(0);
                let fraction = total.map(|t| (downloaded as f64 / t as f64).clamp(0.0, 0.99));
                let _ = app.emit(
                    "updater:progress",
                    UpdateProgressEvent {
                        downloaded,
                        total,
                        fraction,
                        stage: "downloading".into(),
                    },
                );
            }
        }
    };

    if let Err(e) = poll_result {
        let _ = std::fs::remove_file(&target_path);
        return Err(e);
    }

    let final_size = std::fs::metadata(&target_path).map(|m| m.len()).unwrap_or(0);
    let _ = app.emit(
        "updater:progress",
        UpdateProgressEvent {
            downloaded: final_size,
            total: total.or(Some(final_size)),
            fraction: Some(1.0),
            stage: "installing".into(),
        },
    );

    launch_installer(app, &target_path)?;
    Ok(())
}

fn launch_installer(app: &AppHandle, path: &PathBuf) -> Result<()> {
    #[cfg(target_os = "windows")]
    {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext == "exe" {
            // NSIS passive/silent upgrade: replaces the installed app and exits cleanly.
            Command::new(path)
                .arg("/S")
                .spawn()
                .map_err(|e| anyhow!("could not launch installer: {e}"))?;
            let _ = app.emit(
                "updater:progress",
                UpdateProgressEvent {
                    downloaded: 0,
                    total: None,
                    fraction: Some(1.0),
                    stage: "restarting".into(),
                },
            );
            app.exit(0);
            return Ok(());
        }
        Command::new("cmd")
            .args(["/C", "start", "", &path.to_string_lossy()])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| anyhow!("could not open update file: {e}"))?;
        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| anyhow!("could not open macOS installer: {e}"))?;
        let _ = app;
        Ok(())
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (app, path);
        Err(anyhow!("automatic install is not supported on this OS"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_MANIFEST: &str = r#"{
        "version": "0.4.0",
        "notes": "Faster 4K exports and new transitions.",
        "pub_date": "2026-12-20T10:00:00Z",
        "platforms": {
            "windows-x86_64": {
                "signature": "dW50cnVzdGVkIGNvbW1lbnQ=",
                "url": "https://github.com/madathil22/home-video-editor/releases/download/v0.4.0/Home.Video.Editor_0.4.0_x64-setup.exe"
            },
            "darwin-aarch64": {
                "signature": "dW50cnVzdGVkIGNvbW1lbnQ=",
                "url": "https://github.com/madathil22/home-video-editor/releases/download/v0.4.0/Home.Video.Editor_0.4.0_aarch64.dmg"
            }
        }
    }"#;

    #[test]
    fn semver_comparison_handles_v_prefix_and_prereleases() {
        assert!(is_newer_version("0.3.0", "0.3.1"));
        assert!(is_newer_version("0.3.0", "v0.4.0"));
        assert!(is_newer_version("0.3.0", "1.0.0"));
        assert!(is_newer_version("0.3.0-beta.1", "0.3.0"));

        assert!(!is_newer_version("0.3.0", "0.3.0"));
        assert!(!is_newer_version("0.3.0", "v0.2.9"));
        assert!(!is_newer_version("0.3.0", "0.3.0-rc.1"));
        assert!(!is_newer_version("0.3.0", "not-a-version"));
    }

    #[test]
    fn evaluate_manifest_finds_newer_platform_release() {
        let res = evaluate_manifest(SAMPLE_MANIFEST, "0.3.0", "windows-x86_64").unwrap();
        assert_eq!(res.status, "available");
        let u = res.update.expect("expected update info");
        assert_eq!(u.version, "0.4.0");
        assert_eq!(u.platform_key, "windows-x86_64");
        assert!(u.download_url.ends_with("_x64-setup.exe"));
        assert_eq!(
            u.notes.as_deref(),
            Some("Faster 4K exports and new transitions.")
        );

        let mac = evaluate_manifest(SAMPLE_MANIFEST, "0.3.0", "darwin-aarch64").unwrap();
        assert_eq!(mac.status, "available");
        assert!(mac.update.unwrap().download_url.ends_with("_aarch64.dmg"));
    }

    #[test]
    fn evaluate_manifest_reports_up_to_date_on_same_or_newer_local() {
        let same = evaluate_manifest(SAMPLE_MANIFEST, "0.4.0", "windows-x86_64").unwrap();
        assert_eq!(same.status, "up_to_date");
        assert!(same.update.is_none());

        let newer = evaluate_manifest(SAMPLE_MANIFEST, "0.5.0", "windows-x86_64").unwrap();
        assert_eq!(newer.status, "up_to_date");
        assert!(newer.update.is_none());
    }

    #[test]
    fn evaluate_manifest_rejects_non_https_download_url() {
        let insecure = r#"{
            "version": "0.9.0",
            "platforms": {
                "windows-x86_64": { "url": "http://example.com/setup.exe" }
            }
        }"#;
        let err = evaluate_manifest(insecure, "0.3.0", "windows-x86_64").unwrap_err();
        assert!(err.to_string().contains("https://"));
    }

    #[test]
    fn evaluate_manifest_supports_nsis_and_universal_fallbacks() {
        let nsis_manifest = r#"{
            "version": "0.5.0",
            "platforms": {
                "windows-x86_64-nsis": { "url": "https://example.com/setup.exe" },
                "darwin-universal": { "url": "https://example.com/app.dmg" }
            }
        }"#;
        let win = evaluate_manifest(nsis_manifest, "0.3.0", "windows-x86_64").unwrap();
        assert_eq!(win.status, "available");
        assert_eq!(win.update.unwrap().platform_key, "windows-x86_64-nsis");

        let mac = evaluate_manifest(nsis_manifest, "0.3.0", "darwin-aarch64").unwrap();
        assert_eq!(mac.status, "available");
        assert_eq!(mac.update.unwrap().platform_key, "darwin-universal");
    }

    #[test]
    fn github_api_fallback_url_extracts_owner_and_repo() {
        assert_eq!(
            github_api_fallback_url(DEFAULT_UPDATER_ENDPOINT),
            "https://api.github.com/repos/madathil22/home-video-editor/releases/latest"
        );
        assert_eq!(
            github_api_fallback_url("https://github.com/acme/editor/releases/latest/download/latest.json"),
            "https://api.github.com/repos/acme/editor/releases/latest"
        );
        assert_eq!(
            github_api_fallback_url("https://example.com/latest.json"),
            DEFAULT_GITHUB_RELEASES_API
        );
    }

    #[test]
    fn evaluate_github_release_finds_windows_nsis_installer() {
        let json = r#"{
            "tag_name": "v0.3.1",
            "body": "Windows fixes and faster exports.",
            "published_at": "2026-12-18T12:00:00Z",
            "assets": [
                {
                    "name": "Home.Video.Editor_0.3.1_x64-setup.exe.sig",
                    "browser_download_url": "https://github.com/madathil22/home-video-editor/releases/download/v0.3.1/Home.Video.Editor_0.3.1_x64-setup.exe.sig"
                },
                {
                    "name": "Home.Video.Editor_0.3.1_x64-setup.exe",
                    "browser_download_url": "https://github.com/madathil22/home-video-editor/releases/download/v0.3.1/Home.Video.Editor_0.3.1_x64-setup.exe"
                }
            ]
        }"#;
        let res = evaluate_github_release(json, "0.3.0", "windows-x86_64").unwrap();
        assert_eq!(res.status, "available");
        let u = res.update.expect("expected update");
        assert_eq!(u.version, "0.3.1");
        assert!(u.download_url.ends_with("_x64-setup.exe"));
        assert!(u.signature.is_none());
        assert_eq!(u.notes.as_deref(), Some("Windows fixes and faster exports."));
    }

    #[test]
    fn evaluate_github_release_reports_up_to_date_when_on_latest_tag() {
        let json = r#"{
            "tag_name": "v0.3.0",
            "assets": [
                {
                    "name": "Home.Video.Editor_0.3.0_x64-setup.exe",
                    "browser_download_url": "https://github.com/madathil22/home-video-editor/releases/download/v0.3.0/Home.Video.Editor_0.3.0_x64-setup.exe"
                }
            ]
        }"#;
        let res = evaluate_github_release(json, "0.3.0", "windows-x86_64").unwrap();
        assert_eq!(res.status, "up_to_date");
        assert!(res.update.is_none());
    }

    #[test]
    fn evaluate_github_release_rejects_non_https_asset_url() {
        let json = r#"{
            "tag_name": "v0.3.1",
            "assets": [
                {
                    "name": "Home.Video.Editor_0.3.1_x64-setup.exe",
                    "browser_download_url": "http://example.com/setup.exe"
                }
            ]
        }"#;
        let err = evaluate_github_release(json, "0.3.0", "windows-x86_64").unwrap_err();
        assert!(err.to_string().contains("https://"));
    }
}
