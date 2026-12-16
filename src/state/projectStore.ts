import { create } from "zustand";
import * as ipc from "@/lib/ipc";
import { slotIndexAtTime } from "@/lib/timelineSlots";
import type { SlidePlacement } from "@/lib/visual";
import {
  buildRandomizedOverrides,
  compareMediaByDate,
  computeSplitProject,
  findSplitTarget,
  sortMediaItemsByDate,
} from "@/lib/timelineEditing";
import {
  CLIP_SPEEDS,
  emptyProject,
  type Capabilities,
  type Clip,
  type ClipRotation,
  type ClipSpeed,
  type MediaItem,
  type MusicTrack,
  type Project,
  type ResolvedTimeline,
  type SlideConfig,
} from "@/types/project";

export type ProxyStatus = "pending" | "working" | "done" | "error";

export interface HistoryEntry {
  project: Project;
  label: string;
  timestamp: number;
}

const MAX_HISTORY = 50;

const EMPTY_RESOLVED: ResolvedTimeline = {
  clips: [],
  boundaries: [],
  totalDuration: 0,
  clampedCount: 0,
};

interface EditorState {
  project: Project;
  /** Computed in Rust; the single source of truth for layout and durations. */
  resolved: ResolvedTimeline;
  caps: Capabilities | null;

  selectedClipIds: string[];
  selectedBoundary: number | null;
  /** Media bin selection; transient, never saved. */
  selectedMediaIds: string[];
  /** Active drag from the media bin to the timeline; transient, never saved. */
  mediaDrag: { mediaIds: string[]; x: number; y: number } | null;
  playhead: number;
  isPlaying: boolean;
  /** Timeline zoom, in pixels per second. */
  zoom: number;

  proxyStatus: Record<string, ProxyStatus>;
  projectPath: string | null;
  dirty: boolean;
  busy: string | null;
  toast: { kind: "info" | "error"; message: string } | null;

  past: HistoryEntry[];
  future: HistoryEntry[];
  /** Human-readable label of the edit that produced the current `project` state. */
  historyLabel: string;
  historyTimestamp: number;

  setCaps: (caps: Capabilities) => void;
  setBusy: (busy: string | null) => void;
  showToast: (kind: "info" | "error", message: string) => void;
  dismissToast: () => void;

  commit: (next: Project, options?: { silent?: boolean; label?: string }) => void;
  /** Snapshot the current project so a drag gesture becomes one undo step. */
  pushHistory: (label?: string) => void;
  refreshResolved: () => Promise<void>;
  undo: () => void;
  redo: () => void;
  /** Jump directly to an index in `[...past, current, ...future]`. */
  jumpToHistory: (index: number) => void;

  addMedia: (items: MediaItem[]) => void;
  sortMediaByDate: () => boolean;
  setProxy: (mediaId: string, proxyPath: string, thumbnailPath: string) => void;
  setProxyStatus: (mediaId: string, status: ProxyStatus) => void;
  removeMedia: (mediaId: string) => void;

  addToTimeline: (mediaIds: string[], atIndex?: number) => void;
  addSlide: (slide: SlideConfig, duration: number, placement?: SlidePlacement | number) => string;
  updateClipSlide: (clipId: string, patch: Partial<SlideConfig>) => void;
  setClipDuration: (clipId: string, duration: number) => void;
  toggleClipKenBurns: (clipId: string) => void;
  setBlurVerticalBackground: (enabled: boolean) => void;
  deleteSelectedClips: () => void;
  moveClip: (clipId: string, toIndex: number) => void;
  trimClip: (clipId: string, inPoint: number, outPoint: number, silent?: boolean) => void;
  toggleClipMute: (clipId: string) => void;
  setClipVolume: (clipId: string, volume: number, silent?: boolean) => void;
  rotateClip: (clipId: string) => void;
  setClipSpeed: (clipId: string, speed: ClipSpeed) => void;
  setNormalizeAudio: (normalizeAudio: boolean) => void;
  splitClip: (clipId: string, timelineTime: number) => boolean;
  splitClipAtPlayhead: () => boolean;

