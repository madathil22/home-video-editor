//! Pre-export disk space estimation and drive free-space checks.
//!
//! Segmented exports write intermediate Matroska chunks carrying encoded video
//! plus uncompressed 48 kHz stereo PCM audio into `std::env::temp_dir()` before
//! the final concat pass writes the destination MP4. Checking both drives up
//! front prevents long 4K renders from failing halfway through on a full disk.

use std::path::{Path, PathBuf};

use serde::Serialize;

/// Stereo 16-bit PCM at 48 kHz: 48,000 samples/s * 2 ch * 2 bytes = 192,000 B/s.
pub const PCM_STEREO_48K_BYTES_PER_SEC: f64 = 48_000.0 * 2.0 * 2.0;

/// Conservative margin for VBR bitrate spikes and Matroska container overhead.
const TEMP_OVERHEAD_FACTOR: f64 = 1.10;

/// Conservative margin for MP4 container overhead and `+faststart` atom relocation.
const OUTPUT_OVERHEAD_FACTOR: f64 = 1.15;

/// Minimum extra headroom above the estimated requirement before showing a low-space warning.
pub const MIN_WARNING_HEADROOM_BYTES: u64 = 512 * 1024 * 1024; // 512 MiB

/// Critically low absolute threshold when exporting non-empty media.
pub const CRITICAL_MIN_FREE_BYTES: u64 = 256 * 1024 * 1024; // 256 MiB

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DiskSpaceSeverity {
    Ok,
    Warning,
    Critical,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ExportSpaceEstimate {
    pub temp_bytes: u64,
    pub output_bytes: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DriveSpaceInfo {
    pub label: String,
    pub path: String,
    pub available_bytes: u64,
    pub required_bytes: u64,
    pub severity: DiskSpaceSeverity,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiskSpaceReport {
    pub estimated_temp_bytes: u64,
    pub estimated_output_bytes: u64,
    pub same_drive: bool,
    pub temp_drive: DriveSpaceInfo,
    pub output_drive: Option<DriveSpaceInfo>,
    pub overall_severity: DiskSpaceSeverity,
    pub message: Option<String>,
}

/// Estimate temporary intermediate bytes (chunk MKVs with PCM audio) and final
/// MP4 output bytes for a timeline of `duration_secs`.
pub fn estimate_export_bytes(
    duration_secs: f64,
    bitrate_mbps: u32,
    audio_bitrate_kbps: u32,
) -> ExportSpaceEstimate {
    if !duration_secs.is_finite() || duration_secs <= 0.0 {
        return ExportSpaceEstimate {
            temp_bytes: 0,
            output_bytes: 0,
        };
    }

    let video_bytes_per_sec = (f64::from(bitrate_mbps) * 1_000_000.0) / 8.0;
    let aac_bytes_per_sec = (f64::from(audio_bitrate_kbps) * 1_000.0) / 8.0;

    let temp_raw =
        duration_secs * (video_bytes_per_sec + PCM_STEREO_48K_BYTES_PER_SEC) * TEMP_OVERHEAD_FACTOR;
    let output_raw =
        duration_secs * (video_bytes_per_sec + aac_bytes_per_sec) * OUTPUT_OVERHEAD_FACTOR;

    ExportSpaceEstimate {
        temp_bytes: temp_raw.ceil().max(0.0) as u64,
        output_bytes: output_raw.ceil().max(0.0) as u64,
    }
}

/// Walk upward from `path` until we find an existing directory suitable for OS
/// free-space queries (since the destination `.mp4` does not exist yet).
pub fn existing_ancestor_dir(path: &Path) -> PathBuf {
    let mut current = if path.is_dir() {
        path.to_path_buf()
    } else {
        path.parent().unwrap_or(path).to_path_buf()
    };

    while !current.as_os_str().is_empty() {
        if current.exists() && current.is_dir() {
            return current;
        }
        match current.parent() {
            Some(parent) if parent != current => current = parent.to_path_buf(),
            _ => break,
        }
    }

    if current.as_os_str().is_empty() {
        PathBuf::from(".")
    } else {
        current
    }
}

/// Extract a readable drive or mount label (e.g. `C:\`, `\\server\share`, `/`).
pub fn drive_label(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let stripped = raw
        .strip_prefix(r"\\?\UNC\")
        .map(|rest| format!(r"\\{rest}"))
        .or_else(|| raw.strip_prefix(r"\\?\").map(ToString::to_string))
        .unwrap_or_else(|| raw.into_owned());

    let bytes = stripped.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        let letter = (bytes[0] as char).to_ascii_uppercase();
        return format!("{letter}:\\");
    }

    if let Some(rest) = stripped.strip_prefix(r"\\") {
        let mut parts = rest.split('\\').filter(|s| !s.is_empty());
        if let (Some(server), Some(share)) = (parts.next(), parts.next()) {
            return format!(r"\\{server}\{share}");
        }
    }

    if stripped.starts_with('/') {
        return "/".to_string();
    }

    stripped
}

/// Best-effort check for whether two paths reside on the same drive/volume.
pub fn same_volume(a: &Path, b: &Path) -> bool {
    let la = drive_label(a);
    let lb = drive_label(b);
    if la.is_empty() || lb.is_empty() {
        return false;
    }
    la.eq_ignore_ascii_case(&lb)
}

fn classify_drive(available_bytes: u64, required_bytes: u64) -> DiskSpaceSeverity {
    if required_bytes == 0 {
        return DiskSpaceSeverity::Ok;
    }
    if available_bytes < required_bytes || available_bytes < CRITICAL_MIN_FREE_BYTES {
        return DiskSpaceSeverity::Critical;
    }
    let headroom = (required_bytes / 5).max(MIN_WARNING_HEADROOM_BYTES);
    if available_bytes < required_bytes.saturating_add(headroom) {
        return DiskSpaceSeverity::Warning;
    }
    DiskSpaceSeverity::Ok
}

fn worse_severity(a: DiskSpaceSeverity, b: DiskSpaceSeverity) -> DiskSpaceSeverity {
    match (a, b) {
        (DiskSpaceSeverity::Critical, _) | (_, DiskSpaceSeverity::Critical) => {
            DiskSpaceSeverity::Critical
        }
        (DiskSpaceSeverity::Warning, _) | (_, DiskSpaceSeverity::Warning) => {
            DiskSpaceSeverity::Warning
        }
        _ => DiskSpaceSeverity::Ok,
    }
}

pub fn format_bytes_human(bytes: u64) -> String {
    if bytes < 1024 {
        return format!("{bytes} B");
    }
    const UNITS: [&str; 4] = ["KB", "MB", "GB", "TB"];
    let mut value = bytes as f64 / 1024.0;
    let mut idx = 0usize;
    while value >= 1024.0 && idx < UNITS.len() - 1 {
        value /= 1024.0;
        idx += 1;
    }
    if value < 10.0 {
        format!("{value:.1} {}", UNITS[idx])
    } else {
        format!("{value:.0} {}", UNITS[idx])
    }
}

/// Pure evaluation helper combining drive availability readings with estimated
/// export space requirements.
pub fn evaluate_disk_space(
    estimate: ExportSpaceEstimate,
    temp_label: String,
    temp_path: String,
    temp_available_bytes: u64,
    output_info: Option<(String, String, u64)>,
    same_drive: bool,
) -> DiskSpaceReport {
    let total_required = estimate.temp_bytes.saturating_add(estimate.output_bytes);

    if let Some((out_label, out_path, out_available)) = output_info {
        if same_drive {
            let shared_available = temp_available_bytes.min(out_available);
            let severity = classify_drive(shared_available, total_required);
            let temp_drive = DriveSpaceInfo {
                label: temp_label.clone(),
                path: temp_path,
                available_bytes: shared_available,
                required_bytes: total_required,
                severity,
            };
            let output_drive = DriveSpaceInfo {
                label: out_label,
                path: out_path,
                available_bytes: shared_available,
                required_bytes: total_required,
                severity,
            };
            let message = match severity {
                DiskSpaceSeverity::Ok => None,
                DiskSpaceSeverity::Warning => Some(format!(
                    "Low disk space on {temp_label}: {} free, estimated {} needed ({} temp chunks + {} final MP4 on the same drive).",
                    format_bytes_human(shared_available),
                    format_bytes_human(total_required),
                    format_bytes_human(estimate.temp_bytes),
                    format_bytes_human(estimate.output_bytes),
                )),
                DiskSpaceSeverity::Critical => Some(format!(
                    "Not enough free space on {temp_label}: only {} free, but this export needs about {} ({} temp chunks + {} final MP4 on the same drive). Free up space or save to another drive.",
                    format_bytes_human(shared_available),
                    format_bytes_human(total_required),
                    format_bytes_human(estimate.temp_bytes),
                    format_bytes_human(estimate.output_bytes),
                )),
            };
            return DiskSpaceReport {
                estimated_temp_bytes: estimate.temp_bytes,
                estimated_output_bytes: estimate.output_bytes,
                same_drive: true,
                temp_drive,
                output_drive: Some(output_drive),
                overall_severity: severity,
                message,
            };
        }

        let temp_severity = classify_drive(temp_available_bytes, estimate.temp_bytes);
        let out_severity = classify_drive(out_available, estimate.output_bytes);
        let overall = worse_severity(temp_severity, out_severity);

        let mut parts = Vec::new();
        if temp_severity != DiskSpaceSeverity::Ok {
            let prefix = if temp_severity == DiskSpaceSeverity::Critical {
                "Not enough space on temp drive"
            } else {
                "Low space on temp drive"
            };
            parts.push(format!(
                "{prefix} {temp_label} ({} free, ~{} needed for temporary chunks)",
                format_bytes_human(temp_available_bytes),
                format_bytes_human(estimate.temp_bytes),
            ));
        }
        if out_severity != DiskSpaceSeverity::Ok {
            let prefix = if out_severity == DiskSpaceSeverity::Critical {
                "Not enough space on destination drive"
            } else {
                "Low space on destination drive"
            };
            parts.push(format!(
                "{prefix} {out_label} ({} free, ~{} needed for final MP4)",
                format_bytes_human(out_available),
                format_bytes_human(estimate.output_bytes),
            ));
        }

        let message = if parts.is_empty() {
            None
        } else {
            Some(format!("{}.", parts.join("; ")))
        };

        return DiskSpaceReport {
            estimated_temp_bytes: estimate.temp_bytes,
            estimated_output_bytes: estimate.output_bytes,
            same_drive: false,
            temp_drive: DriveSpaceInfo {
                label: temp_label,
                path: temp_path,
                available_bytes: temp_available_bytes,
                required_bytes: estimate.temp_bytes,
                severity: temp_severity,
            },
            output_drive: Some(DriveSpaceInfo {
                label: out_label,
                path: out_path,
                available_bytes: out_available,
                required_bytes: estimate.output_bytes,
                severity: out_severity,
            }),
            overall_severity: overall,
            message,
        };
    }

    // No output file selected yet: still report temp drive readiness.
    let temp_severity = classify_drive(temp_available_bytes, estimate.temp_bytes);
    let message = match temp_severity {
        DiskSpaceSeverity::Ok => None,
        DiskSpaceSeverity::Warning => Some(format!(
            "Low space on temp drive {temp_label}: {} free, ~{} needed for temporary export chunks.",
            format_bytes_human(temp_available_bytes),
            format_bytes_human(estimate.temp_bytes),
        )),
        DiskSpaceSeverity::Critical => Some(format!(
            "Not enough free space on temp drive {temp_label}: {} free, ~{} needed for temporary export chunks. Free up space before exporting.",
            format_bytes_human(temp_available_bytes),
            format_bytes_human(estimate.temp_bytes),
        )),
    };

    DiskSpaceReport {
        estimated_temp_bytes: estimate.temp_bytes,
        estimated_output_bytes: estimate.output_bytes,
        same_drive: false,
        temp_drive: DriveSpaceInfo {
            label: temp_label,
            path: temp_path,
            available_bytes: temp_available_bytes,
            required_bytes: estimate.temp_bytes,
            severity: temp_severity,
        },
        output_drive: None,
        overall_severity: temp_severity,
        message,
    }
}

/// Query free bytes available to the calling user on the filesystem holding `dir`.
#[cfg(windows)]
pub fn free_bytes_for_path(path: &Path) -> Result<u64, String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(
            lpDirectoryName: *const u16,
            lpFreeBytesAvailableToCaller: *mut u64,
            lpTotalNumberOfBytes: *mut u64,
            lpTotalNumberOfFreeBytes: *mut u64,
        ) -> i32;
    }

    let dir = existing_ancestor_dir(path);
    let wide: Vec<u16> = OsStr::new(&dir)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut free_available: u64 = 0;
    let mut total_bytes: u64 = 0;
    let mut total_free: u64 = 0;

    // SAFETY: `wide` is a NUL-terminated UTF-16 string and the three output
    // pointers reference valid, aligned local u64 variables.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free_available,
            &mut total_bytes,
            &mut total_free,
        )
    };
    if ok == 0 {
        Err(format!(
            "Could not query free disk space for '{}': {}",
            dir.display(),
            std::io::Error::last_os_error()
        ))
    } else {
        Ok(free_available)
    }
}

#[cfg(not(windows))]
pub fn free_bytes_for_path(path: &Path) -> Result<u64, String> {
    let dir = existing_ancestor_dir(path);
    let output = std::process::Command::new("df")
        .arg("-kP")
        .arg(&dir)
        .output()
        .map_err(|e| format!("Could not query free disk space: {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "Could not query free disk space for '{}'",
            dir.display()
        ));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let line = stdout
        .lines()
        .nth(1)
        .ok_or_else(|| "Unexpected output from df".to_string())?;
    let avail_kb: u64 = line
        .split_whitespace()
        .nth(3)
        .ok_or_else(|| "Missing available blocks column from df".to_string())?
        .parse()
        .map_err(|e| format!("Invalid free space value from df: {e}"))?;
    Ok(avail_kb.saturating_mul(1024))
}

/// Inspect both the system temp directory drive and (when provided) the output
/// file's parent drive against the estimated space required for export.
pub fn check_export_disk_space_for(
    output_path: &str,
    duration_secs: f64,
    bitrate_mbps: u32,
    audio_bitrate_kbps: u32,
) -> Result<DiskSpaceReport, String> {
    let estimate = estimate_export_bytes(duration_secs, bitrate_mbps, audio_bitrate_kbps);
    let temp_dir = existing_ancestor_dir(&std::env::temp_dir());
    let temp_available = free_bytes_for_path(&temp_dir)?;
    let temp_label = drive_label(&temp_dir);
    let temp_path_str = temp_dir.to_string_lossy().to_string();

    let trimmed = output_path.trim();
    if trimmed.is_empty() {
        return Ok(evaluate_disk_space(
            estimate,
            temp_label,
            temp_path_str,
            temp_available,
            None,
            false,
        ));
    }

    let out_dir = existing_ancestor_dir(Path::new(trimmed));
    let out_available = free_bytes_for_path(&out_dir)?;
    let out_label = drive_label(&out_dir);
    let out_path_str = out_dir.to_string_lossy().to_string();
    let shared = same_volume(&temp_dir, &out_dir);

    Ok(evaluate_disk_space(
        estimate,
        temp_label,
        temp_path_str,
        temp_available,
        Some((out_label, out_path_str, out_available)),
        shared,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIB: u64 = 1024 * 1024 * 1024;

    #[test]
    fn estimate_handles_zero_and_non_finite_duration() {
        assert_eq!(
            estimate_export_bytes(0.0, 45, 384),
            ExportSpaceEstimate {
                temp_bytes: 0,
                output_bytes: 0
            }
        );
        assert_eq!(
            estimate_export_bytes(-5.0, 45, 384),
            ExportSpaceEstimate {
                temp_bytes: 0,
                output_bytes: 0
            }
        );
        assert_eq!(
            estimate_export_bytes(f64::NAN, 45, 384),
            ExportSpaceEstimate {
                temp_bytes: 0,
                output_bytes: 0
            }
        );
    }

    #[test]
    fn estimate_includes_pcm_chunks_and_output_mp4() {
        // 10 minutes at 45 Mbps video + 384 kbps AAC
        let est = estimate_export_bytes(600.0, 45, 384);
        // Base video alone is 600 * 45_000_000 / 8 = 3,375,000,000 bytes (~3.14 GiB)
        // PCM audio for 600s is 600 * 192_000 = 115,200,000 bytes (~110 MiB)
        assert!(est.temp_bytes > 3_500_000_000);
        assert!(est.output_bytes > 3_500_000_000);
        // Zero video bitrate still accounts for uncompressed PCM audio in temp chunks
        let audio_only = estimate_export_bytes(60.0, 0, 384);
        assert!(audio_only.temp_bytes > audio_only.output_bytes);
    }

    #[test]
    fn drive_label_and_same_volume_handle_windows_and_unc_paths() {
        assert_eq!(drive_label(Path::new(r"c:\Users\Alex\Temp")), r"C:\");
        assert_eq!(drive_label(Path::new(r"\\?\D:\Exports\trip.mp4")), r"D:\");
        assert_eq!(
            drive_label(Path::new(r"\\nas\videos\holiday\out.mp4")),
            r"\\nas\videos"
        );
        assert!(same_volume(
            Path::new(r"C:\Temp"),
            Path::new(r"c:\Users\Alex\Videos\out.mp4")
        ));
        assert!(!same_volume(
            Path::new(r"C:\Temp"),
            Path::new(r"D:\Videos\out.mp4")
        ));
    }

    #[test]
    fn existing_ancestor_resolves_nonexistent_output_file() {
        let fake_output = std::env::temp_dir()
            .join("hve-nonexistent-subdir-xyz")
            .join("final.mp4");
        let resolved = existing_ancestor_dir(&fake_output);
        assert!(resolved.exists());
        assert!(resolved.is_dir());
    }

    #[test]
    fn same_drive_combines_temp_and_output_requirements() {
        let est = ExportSpaceEstimate {
            temp_bytes: 3 * GIB,
            output_bytes: 3 * GIB,
        };
        // 4 GiB free would fit either temp OR output alone, but NOT both on the same drive.
        let report = evaluate_disk_space(
            est,
            r"C:\".into(),
            r"C:\Temp".into(),
            4 * GIB,
            Some((r"C:\".into(), r"C:\Videos".into(), 4 * GIB)),
            true,
        );
        assert!(report.same_drive);
        assert_eq!(report.overall_severity, DiskSpaceSeverity::Critical);
        assert_eq!(report.temp_drive.required_bytes, 6 * GIB);
        assert!(report
            .message
            .as_deref()
            .unwrap_or_default()
            .contains("same drive"));
    }

    #[test]
    fn separate_drives_evaluate_temp_and_output_independently() {
        let est = ExportSpaceEstimate {
            temp_bytes: 2 * GIB,
            output_bytes: 2 * GIB,
        };
        // Temp drive has plenty of room, output drive is in the warning band (< 2.4 GiB)
        let report = evaluate_disk_space(
            est,
            r"C:\".into(),
            r"C:\Temp".into(),
            50 * GIB,
            Some((r"D:\".into(), r"D:\Exports".into(), 2 * GIB + 200 * 1024 * 1024)),
            false,
        );
        assert!(!report.same_drive);
        assert_eq!(report.temp_drive.severity, DiskSpaceSeverity::Ok);
        assert_eq!(
            report.output_drive.as_ref().unwrap().severity,
            DiskSpaceSeverity::Warning
        );
        assert_eq!(report.overall_severity, DiskSpaceSeverity::Warning);
        assert!(report
            .message
            .as_deref()
            .unwrap_or_default()
            .contains(r"D:\"));
    }

    #[test]
    fn plenty_of_space_reports_ok_with_no_message() {
        let est = ExportSpaceEstimate {
            temp_bytes: GIB,
            output_bytes: GIB,
        };
        let report = evaluate_disk_space(
            est,
            r"C:\".into(),
            r"C:\Temp".into(),
            100 * GIB,
            Some((r"D:\".into(), r"D:\Exports".into(), 100 * GIB)),
            false,
        );
        assert_eq!(report.overall_severity, DiskSpaceSeverity::Ok);
        assert!(report.message.is_none());
    }

    #[test]
    fn live_temp_dir_free_space_query_succeeds() {
        let free = free_bytes_for_path(&std::env::temp_dir()).expect("temp dir disk space query");
        assert!(free > 0);
    }
}
