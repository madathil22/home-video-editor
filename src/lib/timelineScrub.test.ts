import { describe, expect, it } from "vitest";
import { edgeAutoScrollDelta, timeFromScrubPosition } from "./timelineScrub";

describe("timeFromScrubPosition", () => {
  it("maps pointer X to seconds when unscrolled", () => {
    const t = timeFromScrubPosition({
      clientX: 400,
      containerLeft: 200,
      scrollLeft: 0,
      zoom: 40,
      totalDuration: 30,
    });
    expect(t).toBeCloseTo(5);
  });

  it("accounts for horizontal scroll when zoomed in", () => {
    const forward = timeFromScrubPosition({
      clientX: 350,
      containerLeft: 250,
      scrollLeft: 600,
      zoom: 100,
      totalDuration: 60,
    });
    expect(forward).toBeCloseTo(7);

    // Dragging backward from 350 to 290 decreases time smoothly
    const backward = timeFromScrubPosition({
      clientX: 290,
      containerLeft: 250,
      scrollLeft: 600,
      zoom: 100,
      totalDuration: 60,
    });
    expect(backward).toBeCloseTo(6.4);
    expect(backward).toBeLessThan(forward);
  });

  it("clamps to 0 when dragging left of the timeline start", () => {
    const t = timeFromScrubPosition({
      clientX: 50,
      containerLeft: 256,
      scrollLeft: 0,
      zoom: 40,
      totalDuration: 20,
    });
    expect(t).toBe(0);
  });

  it("clamps to totalDuration when dragging past the timeline end", () => {
    const t = timeFromScrubPosition({
      clientX: 1800,
      containerLeft: 256,
      scrollLeft: 400,
      zoom: 40,
      totalDuration: 18.5,
    });
    expect(t).toBe(18.5);
  });

  it("returns 0 safely when zoom or totalDuration is zero or non-finite", () => {
    expect(
      timeFromScrubPosition({
        clientX: 300,
        containerLeft: 100,
        scrollLeft: 0,
        zoom: 0,
        totalDuration: 20,
      })
    ).toBe(0);
    expect(
      timeFromScrubPosition({
        clientX: 300,
        containerLeft: 100,
        scrollLeft: 0,
        zoom: 40,
        totalDuration: 0,
      })
    ).toBe(0);
    expect(
      timeFromScrubPosition({
        clientX: Number.NaN,
        containerLeft: 100,
        scrollLeft: 0,
        zoom: 40,
        totalDuration: 20,
      })
    ).toBe(0);
  });
});

describe("edgeAutoScrollDelta", () => {
  it("returns 0 inside the inner viewport region", () => {
    expect(
      edgeAutoScrollDelta({
        clientX: 500,
        containerLeft: 200,
        containerRight: 800,
        scrollLeft: 100,
        maxScrollLeft: 500,
      })
    ).toBe(0);
  });

  it("scrolls left when pointer approaches or passes the left edge", () => {
    const delta = edgeAutoScrollDelta({
      clientX: 185,
      containerLeft: 200,
      containerRight: 800,
      scrollLeft: 100,
      maxScrollLeft: 500,
    });
    expect(delta).toBeLessThan(0);
    expect(delta).toBeGreaterThanOrEqual(-28);
  });

  it("scrolls right when pointer approaches or passes the right edge", () => {
    const delta = edgeAutoScrollDelta({
      clientX: 830,
      containerLeft: 200,
      containerRight: 800,
      scrollLeft: 100,
      maxScrollLeft: 500,
    });
    expect(delta).toBeGreaterThan(0);
    expect(delta).toBeLessThanOrEqual(28);
  });

  it("never overshoots scroll bounds", () => {
    expect(
      edgeAutoScrollDelta({
        clientX: 100,
        containerLeft: 200,
        containerRight: 800,
        scrollLeft: 3,
        maxScrollLeft: 500,
      })
    ).toBe(-3);

    expect(
      edgeAutoScrollDelta({
        clientX: 950,
        containerLeft: 200,
        containerRight: 800,
        scrollLeft: 495,
        maxScrollLeft: 500,
      })
    ).toBe(5);
  });
});
