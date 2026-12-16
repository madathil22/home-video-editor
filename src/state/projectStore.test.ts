import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ipc", () => ({
  resolveProject: vi.fn(async () => ({
    clips: [],
    boundaries: [],
    totalDuration: 0,
    clampedCount: 0,
  })),
}));

import { useEditor } from "./projectStore";
import { emptyProject, type MediaItem, type ResolvedTimeline } from "@/types/project";

const media = (id: string, creationTime: string | null = null, fileName?: string): MediaItem => ({
  id,
  path: `/${fileName ?? `${id}.mp4`}`,
  fileName: fileName ?? `${id}.mp4`,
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

const photo = (id: string, width = 1080, height = 1920): MediaItem => ({
  id,
  path: `/${id}.jpg`,
  fileName: `${id}.jpg`,
  kind: "image",
  proxyPath: null,
  thumbnailPath: null,
  duration: 4,
  width,
  height,
  fps: 0,
  hasAudio: false,
  rotation: 0,
  videoCodec: "mjpeg",
  creationTime: null,
});

const timelineMedia = () => useEditor.getState().project.timeline.map((c) => c.mediaId);

beforeEach(() => {
  const project = { ...emptyProject(), media: ["a", "b", "c", "d"].map((id) => media(id)) };
  useEditor.setState({
    project,
    resolved: { clips: [], boundaries: [], totalDuration: 0, clampedCount: 0 },
    past: [],
    future: [],
    historyLabel: "Initial state",
    historyTimestamp: 1000,
    selectedClipIds: [],
    selectedBoundary: null,
    selectedMediaIds: [],
    mediaDrag: null,
    playhead: 0,
  });
});

describe("addToTimeline", () => {
  it("appends when no index is given", () => {
    useEditor.getState().addToTimeline(["a", "b"]);
    useEditor.getState().addToTimeline(["c"]);
    expect(timelineMedia()).toEqual(["a", "b", "c"]);
  });

  it("inserts at the start and in the middle", () => {
    const s = useEditor.getState();
    s.addToTimeline(["a", "b"]);
    s.addToTimeline(["c"], 0);
    s.addToTimeline(["d"], 2);
    expect(timelineMedia()).toEqual(["c", "a", "d", "b"]);
  });

  it("clamps the index and skips unknown ids", () => {
    const s = useEditor.getState();
    s.addToTimeline(["a"]);
    s.addToTimeline(["b"], 99);
    s.addToTimeline(["c"], -5);
    s.addToTimeline(["nope"], 1);
    expect(timelineMedia()).toEqual(["c", "a", "b"]);
  });

  it("inserts several items in order as one undo step", () => {
    const s = useEditor.getState();
    s.addToTimeline(["a"]);
    s.addToTimeline(["b", "c"], 0);
    expect(timelineMedia()).toEqual(["b", "c", "a"]);
    useEditor.getState().undo();
    expect(timelineMedia()).toEqual(["a"]);
  });
});

describe("media selection", () => {
  it("supports single, toggle and range", () => {
    const s = () => useEditor.getState();
    s().selectMedia("b", "single");
    expect(s().selectedMediaIds).toEqual(["b"]);
    s().selectMedia("d", "toggle");
    expect(s().selectedMediaIds).toEqual(["b", "d"]);
    s().selectMedia("d", "toggle");
    expect(s().selectedMediaIds).toEqual(["b"]);
    s().selectMedia("d", "range");
    expect(s().selectedMediaIds).toEqual(["b", "c", "d"]);
  });

  it("drops a removed item from the selection", () => {
    const s = useEditor.getState();
    s.selectMedia("a", "single");
    s.selectMedia("b", "toggle");
    useEditor.getState().removeMedia("a");
    expect(useEditor.getState().selectedMediaIds).toEqual(["b"]);
  });
});

describe("clip volume, rotation, speed, normalization & ducking", () => {
  it("initializes new clips with default volume=1, rotation=0, speed=1", () => {
    useEditor.getState().addToTimeline(["a"]);
    const clip = useEditor.getState().project.timeline[0];
    expect(clip.volume).toBe(1);
    expect(clip.rotation).toBe(0);
    expect(clip.speed).toBe(1);
  });

  it("clamps per-clip volume to 0..2 and supports undo", () => {
    useEditor.getState().addToTimeline(["a"]);
    const id = useEditor.getState().project.timeline[0].id;
    useEditor.getState().setClipVolume(id, 1.75);
    expect(useEditor.getState().project.timeline[0].volume).toBe(1.75);
    useEditor.getState().setClipVolume(id, 5);
    expect(useEditor.getState().project.timeline[0].volume).toBe(2);
    useEditor.getState().setClipVolume(id, -0.5);
    expect(useEditor.getState().project.timeline[0].volume).toBe(0);
    useEditor.getState().undo();
    expect(useEditor.getState().project.timeline[0].volume).toBe(2);
  });

  it("cycles clip rotation by 90 degrees clockwise mod 360", () => {
    useEditor.getState().addToTimeline(["a"]);
    const id = useEditor.getState().project.timeline[0].id;
    useEditor.getState().rotateClip(id);
    expect(useEditor.getState().project.timeline[0].rotation).toBe(90);
    useEditor.getState().rotateClip(id);
    expect(useEditor.getState().project.timeline[0].rotation).toBe(180);
    useEditor.getState().rotateClip(id);
    expect(useEditor.getState().project.timeline[0].rotation).toBe(270);
    useEditor.getState().rotateClip(id);
    expect(useEditor.getState().project.timeline[0].rotation).toBe(0);
  });

  it("updates clip speed to supported presets", () => {
    useEditor.getState().addToTimeline(["a"]);
    const id = useEditor.getState().project.timeline[0].id;
    for (const speed of [0.5, 2, 4, 1] as const) {
      useEditor.getState().setClipSpeed(id, speed);
      expect(useEditor.getState().project.timeline[0].speed).toBe(speed);
    }
  });

  it("toggles project audio normalization and music ducking", () => {
    expect(useEditor.getState().project.settings.normalizeAudio).toBe(false);
    useEditor.getState().setNormalizeAudio(true);
    expect(useEditor.getState().project.settings.normalizeAudio).toBe(true);

    useEditor.getState().setMusic({
      path: "/music.mp3",
      fileName: "music.mp3",
      volume: 0.2,
      fadeIn: 1,
      fadeOut: 1,
      startOffset: 0,
      duration: 60,
      loopToFit: false,
      duckMusic: false,
    });
    useEditor.getState().updateMusic({ duckMusic: true });
    expect(useEditor.getState().project.music?.duckMusic).toBe(true);
  });
});

describe("slides, photos, Ken Burns, and vertical blur", () => {
  it("inserts slides at start, playhead, and end and selects them", () => {
    const s = useEditor.getState();
    s.addToTimeline(["a", "b"]);

    const introId = useEditor.getState().addSlide(
      {
        title: "Summer 2026",
        subtitle: "Road Trip",
        theme: "midnight",
        fadeIn: 0.5,
        fadeOut: 0.5,
      },
      4.0,
      "start"
    );
    const outroId = useEditor.getState().addSlide(
      {
        title: "Thanks for Watching",
        subtitle: "",
        theme: "cinema",
        fadeIn: 0.5,
        fadeOut: 0.8,
      },
      5.0,
      "end"
    );

    const tl = useEditor.getState().project.timeline;
    expect(tl.map((c) => c.id)[0]).toBe(introId);
    expect(tl.map((c) => c.id)[tl.length - 1]).toBe(outroId);
    expect(tl[0].slide?.title).toBe("Summer 2026");
    expect(tl[0].outPoint).toBe(4.0);
    expect(useEditor.getState().selectedClipIds).toEqual([outroId]);
  });

  it("updates slide text, theme, and duration live with undo support", () => {
    const id = useEditor.getState().addSlide(
      {
        title: "Day 1",
        subtitle: "Arrival",
        theme: "midnight",
        fadeIn: 0.5,
        fadeOut: 0.5,
      },
      4.0,
      "start"
    );

    useEditor.getState().updateClipSlide(id, {
      title: "Day 2 — Yellowstone",
      theme: "ocean",
    });
    useEditor.getState().setClipDuration(id, 6.5);

    const updated = useEditor.getState().project.timeline[0];
    expect(updated.slide?.title).toBe("Day 2 — Yellowstone");
    expect(updated.slide?.theme).toBe("ocean");
    expect(updated.outPoint).toBe(6.5);

    useEditor.getState().undo();
    expect(useEditor.getState().project.timeline[0].outPoint).toBe(4.0);
  });

  it("allows extending photo clip duration and toggling Ken Burns", () => {
    useEditor.setState({ project: { ...emptyProject(), media: [photo("p1")] } });
    useEditor.getState().addToTimeline(["p1"]);
    const clipId = useEditor.getState().project.timeline[0].id;

    expect(useEditor.getState().project.timeline[0].kenBurns).toBe(false);
    useEditor.getState().toggleClipKenBurns(clipId);
    expect(useEditor.getState().project.timeline[0].kenBurns).toBe(true);

    // Still photos can be extended well beyond their 4s default via setClipDuration or trimClip.
    useEditor.getState().trimClip(clipId, 0, 9.5);
    expect(useEditor.getState().project.timeline[0].outPoint).toBe(9.5);
  });

  it("keeps default 16:9 canvas when a portrait photo is imported first", () => {
    useEditor.setState({ project: emptyProject() });
    useEditor.getState().addMedia([photo("p1", 1080, 1920)]);
    expect(useEditor.getState().project.settings.width).toBe(3840);
    expect(useEditor.getState().project.settings.height).toBe(2160);

    // First real video still adopts its format as usual.
    useEditor.getState().addMedia([media("v1")]);
    expect(useEditor.getState().project.settings.width).toBe(1920);
    expect(useEditor.getState().project.settings.height).toBe(1080);
  });

  it("toggles project-level vertical blurred background with undo", () => {
    expect(useEditor.getState().project.settings.blurVerticalBackground).toBe(false);
    useEditor.getState().setBlurVerticalBackground(true);
    expect(useEditor.getState().project.settings.blurVerticalBackground).toBe(true);
    useEditor.getState().undo();
    expect(useEditor.getState().project.settings.blurVerticalBackground).toBe(false);
  });
});

describe("splitClipAtPlayhead", () => {
  it("splits at playhead in one undoable step, migrates transitionOverrides, and selects the right half", () => {
    useEditor.getState().addToTimeline(["a", "b"]);
    const [clipA, clipB] = useEditor.getState().project.timeline;
    useEditor.getState().setBoundaryOverride(clipA.id, {
      kind: "wipeleft",
      duration: 1.2,
      enabled: true,
    });

    const resolved: ResolvedTimeline = {
      clips: [
        { clipId: clipA.id, mediaId: "a", start: 0, end: 10, duration: 10 },
        { clipId: clipB.id, mediaId: "b", start: 8.8, end: 18.8, duration: 10 },
      ],
      boundaries: [],
      totalDuration: 18.8,
      clampedCount: 0,
    };
    useEditor.setState({ resolved, playhead: 4 });

    const pastBefore = useEditor.getState().past.length;
    const ok = useEditor.getState().splitClipAtPlayhead();
    expect(ok).toBe(true);

    const after = useEditor.getState();
    expect(after.project.timeline).toHaveLength(3);
    const [left, right, third] = after.project.timeline;
    expect(left.id).toBe(clipA.id);
    expect(left.inPoint).toBe(0);
    expect(left.outPoint).toBe(4);
    expect(right.id).not.toBe(clipA.id);
    expect(right.inPoint).toBe(4);
    expect(right.outPoint).toBe(10);
    expect(third.id).toBe(clipB.id);

    // Trailing override moved to the right-hand clip.
    expect(after.project.transitionOverrides).toEqual([
      { afterClipId: right.id, kind: "wipeleft", duration: 1.2, enabled: true },
    ]);

    // Right-hand clip is selected so Del immediately removes it.
    expect(after.selectedClipIds).toEqual([right.id]);
    expect(after.historyLabel).toBe("Split clip");
    expect(after.past.length).toBe(pastBefore + 1);

    // Single undo restores the original unsplit timeline and override.
    useEditor.getState().undo();
    const undone = useEditor.getState();
    expect(undone.project.timeline).toHaveLength(2);
    expect(undone.project.timeline[0].outPoint).toBe(10);
    expect(undone.project.transitionOverrides[0].afterClipId).toBe(clipA.id);
  });

  it("prefers the selected clip when overlapping inside a transition", () => {
    useEditor.getState().addToTimeline(["a", "b"]);
    const [clipA, clipB] = useEditor.getState().project.timeline;
    const resolved: ResolvedTimeline = {
      clips: [
        { clipId: clipA.id, mediaId: "a", start: 0, end: 10, duration: 10 },
        { clipId: clipB.id, mediaId: "b", start: 9, end: 19, duration: 10 },
      ],
      boundaries: [],
      totalDuration: 19,
      clampedCount: 0,
    };
    useEditor.setState({ resolved, selectedClipIds: [clipB.id], playhead: 9.5 });

    expect(useEditor.getState().splitClipAtPlayhead()).toBe(true);
    const tl = useEditor.getState().project.timeline;
    expect(tl).toHaveLength(3);
    expect(tl[0].id).toBe(clipA.id);
    expect(tl[0].outPoint).toBe(10);
    expect(tl[1].id).toBe(clipB.id);
    expect(tl[1].outPoint).toBe(0.5);
    expect(tl[2].inPoint).toBe(0.5);
  });

  it("refuses to split when either half would be shorter than 0.1s", () => {
    useEditor.getState().addToTimeline(["a"]);
    const [clipA] = useEditor.getState().project.timeline;
    useEditor.setState({
      resolved: {
        clips: [{ clipId: clipA.id, mediaId: "a", start: 0, end: 10, duration: 10 }],
        boundaries: [],
        totalDuration: 10,
        clampedCount: 0,
      },
      playhead: 0.04,
    });

    expect(useEditor.getState().splitClipAtPlayhead()).toBe(false);
    expect(useEditor.getState().project.timeline).toHaveLength(1);
  });
});

describe("randomizeTransitions", () => {
  it("assigns varied transitions with no back-to-back repeats in one undoable step", () => {
    useEditor.getState().addToTimeline(["a", "b", "c", "d"]);
    useEditor.getState().setTransitionsEnabled(false);

    const pastBefore = useEditor.getState().past.length;
    const pool = ["fade", "dissolve", "wipeleft", "smoothleft"];
    const count = useEditor.getState().randomizeTransitions(pool, 1.3);

    expect(count).toBe(3);
    const s = useEditor.getState();
    expect(s.project.defaultTransition.enabled).toBe(true);
    expect(s.project.transitionOverrides).toHaveLength(3);
    expect(s.historyLabel).toBe("Randomize transitions");
    expect(s.past.length).toBe(pastBefore + 1);

    for (let i = 0; i < s.project.transitionOverrides.length; i++) {
      const ov = s.project.transitionOverrides[i];
      expect(ov.afterClipId).toBe(s.project.timeline[i].id);
      expect(ov.duration).toBe(1.3);
      expect(ov.enabled).toBe(true);
      expect(pool).toContain(ov.kind);
      if (i > 0) {
        expect(ov.kind).not.toBe(s.project.transitionOverrides[i - 1].kind);
      }
    }

    // Single undo reverts overrides and restores disabled state.
    useEditor.getState().undo();
    expect(useEditor.getState().project.transitionOverrides).toEqual([]);
    expect(useEditor.getState().project.defaultTransition.enabled).toBe(false);
  });
});

describe("sortMediaByDate", () => {
  it("sorts project media chronologically in one undoable commit", () => {
    const unsorted = [
      media("nodate-b", null, "clip10.mp4"),
      media("later", "2025-08-02T10:00:00Z", "DJI_001.mp4"),
      media("nodate-a", null, "clip2.mp4"),
      media("earlier", "2025-08-01T09:00:00Z", "IMG_500.mov"),
    ];
    useEditor.setState({
      project: { ...emptyProject(), media: unsorted },
      past: [],
      future: [],
    });

    expect(useEditor.getState().sortMediaByDate()).toBe(true);
    expect(useEditor.getState().project.media.map((m) => m.id)).toEqual([
      "earlier",
      "later",
      "nodate-a",
      "nodate-b",
    ]);
    expect(useEditor.getState().historyLabel).toBe("Sort media by date");
    expect(useEditor.getState().past).toHaveLength(1);

    // Calling again when already sorted is a no-op and does not push history.
    expect(useEditor.getState().sortMediaByDate()).toBe(false);
    expect(useEditor.getState().past).toHaveLength(1);

    // Single undo restores the original order.
    useEditor.getState().undo();
    expect(useEditor.getState().project.media.map((m) => m.id)).toEqual([
      "nodate-b",
      "later",
      "nodate-a",
      "earlier",
    ]);
  });
});

describe("labeled undo/redo history & jumpToHistory", () => {
  it("tracks action labels and jumps directly backward and forward across history", () => {
    const s = useEditor.getState();
    s.addToTimeline(["a"]); // index 1
    useEditor.getState().addToTimeline(["b"]); // index 2
    useEditor.getState().applyTransitionToAll("dissolve", 1.5); // index 3
    useEditor.getState().addToTimeline(["c"]); // index 4 (current)

    const beforeJump = useEditor.getState();
    expect(beforeJump.past.map((e) => e.label)).toEqual([
      "Initial state",
      "Add to timeline",
      "Add to timeline",
      "Apply dissolve to all",
    ]);
    expect(beforeJump.historyLabel).toBe("Add to timeline");
    expect(timelineMedia()).toEqual(["a", "b", "c"]);

    // Jump straight back to index 1 ("Add to timeline" with only ["a"]).
    useEditor.getState().jumpToHistory(1);
    const jumpedBack = useEditor.getState();
    expect(timelineMedia()).toEqual(["a"]);
    expect(jumpedBack.historyLabel).toBe("Add to timeline");
    expect(jumpedBack.past).toHaveLength(1);
    expect(jumpedBack.future.map((e) => e.label)).toEqual([
      "Add to timeline",
      "Apply dissolve to all",
      "Add to timeline",
    ]);

    // Jump forward to index 3 ("Apply dissolve to all" with ["a", "b"]).
    useEditor.getState().jumpToHistory(3);
    const jumpedFwd = useEditor.getState();
    expect(timelineMedia()).toEqual(["a", "b"]);
    expect(jumpedFwd.project.defaultTransition.kind).toBe("dissolve");
    expect(jumpedFwd.historyLabel).toBe("Apply dissolve to all");
    expect(jumpedFwd.past).toHaveLength(3);
    expect(jumpedFwd.future).toHaveLength(1);

    // Out-of-bounds or current index is a harmless no-op.
    useEditor.getState().jumpToHistory(3);
    useEditor.getState().jumpToHistory(-1);
    useEditor.getState().jumpToHistory(99);
    expect(useEditor.getState().past).toHaveLength(3);
  });
});

describe("restoreProject", () => {
  it("loads a recovered project while keeping dirty=true and stopping playback", () => {
    useEditor.setState({ isPlaying: true, playhead: 8, dirty: false });
    const recovered = { ...emptyProject(), media: [media("x")] };
    useEditor.getState().restoreProject(recovered, "D:\\Trips\\recovered.hveproj");

    const state = useEditor.getState();
    expect(state.dirty).toBe(true);
    expect(state.isPlaying).toBe(false);
    expect(state.playhead).toBe(0);
    expect(state.projectPath).toBe("D:\\Trips\\recovered.hveproj");
    expect(state.project.media.map((m) => m.id)).toEqual(["x"]);
    expect(state.historyLabel).toBe("Recovered session");
  });
});