  selectClip: (clipId: string, additive: boolean) => void;
  selectAllClips: () => void;
  clearSelection: () => void;
  selectBoundary: (index: number | null) => void;

  selectMedia: (id: string, mode: "single" | "toggle" | "range") => void;
  clearMediaSelection: () => void;
  beginMediaDrag: (mediaIds: string[], x: number, y: number) => void;
  updateMediaDrag: (x: number, y: number) => void;
  endMediaDrag: () => void;
  applyTransitionToAll: (kind: string, duration: number) => void;
  randomizeTransitions: (pool: string[], duration: number) => number;
  setTransitionsEnabled: (enabled: boolean) => void;
  setBoundaryOverride: (
    afterClipId: string,
    patch: { kind?: string | null; duration?: number | null; enabled?: boolean | null }
  ) => void;
  clearBoundaryOverride: (afterClipId: string) => void;
  clearAllOverrides: () => void;

  setMusic: (music: MusicTrack | null) => void;
  updateMusic: (patch: Partial<MusicTrack>) => void;

  setPlayhead: (t: number) => void;
  setPlaying: (playing: boolean) => void;
  setZoom: (zoom: number) => void;

  loadProject: (project: Project, path: string | null) => void;
  restoreProject: (project: Project, path: string | null) => void;
  markSaved: (path: string) => void;
}

/**
 * Resolution happens in Rust. Requests are tagged so a slower earlier response
 * can never overwrite a newer one during rapid edits like trim dragging.
 */
let resolveToken = 0;

