import { describe, expect, it } from "vitest";
import {
  buildRandomizedOverrides,
  compareMediaByDate,
  computeSplitProject,
  findSplitTarget,
  sortMediaItemsByDate,
} from "./timelineEditing";
import {
  emptyProject,
  type Clip,
  type ClipSpeed,
  type MediaItem,
  type Project,
  type ResolvedTimeline,
} from "@/types/project";

const makeMedia = (
  id: string,
  fileName: string,
  creationTime: string | null = null
): MediaItem => ({
  id,
  path: `/clips/${fileName}`,
  fileName,
  kind: "video",
  proxyPath: null,
  thumbnailPath: null,
  duration: 10,
  width: 1920,
  height: 1080,
  fps: 30,
  hasAudio: true,
  rotation: 0,
  videoCodec: "h264",
  creationTime,
});

const makeClip = (
  id: string,
  mediaId: string,
  inPoint = 0,
  outPoint = 10,
  speed: ClipSpeed = 1
): Clip => ({
  id,
  mediaId,
  inPoint,
  outPoint,
  muted: false,
  volume: 1,
  rotation: 0,
  speed,
});

describe("findSplitTarget & computeSplitProject", () => {
  it("computes source split time from trimmed clip inPoint and migrates trailing transitionOverrides", () => {
    const project: Project = {
      ...emptyProject(),
      timeline: [makeClip("c1", "m1", 2, 12), makeClip("c2", "m2", 0, 10)],
      transitionOverrides: [
        { afterClipId: "c1", kind: "wipeleft", duration: 1.5, enabled: true },
      ],
    };
    const resolved: ResolvedTimeline = {
      clips: [
        { clipId: "c1", mediaId: "m1", start: 0, end: 10, duration: 10 },
        { clipId: "c2", mediaId: "m2", start: 8.5, end: 18.5, duration: 10 },
      ],
      boundaries: [],
      totalDuration: 18.5,
      clampedCount: 0,
    };

    const target = findSplitTarget(project, resolved, [], 4.25);
    expect(target?.clip.id).toBe("c1");
    expect(target?.splitSrcTime).toBeCloseTo(6.25);

    const split = computeSplitProject(project, resolved, "c1", 4.25, "c1-right");
    expect(split).not.toBeNull();
    expect(split!.rightClipId).toBe("c1-right");
    expect(split!.project.timeline.map((c) => [c.id, c.inPoint, c.outPoint])).toEqual([
      ["c1", 2, 6.25],
      ["c1-right", 6.25, 12],
      ["c2", 0, 10],
    ]);
    expect(split!.project.transitionOverrides).toEqual([
      { afterClipId: "c1-right", kind: "wipeleft", duration: 1.5, enabled: true },
    ]);
  });

  it("prefers the selected clip when playhead sits inside a transition overlap", () => {
    const project: Project = {
      ...emptyProject(),
      timeline: [makeClip("c1", "m1", 0, 10), makeClip("c2", "m2", 0, 10)],
    };
    const resolved: ResolvedTimeline = {
      clips: [
        { clipId: "c1", mediaId: "m1", start: 0, end: 10, duration: 10 },
        { clipId: "c2", mediaId: "m2", start: 9, end: 19, duration: 10 },
      ],
      boundaries: [],
      totalDuration: 19,
      clampedCount: 0,
    };

    expect(findSplitTarget(project, resolved, ["c2"], 9.5)?.clip.id).toBe("c2");
    expect(findSplitTarget(project, resolved, ["c1"], 9.5)?.clip.id).toBe("c1");
    expect(findSplitTarget(project, resolved, [], 9.5)?.clip.id).toBe("c1");
  });

  it("rejects splits that would leave either half shorter than 0.1s", () => {
    const project: Project = {
      ...emptyProject(),
      timeline: [makeClip("c1", "m1", 0, 10)],
    };
    const resolved: ResolvedTimeline = {
      clips: [{ clipId: "c1", mediaId: "m1", start: 0, end: 10, duration: 10 }],
      boundaries: [],
      totalDuration: 10,
      clampedCount: 0,
    };

    expect(findSplitTarget(project, resolved, [], 0.05)).toBeNull();
    expect(findSplitTarget(project, resolved, [], 9.95)).toBeNull();
    expect(findSplitTarget(project, resolved, [], 0.1)).not.toBeNull();
    expect(findSplitTarget(project, resolved, [], 9.9)).not.toBeNull();
  });

  it("maps timeline offset into source time using clip speed", () => {
    const project: Project = {
      ...emptyProject(),
      // 10s source [2..12] at 2x speed = 5s on timeline
      timeline: [makeClip("c1", "m1", 2, 12, 2)],
    };
    const resolved: ResolvedTimeline = {
      clips: [{ clipId: "c1", mediaId: "m1", start: 0, end: 5, duration: 5 }],
      boundaries: [],
      totalDuration: 5,
      clampedCount: 0,
    };

    const result = computeSplitProject(project, resolved, "c1", 1.5, "c1-right");
    expect(result).not.toBeNull();
    // 1.5s on timeline * 2x = 3.0s source -> inPoint(2) + 3 = 5.0s
    expect(result!.project.timeline[0].outPoint).toBe(5);
    expect(result!.project.timeline[1].inPoint).toBe(5);
    expect(result!.project.timeline[1].speed).toBe(2);
  });
});

