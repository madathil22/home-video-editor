import { invoke } from "@tauri-apps/api/core";

export interface UpdateInfo {
  currentVersion: string;
  version: string;
  notes: string | null;
  pubDate: string | null;
  downloadUrl: string;
  signature: string | null;
  platformKey: string;
}

export interface UpdateCheckResult {
  status: "available" | "up_to_date" | "unconfigured" | "offline";
  currentVersion: string;
  update: UpdateInfo | null;
  message: string | null;
}

export interface UpdateProgressEvent {
  downloaded: number;
  total: number | null;
  fraction: number | null;
  stage: "downloading" | "installing" | "restarting";
}

export function formatDownloadSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb < 1) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${mb.toFixed(1)} MB`;
}

export function summarizeReleaseNotes(notes: string | null, maxLen = 110): string | null {
  if (!notes) return null;
  const firstLine = notes
    .split(/\r?\n/)
    .map((line) => line.replace(/^[#*\-\s]+/, "").trim())
    .find((line) => line.length > 0);
  if (!firstLine) return null;
  if (firstLine.length <= maxLen) return firstLine;
  return `${firstLine.slice(0, maxLen - 1).trimEnd()}…`;
}

export const checkForUpdate = () => invoke<UpdateCheckResult>("check_for_update");

export const downloadAndInstallUpdate = (downloadUrl: string, version: string) =>
  invoke<void>("download_and_install_update", { downloadUrl, version });

export const restartApp = () => invoke<void>("restart_app");
