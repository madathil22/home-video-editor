import type {
  Clip,
  MediaItem,
  Project,
  ResolvedClip,
  ResolvedTimeline,
  TransitionOverride,
} from "@/types/project";

export const MIN_CLIP_DURATION = 0.1;
const EPS = 1e-9;

/**
 * Returns resolved clip layouts when available, or falls back to sequential
 * hard-cut layouts if the Rust resolver has not populated `resolved.clips` yet.
 */
export function getEffectiveClipLayouts(
  timeline: readonly Clip[],
  resolved: ResolvedTimeline
): ResolvedClip[] {
  if (resolved.clips.length > 0) {
    return resolved.clips;
  }
  let cursor = 0;
  return timeline.map((clip) => {
    const speed = clip.slide ? 1 : clip.speed || 1;
    const duration = Math.max(0, (clip.outPoint - clip.inPoint) / speed);
    const start = cursor;
    const end = cursor + duration;
    cursor = end;
    return {
      clipId: clip.id,
      mediaId: clip.mediaId,
      start,
      end,
      duration,
    };
  });
}

export interface SplitTarget {
  clip: Clip;
  index: number;
  layout: ResolvedClip;
  splitSrcTime: number;
}

/** Checks whether splitting `clip` at `timelineTime` keeps both halves >= MIN_CLIP_DURATION. */
export function computeSplitSourceTime(
  clip: Clip,
  layout: ResolvedClip,
  timelineTime: number
): number | null {
  if (!Number.isFinite(timelineTime)) return null;
  const speed = clip.slide ? 1 : clip.speed || 1;
  const offset = timelineTime - layout.start;
  const splitSrcTime = clip.inPoint + offset * speed;
  const leftDuration = (splitSrcTime - clip.inPoint) / speed;
  const rightDuration = (clip.outPoint - splitSrcTime) / speed;
  if (leftDuration < MIN_CLIP_DURATION - EPS || rightDuration < MIN_CLIP_DURATION - EPS) {
    return null;
  }
  return splitSrcTime;
}

export function canSplitClipAt(
  clip: Clip | undefined,
  layout: ResolvedClip | undefined,
  timelineTime: number
): boolean {
  if (!clip || !layout) return false;
  return computeSplitSourceTime(clip, layout, timelineTime) !== null;
}

/**
 * Finds the clip under `timelineTime`, preferring a selected clip when two clips
 * overlap inside a transition. Returns null if no clip covers `timelineTime` or
 * if the resulting halves would be shorter than MIN_CLIP_DURATION.
 */
export function findSplitTarget(
  project: Project,
  resolved: ResolvedTimeline,
  selectedClipIds: readonly string[],
  timelineTime: number
): SplitTarget | null {
  if (project.timeline.length === 0 || !Number.isFinite(timelineTime)) return null;

  const layouts = getEffectiveClipLayouts(project.timeline, resolved);
  const layoutByClipId = new Map(layouts.map((l) => [l.clipId, l]));
  const selected = new Set(selectedClipIds);

  const covering: { clip: Clip; index: number; layout: ResolvedClip }[] = [];
  for (let i = 0; i < project.timeline.length; i++) {
    const clip = project.timeline[i];
    const layout = layoutByClipId.get(clip.id);
    if (!layout) continue;
    if (timelineTime >= layout.start - EPS && timelineTime <= layout.end + EPS) {
      covering.push({ clip, index: i, layout });
    }
  }

  if (covering.length === 0) return null;

  const chosen = covering.find((c) => selected.has(c.clip.id)) ?? covering[0];
  const splitSrcTime = computeSplitSourceTime(chosen.clip, chosen.layout, timelineTime);
  if (splitSrcTime === null) return null;

  return { ...chosen, splitSrcTime };
}

/**
 * Splits `clipId` at `timelineTime` into two clips (`[inPoint, splitSrcTime]`
 * and `[splitSrcTime, outPoint]` with `newClipId`) and migrates any trailing
 * `transitionOverrides` entry keyed by `clipId` to `newClipId`.
 */
export function computeSplitProject(
  project: Project,
  resolved: ResolvedTimeline,
  clipId: string,
  timelineTime: number,
  newClipId: string
): { project: Project; rightClipId: string } | null {
  const index = project.timeline.findIndex((c) => c.id === clipId);
  if (index < 0) return null;

  const clip = project.timeline[index];
  const layouts = getEffectiveClipLayouts(project.timeline, resolved);
  const layout = layouts.find((l) => l.clipId === clipId);
  if (!layout) return null;

  const splitSrcTime = computeSplitSourceTime(clip, layout, timelineTime);
  if (splitSrcTime === null) return null;

  const leftClip: Clip = { ...clip, outPoint: splitSrcTime };
  const rightClip: Clip = { ...clip, id: newClipId, inPoint: splitSrcTime };

  const timeline = [...project.timeline];
  timeline.splice(index, 1, leftClip, rightClip);

  const transitionOverrides: TransitionOverride[] = project.transitionOverrides.map((o) =>
    o.afterClipId === clip.id ? { ...o, afterClipId: rightClip.id } : o
  );

  return {
    project: {
      ...project,
      timeline,
      transitionOverrides,
    },
    rightClipId: rightClip.id,
  };
}

/**
 * Assigns a random transition from `pool` to every boundary between timeline clips,
 * avoiding back-to-back repeats whenever `pool` contains at least 2 distinct kinds.
 */
export function buildRandomizedOverrides(
  timeline: readonly Clip[],
  pool: readonly string[],
  duration: number,
  rng: () => number = Math.random
): TransitionOverride[] {
  const boundaryCount = Math.max(0, timeline.length - 1);
  if (boundaryCount === 0) return [];

  const uniquePool = Array.from(new Set(pool.filter((k) => k.trim().length > 0)));
  if (uniquePool.length === 0) return [];

  const overrides: TransitionOverride[] = [];
  let prevKind: string | null = null;

  for (let i = 0; i < boundaryCount; i++) {
    const candidates: string[] =
      uniquePool.length >= 2 && prevKind !== null
        ? uniquePool.filter((k) => k !== prevKind)
        : uniquePool;
    const raw = rng();
    const clamped = Number.isFinite(raw) ? Math.min(0.999999999, Math.max(0, raw)) : 0;
    const picked: string = candidates[Math.floor(clamped * candidates.length)];
    prevKind = picked;
    overrides.push({
      afterClipId: timeline[i].id,
      kind: picked,
      duration,
      enabled: true,
    });
  }

  return overrides;
}

/**
 * Chronological comparator for MediaItems by `creationTime` ascending.
 * Items without a `creationTime` fall back to natural `fileName` order at the end.
 */
export function compareMediaByDate(a: MediaItem, b: MediaItem): number {
  const aTime = a.creationTime?.trim() || null;
  const bTime = b.creationTime?.trim() || null;

  if (aTime && bTime) {
    const aMs = Date.parse(aTime);
    const bMs = Date.parse(bTime);
    if (!Number.isNaN(aMs) && !Number.isNaN(bMs) && aMs !== bMs) {
      return aMs - bMs;
    }
    const lex = aTime.localeCompare(bTime);
    if (lex !== 0) return lex;
  } else if (aTime) {
    return -1;
  } else if (bTime) {
    return 1;
  }

  return a.fileName.localeCompare(b.fileName, undefined, { numeric: true });
}

export function sortMediaItemsByDate(media: readonly MediaItem[]): MediaItem[] {
  return [...media].sort(compareMediaByDate);
}
