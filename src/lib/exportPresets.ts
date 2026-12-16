import { formatBytes } from "@/lib/format";
import type { ExportPreset, ExportSettings } from "@/types/project";

export type ExportTargetId = "youtube-4k" | "youtube-1080p" | "facebook-share";

export interface ExportTargetPreset {
  id: ExportTargetId;
  label: string;
  badge: string;
  description: string;
  width: number;
  height: number;
  bitrateMbps: number;
  codec: "h264" | "hevc";
  preset: ExportPreset;
}

export const EXPORT_TARGETS: readonly ExportTargetPreset[] = [
  {
    id: "youtube-4k",
    label: "YouTube 4K (Archive)",
    badge: "4K · 45 Mb/s",
    description: "Crisp archival master for 4K TVs & YouTube",
    width: 3840,
    height: 2160,
    bitrateMbps: 45,
    codec: "h264",
    preset: "balanced",
  },
  {
    id: "youtube-1080p",
    label: "YouTube 1080p",
    badge: "1080p · 14 Mb/s",
    description: "Sharp HD upload with balanced file size",
    width: 1920,
    height: 1080,
    bitrateMbps: 14,
    codec: "h264",
    preset: "balanced",
  },
  {
    id: "facebook-share",
    label: "Facebook / Family Share",
    badge: "1080p · 8 Mb/s",
    description: "Fast export & easy sharing on social or chat",
    width: 1920,
    height: 1080,
    bitrateMbps: 8,
    codec: "h264",
    preset: "fast",
  },
] as const;

export function matchExportTarget(
  settings: Pick<ExportSettings, "width" | "height" | "bitrateMbps" | "codec" | "preset">
): ExportTargetId | null {
  const found = EXPORT_TARGETS.find(
    (t) =>
      t.width === settings.width &&
      t.height === settings.height &&
      t.bitrateMbps === settings.bitrateMbps &&
      t.codec === settings.codec &&
      t.preset === settings.preset
  );
  return found?.id ?? null;
}

/**
 * Estimates the MP4 output size in bytes from timeline duration, target video
 * bitrate (Mbps), and audio bitrate (kbps).
 */
export function estimateExportSizeBytes(
  totalDurationSec: number,
  bitrateMbps: number,
  audioBitrateKbps: number
): number {
  if (!Number.isFinite(totalDurationSec) || totalDurationSec <= 0) return 0;
  const videoBps = Math.max(0, Number.isFinite(bitrateMbps) ? bitrateMbps : 0) * 1_000_000;
  const audioBps = Math.max(0, Number.isFinite(audioBitrateKbps) ? audioBitrateKbps : 0) * 1_000;
  return ((videoBps + audioBps) / 8) * totalDurationSec;
}

export function formatEstimatedSize(
  totalDurationSec: number,
  bitrateMbps: number,
  audioBitrateKbps: number
): string {
  const bytes = estimateExportSizeBytes(totalDurationSec, bitrateMbps, audioBitrateKbps);
  if (bytes <= 0) return "—";
  return `~${formatBytes(Math.round(bytes))}`;
}

// --- remembered export settings (localStorage) -----------------------------

export const EXPORT_PREFS_STORAGE_KEY = "hve:export-settings:v1";

export interface SavedExportPrefs {
  preset: ExportPreset;
  width: number;
  height: number;
  fps: number;
  codec: "h264" | "hevc";
  bitrateMbps: number;
  useNvdec: boolean;
  lastOutputDir?: string;
}

const VALID_PRESETS = new Set<ExportPreset>(["fast", "balanced", "quality"]);
const VALID_CODECS = new Set<"h264" | "hevc">(["h264", "hevc"]);

function defaultStorage(): Storage | null {
  try {
    return typeof globalThis !== "undefined" && "localStorage" in globalThis
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
}

export function loadSavedExportPrefs(
  storage: Pick<Storage, "getItem"> | null = defaultStorage()
): Partial<SavedExportPrefs> | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(EXPORT_PREFS_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;

    const record = parsed as Record<string, unknown>;
    const out: Partial<SavedExportPrefs> = {};

    if (typeof record.preset === "string" && VALID_PRESETS.has(record.preset as ExportPreset)) {
      out.preset = record.preset as ExportPreset;
    }
    if (typeof record.width === "number" && Number.isFinite(record.width) && record.width > 0) {
      out.width = record.width;
    }
    if (typeof record.height === "number" && Number.isFinite(record.height) && record.height > 0) {
      out.height = record.height;
    }
    if (typeof record.fps === "number" && Number.isFinite(record.fps) && record.fps > 0) {
      out.fps = record.fps;
    }
    if (typeof record.codec === "string" && VALID_CODECS.has(record.codec as "h264" | "hevc")) {
      out.codec = record.codec as "h264" | "hevc";
    }
    if (
      typeof record.bitrateMbps === "number" &&
      Number.isFinite(record.bitrateMbps) &&
      record.bitrateMbps >= 1
    ) {
      out.bitrateMbps = record.bitrateMbps;
    }
    if (typeof record.useNvdec === "boolean") {
      out.useNvdec = record.useNvdec;
    }
    if (typeof record.lastOutputDir === "string" && record.lastOutputDir.trim().length > 0) {
      out.lastOutputDir = record.lastOutputDir;
    }

    return Object.keys(out).length > 0 ? out : null;
  } catch {
    return null;
  }
}

export function saveExportPrefs(
  prefs: SavedExportPrefs,
  storage: Pick<Storage, "setItem"> | null = defaultStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(EXPORT_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore quota or privacy-mode storage errors.
  }
}

/** Extracts the parent directory from a Windows or POSIX file path. */
export function extractDirectory(filePath: string): string {
  const trimmed = filePath.trim();
  if (!trimmed) return "";
  const lastSlash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (lastSlash < 0) return "";
  if (lastSlash === 0) return trimmed[0];
  // Preserve Windows drive root like "C:\"
  if (lastSlash === 2 && trimmed[1] === ":") return trimmed.slice(0, 3);
  return trimmed.slice(0, lastSlash);
}

/** Joins a remembered output directory and suggested filename using the right separator. */
export function buildDefaultOutputPath(
  lastOutputDir: string | undefined,
  fileName: string
): string {
  const dir = lastOutputDir?.trim();
  if (!dir) return fileName;
  const sep = dir.includes("\\") ? "\\" : "/";
  const cleanDir = dir.endsWith("/") || dir.endsWith("\\") ? dir.slice(0, -1) : dir;
  return `${cleanDir}${sep}${fileName}`;
}