describe("buildRandomizedOverrides", () => {
  it("never produces back-to-back repeats when pool has at least 2 distinct kinds", () => {
    const timeline = Array.from({ length: 12 }, (_, i) => makeClip(`c${i}`, `m${i}`));
    const pool = ["fade", "dissolve", "wipeleft"];
    // Deterministic rng returning 0 every time still must alternate due to filtering out prevKind.
    const overrides = buildRandomizedOverrides(timeline, pool, 0.8, () => 0);

    expect(overrides).toHaveLength(11);
    for (let i = 0; i < overrides.length; i++) {
      expect(overrides[i].afterClipId).toBe(`c${i}`);
      expect(overrides[i].duration).toBe(0.8);
      expect(overrides[i].enabled).toBe(true);
      expect(pool).toContain(overrides[i].kind);
      if (i > 0) {
        expect(overrides[i].kind).not.toBe(overrides[i - 1].kind);
      }
    }
  });

  it("deduplicates pool entries and handles a single-transition pool", () => {
    const timeline = [makeClip("c1", "m1"), makeClip("c2", "m2"), makeClip("c3", "m3")];
    const overrides = buildRandomizedOverrides(timeline, ["fade", "fade"], 1.2);
    expect(overrides.map((o) => o.kind)).toEqual(["fade", "fade"]);
  });

  it("returns empty array when fewer than 2 clips exist or pool is empty", () => {
    expect(buildRandomizedOverrides([makeClip("c1", "m1")], ["fade", "dissolve"], 1.0)).toEqual([]);
    expect(buildRandomizedOverrides([makeClip("c1", "m1"), makeClip("c2", "m2")], [], 1.0)).toEqual(
      []
    );
  });
});

describe("sortMediaItemsByDate", () => {
  it("sorts chronologically ascending with timezone awareness and puts dateless clips at the end in natural filename order", () => {
    const items = [
      makeMedia("no-date-10", "clip10.mp4", null),
      makeMedia("late", "DJI_0001.mp4", "2025-07-04T15:00:00Z"),
      makeMedia("no-date-2", "clip2.mp4", null),
      // 10:00-04:00 is 14:00Z, which is earlier than 15:00Z
      makeMedia("mid", "IMG_0005.mov", "2025-07-04T10:00:00-04:00"),
      makeMedia("early", "IMG_0099.mov", "2025-07-04T12:00:00Z"),
      makeMedia("no-date-1", "clip1.mp4", ""),
    ];

    const sorted = sortMediaItemsByDate(items);
    expect(sorted.map((m) => m.id)).toEqual([
      "early",
      "mid",
      "late",
      "no-date-1",
      "no-date-2",
      "no-date-10",
    ]);
  });

  it("breaks equal timestamps by natural fileName order", () => {
    const a = makeMedia("a", "VID_10.mp4", "2025-07-04T12:00:00Z");
    const b = makeMedia("b", "VID_2.mp4", "2025-07-04T12:00:00Z");
    expect(compareMediaByDate(a, b)).toBeGreaterThan(0);
  });
});
