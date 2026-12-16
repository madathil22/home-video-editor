import type { Project } from "@/types/project";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const RECOVERY_STORAGE_KEY = "hve.autosave.recovery.v1";
export const RECENT_PROJECTS_STORAGE_KEY = "hve.recentProjects.v1";
export const MAX_RECENT_PROJECTS = 8;

export interface RecoverySnapshot {
  version: 1;
  savedAt: string;
  projectPath: string | null;
  project: Project;
}

export interface RecentProject {
  path: string;
  name: string;
  lastOpenedAt: string;
  clipCount: number;
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Storage access can throw in restricted contexts.
  }
  return null;
}

/** Extract the file name from either Windows or POSIX paths. */
export function projectNameFromPath(path: string): string {
  const trimmed = path.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return "Untitled project";
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || "Untitled project";
}

/** Extract the parent directory display string for a project path. */
export function parentDirFromPath(path: string): string {
  const trimmed = path.trim().replace(/[\\/]+$/, "");
  const sepIdx = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  if (sepIdx <= 0) return "";
  return trimmed.slice(0, sepIdx);
}

/** Normalize paths for case-insensitive deduplication across slash styles. */
export function normalizePathKey(path: string): string {
  return path.trim().replace(/\\/g, "/").toLowerCase();
}

/** Whether a project carries meaningful user content worth recovering. */
export function hasRecoverableContent(project: Project, projectPath: string | null): boolean {
  return (
    project.media.length > 0 ||
    project.timeline.length > 0 ||
    project.music !== null ||
    projectPath !== null
  );
}

function isValidProject(value: unknown): value is Project {
  if (!value || typeof value !== "object") return false;
  const p = value as Partial<Project>;
  return (
    typeof p.version === "number" &&
    !!p.settings &&
    typeof p.settings === "object" &&
    typeof p.settings.width === "number" &&
    typeof p.settings.height === "number" &&
    typeof p.settings.fps === "number" &&
    Array.isArray(p.media) &&
    Array.isArray(p.timeline) &&
    !!p.defaultTransition &&
    typeof p.defaultTransition === "object" &&
    Array.isArray(p.transitionOverrides)
  );
}

export function saveRecoverySnapshot(
  project: Project,
  projectPath: string | null,
  storage: StorageLike | null = defaultStorage(),
  savedAt: string = new Date().toISOString()
): boolean {
  if (!storage) return false;
  if (!hasRecoverableContent(project, projectPath)) return false;
  const snapshot: RecoverySnapshot = {
    version: 1,
    savedAt,
    projectPath,
    project,
  };
  try {
    storage.setItem(RECOVERY_STORAGE_KEY, JSON.stringify(snapshot));
    return true;
  } catch {
    return false;
  }
}

export function loadRecoverySnapshot(
  storage: StorageLike | null = defaultStorage()
): RecoverySnapshot | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(RECOVERY_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const snap = parsed as Partial<RecoverySnapshot>;
    if (snap.version !== 1 || typeof snap.savedAt !== "string") return null;
    if (snap.projectPath !== null && typeof snap.projectPath !== "string") return null;
    if (!isValidProject(snap.project)) return null;
    if (!hasRecoverableContent(snap.project, snap.projectPath)) return null;
    return {
      version: 1,
      savedAt: snap.savedAt,
      projectPath: snap.projectPath,
      project: snap.project,
    };
  } catch {
    return null;
  }
}

export function clearRecoverySnapshot(
  storage: StorageLike | null = defaultStorage()
): void {
  if (!storage) return;
  try {
    storage.removeItem(RECOVERY_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors.
  }
}

export function loadRecentProjects(
  storage: StorageLike | null = defaultStorage()
): RecentProject[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(RECENT_PROJECTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const valid: RecentProject[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Partial<RecentProject>;
      if (typeof entry.path !== "string" || !entry.path.trim()) continue;
      const key = normalizePathKey(entry.path);
      if (seen.has(key)) continue;
      seen.add(key);
      valid.push({
        path: entry.path,
        name:
          typeof entry.name === "string" && entry.name.trim()
            ? entry.name
            : projectNameFromPath(entry.path),
        lastOpenedAt:
          typeof entry.lastOpenedAt === "string" ? entry.lastOpenedAt : new Date(0).toISOString(),
        clipCount:
          typeof entry.clipCount === "number" && Number.isFinite(entry.clipCount)
            ? Math.max(0, Math.floor(entry.clipCount))
            : 0,
      });
      if (valid.length >= MAX_RECENT_PROJECTS) break;
    }
    return valid;
  } catch {
    return [];
  }
}

function writeRecentProjects(list: RecentProject[], storage: StorageLike | null): void {
  if (!storage) return;
  try {
    storage.setItem(RECENT_PROJECTS_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota/access errors.
  }
}

export function recordRecentProject(
  entry: { path: string; clipCount?: number; openedAt?: string },
  storage: StorageLike | null = defaultStorage()
): RecentProject[] {
  const trimmed = entry.path.trim();
  const existing = loadRecentProjects(storage);
  if (!trimmed) return existing;

  const key = normalizePathKey(trimmed);
  const next: RecentProject = {
    path: trimmed,
    name: projectNameFromPath(trimmed),
    lastOpenedAt: entry.openedAt ?? new Date().toISOString(),
    clipCount: Math.max(0, Math.floor(entry.clipCount ?? 0)),
  };

  const merged = [next, ...existing.filter((item) => normalizePathKey(item.path) !== key)].slice(
    0,
    MAX_RECENT_PROJECTS
  );
  writeRecentProjects(merged, storage);
  return merged;
}

export function removeRecentProject(
  path: string,
  storage: StorageLike | null = defaultStorage()
): RecentProject[] {
  const key = normalizePathKey(path);
  const next = loadRecentProjects(storage).filter((item) => normalizePathKey(item.path) !== key);
  writeRecentProjects(next, storage);
  return next;
}

export function clearRecentProjects(
  storage: StorageLike | null = defaultStorage()
): void {
  if (!storage) return;
  try {
    storage.removeItem(RECENT_PROJECTS_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors.
  }
}

/** Human-friendly relative timestamp for recovery banner and recent list. */
export function formatRelativeTimestamp(iso: string, nowMs: number = Date.now()): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return new Date(ts).toLocaleDateString();
}

export type ConfirmDialogFn = (
  message: string,
  options?: { title?: string; kind?: "info" | "warning" | "error"; okLabel?: string; cancelLabel?: string }
) => Promise<boolean>;

/**
 * Prompt the user before discarding unsaved edits. Uses the supplied dialog
 * helper (Tauri `confirm`) and falls back gracefully in non-Tauri environments.
 */
export async function confirmDiscardUnsavedChanges(
  confirmFn?: ConfirmDialogFn,
  actionDescription: string = "close without saving"
): Promise<boolean> {
  const message = `You have unsaved changes. Are you sure you want to ${actionDescription}?`;
  if (confirmFn) {
    try {
      return await confirmFn(message, {
        title: "Unsaved changes",
        kind: "warning",
        okLabel: "Discard changes",
        cancelLabel: "Keep editing",
      });
    } catch {
      // Fall through to browser confirm when Tauri runtime isn't active.
    }
  }
  if (typeof globalThis !== "undefined" && typeof globalThis.confirm === "function") {
    return globalThis.confirm(message);
  }
  return true;
}