export const useEditor = create<EditorState>((set, get) => ({
  project: emptyProject(),
  resolved: EMPTY_RESOLVED,
  caps: null,

  selectedClipIds: [],
  selectedBoundary: null,
  selectedMediaIds: [],
  mediaDrag: null,
  playhead: 0,
  isPlaying: false,
  zoom: 40,

  proxyStatus: {},
  projectPath: null,
  dirty: false,
  busy: null,
  toast: null,

  past: [],
  future: [],
  historyLabel: "Initial state",
  historyTimestamp: Date.now(),

  setCaps: (caps) => set({ caps }),
  setBusy: (busy) => set({ busy }),
  showToast: (kind, message) => set({ toast: { kind, message } }),
  dismissToast: () => set({ toast: null }),

  commit: (next, options) => {
    const { project, past, historyLabel, historyTimestamp } = get();
    if (options?.silent) {
      set({
        project: next,
        dirty: true,
      });
    } else {
      const snapshot: HistoryEntry = {
        project,
        label: historyLabel,
        timestamp: historyTimestamp,
      };
      set({
        project: next,
        past: [...past.slice(-(MAX_HISTORY - 1)), snapshot],
        future: [],
        historyLabel: options?.label ?? "Edit",
        historyTimestamp: Date.now(),
        dirty: true,
      });
    }
    void get().refreshResolved();
  },

  pushHistory: (label) => {
    const { project, past, historyLabel, historyTimestamp } = get();
    const snapshot: HistoryEntry = {
      project,
      label: historyLabel,
      timestamp: historyTimestamp,
    };
    set({
      past: [...past.slice(-(MAX_HISTORY - 1)), snapshot],
      future: [],
      historyLabel: label ?? "Edit",
      historyTimestamp: Date.now(),
    });
  },

  refreshResolved: async () => {
    const token = ++resolveToken;
    const project = get().project;
    try {
      const resolved = await ipc.resolveProject(project);
      if (token === resolveToken) set({ resolved });
    } catch (e) {
      if (token === resolveToken) {
        set({ toast: { kind: "error", message: String(e) } });
      }
    }
  },

  undo: () => {
    const { past, project, future, historyLabel, historyTimestamp, selectedClipIds } = get();
    if (past.length === 0) return;
    const previous = past[past.length - 1];
    const currentSnapshot: HistoryEntry = {
      project,
      label: historyLabel,
      timestamp: historyTimestamp,
    };
    set({
      project: previous.project,
      historyLabel: previous.label,
      historyTimestamp: previous.timestamp,
      past: past.slice(0, -1),
      future: [currentSnapshot, ...future].slice(0, MAX_HISTORY),
      selectedClipIds: pruneSelectedClips(selectedClipIds, previous.project.timeline),
      selectedBoundary: null,
      dirty: true,
    });
    void get().refreshResolved();
  },

  redo: () => {
    const { future, project, past, historyLabel, historyTimestamp, selectedClipIds } = get();
    if (future.length === 0) return;
    const next = future[0];
    const currentSnapshot: HistoryEntry = {
      project,
      label: historyLabel,
      timestamp: historyTimestamp,
    };
    set({
      project: next.project,
      historyLabel: next.label,
      historyTimestamp: next.timestamp,
      future: future.slice(1),
      past: [...past.slice(-(MAX_HISTORY - 1)), currentSnapshot],
      selectedClipIds: pruneSelectedClips(selectedClipIds, next.project.timeline),
      selectedBoundary: null,
      dirty: true,
    });
    void get().refreshResolved();
  },

  jumpToHistory: (index) => {
    const { past, project, future, historyLabel, historyTimestamp, selectedClipIds } = get();
    const currentIndex = past.length;
    const all: HistoryEntry[] = [
      ...past,
      { project, label: historyLabel, timestamp: historyTimestamp },
      ...future,
    ];
    if (!Number.isInteger(index) || index < 0 || index >= all.length || index === currentIndex) {
      return;
    }
    const target = all[index];
    set({
      project: target.project,
      historyLabel: target.label,
      historyTimestamp: target.timestamp,
      past: all.slice(0, index).slice(-MAX_HISTORY),
      future: all.slice(index + 1, index + 1 + MAX_HISTORY),
      selectedClipIds: pruneSelectedClips(selectedClipIds, target.project.timeline),
      selectedBoundary: null,
      dirty: true,
    });
    void get().refreshResolved();
  },

  addMedia: (items) => {
    const { project } = get();
    // Dedupe by path so re-dropping the same folder is harmless.
    const existing = new Set(project.media.map((m) => m.path.toLowerCase()));
    const fresh = items.filter((m) => !existing.has(m.path.toLowerCase()));
    if (fresh.length === 0) return;

    const media = [...project.media, ...fresh].sort(compareMediaByDate);

    // The first *video* import defines the project format, the way an NLE
    // adopts the settings of the first clip you drop in. Still photos keep the
    // default 16:9 4K canvas so a 4:3 or portrait photo never shrinks it.
    const hadVideo = project.media.some((m) => m.kind !== "image");
    const firstVideo = fresh.find((m) => m.kind !== "image");
    const settings =
      !hadVideo && firstVideo
        ? {
            ...project.settings,
            width: firstVideo.width || project.settings.width,
            height: firstVideo.height || project.settings.height,
            fps: pickProjectFps(firstVideo.fps, project.settings.fps),
          }
        : project.settings;

    get().commit(
      { ...project, media, settings },
      { label: fresh.length === 1 ? "Import clip" : `Import ${fresh.length} clips` }
    );

    set((s) => ({
      proxyStatus: {
        ...s.proxyStatus,
        ...Object.fromEntries(fresh.map((m) => [m.id, "pending" as ProxyStatus])),
      },
    }));
  },

  sortMediaByDate: () => {
    const { project } = get();
    if (project.media.length < 2) return false;
    const sorted = sortMediaItemsByDate(project.media);
    const changed = sorted.some((m, i) => m.id !== project.media[i].id);
    if (!changed) return false;
    get().commit({ ...project, media: sorted }, { label: "Sort media by date" });
    return true;
  },

  setProxy: (mediaId, proxyPath, thumbnailPath) => {
    const { project } = get();
    const media = project.media.map((m) =>
      m.id === mediaId ? { ...m, proxyPath, thumbnailPath } : m
    );
    // Proxy paths are derived cache data, not an editing action, so they must
    // not create an undo step.
    set({ project: { ...project, media } });
  },

  setProxyStatus: (mediaId, status) =>
    set((s) => ({ proxyStatus: { ...s.proxyStatus, [mediaId]: status } })),

  removeMedia: (mediaId) => {
    const { project } = get();
    const timeline = project.timeline.filter((c) => c.mediaId !== mediaId);
    get().commit(
      {
        ...project,
        media: project.media.filter((m) => m.id !== mediaId),
        timeline,
        transitionOverrides: pruneOverrides(project.transitionOverrides, timeline),
      },
      { label: "Remove media" }
    );
    set((s) => ({
      selectedMediaIds: s.selectedMediaIds.filter((id) => id !== mediaId),
      selectedClipIds: pruneSelectedClips(s.selectedClipIds, timeline),
    }));
  },

  addToTimeline: (mediaIds, atIndex) => {
    const { project } = get();
    const additions: Clip[] = [];
    for (const id of mediaIds) {
      const media = project.media.find((m) => m.id === id);
      if (!media) continue;
      additions.push({
        id: crypto.randomUUID(),
        mediaId: media.id,
        inPoint: 0,
        outPoint: media.duration,
        muted: false,
        volume: 1,
        rotation: 0,
        speed: 1,
        kenBurns: false,
      });
    }
    if (additions.length === 0) return;
    const at =
      atIndex === undefined
        ? project.timeline.length
        : Math.max(0, Math.min(project.timeline.length, atIndex));
    const timeline = [...project.timeline];
    timeline.splice(at, 0, ...additions);
    get().commit({ ...project, timeline }, { label: "Add to timeline" });
  },

  addSlide: (slide, duration, placement = "end") => {
    const { project, resolved, playhead } = get();
    const safeDuration = Math.max(0.5, Math.min(300, Number.isFinite(duration) ? duration : 4.0));
    const id = crypto.randomUUID();
    const clip: Clip = {
      id,
      mediaId: "",
      inPoint: 0,
      outPoint: safeDuration,
      muted: true,
      volume: 1,
      rotation: 0,
      speed: 1,
      kenBurns: false,
      slide: {
        title: slide.title,
        subtitle: slide.subtitle,
        theme: slide.theme,
        fadeIn: Math.max(0, slide.fadeIn),
        fadeOut: Math.max(0, slide.fadeOut),
      },
    };
    let at: number;
    if (typeof placement === "number") {
      at = Math.max(0, Math.min(project.timeline.length, placement));
    } else if (placement === "start") {
      at = 0;
    } else if (placement === "playhead") {
      at =
        resolved.clips.length > 0
          ? slotIndexAtTime(resolved.clips, playhead)
          : project.timeline.length;
    } else {
      at = project.timeline.length;
    }
    const timeline = [...project.timeline];
    timeline.splice(at, 0, clip);
    get().commit({ ...project, timeline }, { label: "Add slide" });
    set({ selectedClipIds: [id], selectedBoundary: null });
    return id;
  },

  updateClipSlide: (clipId, patch) => {
    const { project } = get();
    const existing = project.timeline.find((c) => c.id === clipId);
    if (!existing?.slide) return;
    const nextSlide: SlideConfig = {
      ...existing.slide,
      ...patch,
      fadeIn: Math.max(0, patch.fadeIn ?? existing.slide.fadeIn),
      fadeOut: Math.max(0, patch.fadeOut ?? existing.slide.fadeOut),
    };
    const timeline = project.timeline.map((c) =>
      c.id === clipId ? { ...c, slide: nextSlide } : c
    );
    get().commit({ ...project, timeline }, { label: "Edit slide" });
  },

  setClipDuration: (clipId, duration) => {
    const { project } = get();
    const clip = project.timeline.find((c) => c.id === clipId);
    if (!clip) return;
    const media = project.media.find((m) => m.id === clip.mediaId);
    const isFlexible = Boolean(clip.slide) || media?.kind === "image";
    if (!isFlexible) return;
    const safe = Math.max(0.2, Math.min(300, Number.isFinite(duration) ? duration : 4.0));
    const timeline = project.timeline.map((c) =>
      c.id === clipId ? { ...c, inPoint: 0, outPoint: safe } : c
    );
    get().commit(
      { ...project, timeline },
      { label: clip.slide ? "Resize slide" : "Resize photo" }
    );
  },

  toggleClipKenBurns: (clipId) => {
    const { project } = get();
    const timeline = project.timeline.map((c) =>
      c.id === clipId ? { ...c, kenBurns: !c.kenBurns } : c
    );
    get().commit({ ...project, timeline }, { label: "Toggle Ken Burns" });
  },

  setBlurVerticalBackground: (enabled) => {
    const { project } = get();
    if (project.settings.blurVerticalBackground === enabled) return;
    get().commit(
      {
        ...project,
        settings: { ...project.settings, blurVerticalBackground: enabled },
      },
      { label: enabled ? "Enable vertical blur" : "Disable vertical blur" }
    );
  },

  deleteSelectedClips: () => {
    const { project, selectedClipIds } = get();
    if (selectedClipIds.length === 0) return;
    const remove = new Set(selectedClipIds);
    const timeline = project.timeline.filter((c) => !remove.has(c.id));
    get().commit(
      {
        ...project,
        timeline,
        // Overrides are keyed by the clip before the boundary, so deleting a clip
        // must drop its override or it would silently apply to a new neighbour.
        transitionOverrides: pruneOverrides(project.transitionOverrides, timeline),
      },
      { label: selectedClipIds.length === 1 ? "Delete clip" : "Delete clips" }
    );
    set({ selectedClipIds: [], selectedBoundary: null });
  },

  moveClip: (clipId, toIndex) => {
    const { project } = get();
    const from = project.timeline.findIndex((c) => c.id === clipId);
    if (from < 0) return;
    const target = Math.max(0, Math.min(project.timeline.length - 1, toIndex));
    if (from === target) return;
    const timeline = [...project.timeline];
    const [moved] = timeline.splice(from, 1);
    timeline.splice(target, 0, moved);
    get().commit({ ...project, timeline }, { label: "Reorder clip" });
  },

  trimClip: (clipId, inPoint, outPoint, silent) => {
    const { project } = get();
    const clip = project.timeline.find((c) => c.id === clipId);
    if (!clip) return;
    const media = project.media.find((m) => m.id === clip.mediaId);
    const isFlexible = Boolean(clip.slide) || media?.kind === "image";
    if (!isFlexible && !media) return;

    // A video clip must stay inside its source; slides and still photos can be
    // freely extended or shortened up to 5 minutes.
    const minLength = 0.2;
    const maxEnd = isFlexible ? 300 : media!.duration;
    const lo = Math.max(0, Math.min(inPoint, maxEnd - minLength));
    const hi = Math.min(maxEnd, Math.max(outPoint, lo + minLength));

    const timeline = project.timeline.map((c) =>
      c.id === clipId ? { ...c, inPoint: lo, outPoint: hi } : c
    );
    get().commit({ ...project, timeline }, { silent, label: "Trim clip" });
  },

  toggleClipMute: (clipId) => {
    const { project } = get();
    const target = project.timeline.find((c) => c.id === clipId);
    const timeline = project.timeline.map((c) =>
      c.id === clipId ? { ...c, muted: !c.muted } : c
    );
    get().commit(
      { ...project, timeline },
      { label: target?.muted ? "Unmute clip" : "Mute clip" }
    );
  },

  splitClip: (clipId, timelineTime) => {
    const { project, resolved } = get();
    const result = computeSplitProject(
      project,
      resolved,
      clipId,
      timelineTime,
      crypto.randomUUID()
    );
    if (!result) return false;
    get().commit(result.project, { label: "Split clip" });
    set({ selectedClipIds: [result.rightClipId], selectedBoundary: null });
    return true;
  },

  splitClipAtPlayhead: () => {
    const { project, resolved, selectedClipIds, playhead } = get();
    const target = findSplitTarget(project, resolved, selectedClipIds, playhead);
    if (!target) return false;
    return get().splitClip(target.clip.id, playhead);
  },

  setClipVolume: (clipId, volume, silent) => {
    const { project } = get();
    const clamped = Number.isFinite(volume) ? Math.max(0, Math.min(2, volume)) : 1;
    const timeline = project.timeline.map((c) =>
      c.id === clipId ? { ...c, volume: clamped } : c
    );
    get().commit({ ...project, timeline }, { silent, label: "Adjust clip volume" });
  },

  rotateClip: (clipId) => {
    const { project } = get();
    const timeline = project.timeline.map((c) => {
      if (c.id !== clipId) return c;
      const next = (((c.rotation ?? 0) + 90) % 360) as ClipRotation;
      return { ...c, rotation: next };
    });
    get().commit({ ...project, timeline }, { label: "Rotate clip" });
  },

  setClipSpeed: (clipId, speed) => {
    const { project } = get();
    const normalized: ClipSpeed = CLIP_SPEEDS.includes(speed) ? speed : 1;
    const timeline = project.timeline.map((c) =>
      c.id === clipId ? { ...c, speed: normalized } : c
    );
    get().commit({ ...project, timeline }, { label: `Set speed ${normalized}×` });
  },

  setNormalizeAudio: (normalizeAudio) => {
    const { project } = get();
    get().commit(
      {
        ...project,
        settings: { ...project.settings, normalizeAudio },
      },
      { label: normalizeAudio ? "Enable audio leveling" : "Disable audio leveling" }
    );
  },

  selectClip: (clipId, additive) =>
    set((s) => ({
      selectedClipIds: additive
        ? s.selectedClipIds.includes(clipId)
          ? s.selectedClipIds.filter((id) => id !== clipId)
          : [...s.selectedClipIds, clipId]
        : [clipId],
      selectedBoundary: null,
    })),

  selectAllClips: () => set((s) => ({ selectedClipIds: s.project.timeline.map((c) => c.id) })),
  clearSelection: () => set({ selectedClipIds: [], selectedBoundary: null }),
  selectBoundary: (index) => set({ selectedBoundary: index, selectedClipIds: [] }),

  selectMedia: (id, mode) =>
    set((s) => {
      if (mode === "toggle") {
        return {
          selectedMediaIds: s.selectedMediaIds.includes(id)
            ? s.selectedMediaIds.filter((x) => x !== id)
            : [...s.selectedMediaIds, id],
        };
      }
      if (mode === "range" && s.selectedMediaIds.length > 0) {
        const order = s.project.media.map((m) => m.id);
        const a = order.indexOf(s.selectedMediaIds[s.selectedMediaIds.length - 1]);
        const b = order.indexOf(id);
        if (a >= 0 && b >= 0) {
          return { selectedMediaIds: order.slice(Math.min(a, b), Math.max(a, b) + 1) };
        }
      }
      return { selectedMediaIds: [id] };
    }),
  clearMediaSelection: () => set({ selectedMediaIds: [] }),

  beginMediaDrag: (mediaIds, x, y) => set({ mediaDrag: { mediaIds, x, y } }),
  updateMediaDrag: (x, y) =>
    set((s) => (s.mediaDrag ? { mediaDrag: { ...s.mediaDrag, x, y } } : {})),
  endMediaDrag: () => set({ mediaDrag: null }),

  /** The headline action: one transition across every boundary at once. */
  applyTransitionToAll: (kind, duration) => {
    const { project } = get();
    get().commit(
      {
        ...project,
        defaultTransition: { kind, duration, enabled: true },
        // Applying to all means all -- stale per-boundary overrides would make
        // the result look like the button half-worked.
        transitionOverrides: [],
      },
      { label: `Apply ${kind} to all` }
    );
  },

  randomizeTransitions: (pool, duration) => {
    const { project } = get();
    const overrides = buildRandomizedOverrides(project.timeline, pool, duration);
    if (overrides.length === 0) return 0;
    get().commit(
      {
        ...project,
        defaultTransition: { ...project.defaultTransition, duration, enabled: true },
        transitionOverrides: overrides,
      },
      { label: "Randomize transitions" }
    );
    return overrides.length;
  },

  setTransitionsEnabled: (enabled) => {
    const { project } = get();
    get().commit(
      {
        ...project,
        defaultTransition: { ...project.defaultTransition, enabled },
      },
      { label: enabled ? "Enable transitions" : "Use hard cuts" }
    );
  },

  setBoundaryOverride: (afterClipId, patch) => {
    const { project } = get();
    const existing = project.transitionOverrides.find((o) => o.afterClipId === afterClipId);
    const merged = {
      afterClipId,
      kind: patch.kind !== undefined ? patch.kind : existing?.kind ?? null,
      duration: patch.duration !== undefined ? patch.duration : existing?.duration ?? null,
      enabled: patch.enabled !== undefined ? patch.enabled : existing?.enabled ?? null,
    };
    const transitionOverrides = existing
      ? project.transitionOverrides.map((o) => (o.afterClipId === afterClipId ? merged : o))
      : [...project.transitionOverrides, merged];
    get().commit({ ...project, transitionOverrides }, { label: "Edit transition" });
  },

  clearBoundaryOverride: (afterClipId) => {
    const { project } = get();
    get().commit(
      {
        ...project,
        transitionOverrides: project.transitionOverrides.filter(
          (o) => o.afterClipId !== afterClipId
        ),
      },
      { label: "Reset transition" }
    );
  },

  clearAllOverrides: () => {
    const { project } = get();
    get().commit({ ...project, transitionOverrides: [] }, { label: "Reset all transitions" });
  },

  setMusic: (music) => {
    const { project } = get();
    get().commit(
      { ...project, music },
      { label: music ? "Add background music" : "Remove background music" }
    );
  },

  updateMusic: (patch) => {
    const { project } = get();
    if (!project.music) return;
    get().commit({ ...project, music: { ...project.music, ...patch } }, { label: "Update music" });
  },

  setPlayhead: (t) => set({ playhead: Math.max(0, t) }),
  setPlaying: (isPlaying) => set({ isPlaying }),
  setZoom: (zoom) => set({ zoom: Math.max(4, Math.min(400, zoom)) }),

  loadProject: (project, path) => {
    set({
      project,
      projectPath: path,
      dirty: false,
      past: [],
      future: [],
      historyLabel: path ? "Opened project" : "New project",
      historyTimestamp: Date.now(),
      selectedClipIds: [],
      selectedBoundary: null,
      selectedMediaIds: [],
      mediaDrag: null,
      playhead: 0,
      isPlaying: false,
      proxyStatus: Object.fromEntries(
        project.media.map((m) => [m.id, m.proxyPath ? "done" : "pending"])
      ) as Record<string, ProxyStatus>,
    });
    void get().refreshResolved();
  },

  restoreProject: (project, path) => {
    set({
      project,
      projectPath: path,
      dirty: true,
      past: [],
      future: [],
      historyLabel: "Recovered session",
      historyTimestamp: Date.now(),
      selectedClipIds: [],
      selectedBoundary: null,
      selectedMediaIds: [],
      mediaDrag: null,
      playhead: 0,
      isPlaying: false,
      proxyStatus: Object.fromEntries(
        project.media.map((m) => [m.id, m.proxyPath ? "done" : "pending"])
      ) as Record<string, ProxyStatus>,
    });
    void get().refreshResolved();
  },

  markSaved: (path) => set({ projectPath: path, dirty: false }),
}));

function pruneOverrides<T extends { afterClipId: string }>(overrides: T[], timeline: Clip[]): T[] {
  const live = new Set(timeline.map((c) => c.id));
  return overrides.filter((o) => live.has(o.afterClipId));
}

function pruneSelectedClips(selectedIds: string[], timeline: Clip[]): string[] {
  if (selectedIds.length === 0) return selectedIds;
  const live = new Set(timeline.map((c) => c.id));
  return selectedIds.filter((id) => live.has(id));
}

/** Snap a probed frame rate to the nearest sane delivery rate. */
function pickProjectFps(sourceFps: number, fallback: number): number {
  if (!Number.isFinite(sourceFps) || sourceFps <= 0) return fallback;
  const common = [24, 25, 30, 50, 60, 120];
  return common.reduce((best, c) =>
    Math.abs(c - sourceFps) < Math.abs(best - sourceFps) ? c : best
  );
}
