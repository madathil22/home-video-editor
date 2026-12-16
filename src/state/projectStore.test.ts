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
import { emptyProject, type MediaItem } from "@/types/project";

const media = (id: string): MediaItem => ({
  id,
  path: `/${id}.mp4`,
  fileName: `${id}.mp4`,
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
  creationTime: null,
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
  const project = { ...emptyProject(), media: ["a", "b", "c", "d"].map(media) };
  useEditor.setState({
    project,
    resolved: { clips: [], boundaries: [], totalDuration: 0, clampedCount: 0 },
    past: [],
    future: [],
    selectedClipIds: [],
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
