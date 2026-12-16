import { describe, expect, it } from "vitest";
import { kenBurnsScaleAt, shouldBlurVertical, slideOpacityAt } from "./visual";
import { isImageFile, isMediaFile, isVideoFile } from "./import";

describe("slideOpacityAt", () => {
  it("ramps smoothly during fade-in, stays opaque in the middle, and fades out", () => {
    expect(slideOpacityAt(0, 4, 0.5, 0.5)).toBeCloseTo(0);
    expect(slideOpacityAt(0.25, 4, 0.5, 0.5)).toBeCloseTo(0.5);
    expect(slideOpacityAt(2.0, 4, 0.5, 0.5)).toBeCloseTo(1);
    expect(slideOpacityAt(3.75, 4, 0.5, 0.5)).toBeCloseTo(0.5);
    expect(slideOpacityAt(4.0, 4, 0.5, 0.5)).toBeCloseTo(0);
  });

  it("clamps overly long fades to half the slide duration", () => {
    // 2s slide with 5s fadeIn/fadeOut clamps each fade to 1s, reaching 1.0 at midpoint.
    expect(slideOpacityAt(1.0, 2, 5, 5)).toBeCloseTo(1);
    expect(slideOpacityAt(0.5, 2, 5, 5)).toBeCloseTo(0.5);
  });
});

describe("kenBurnsScaleAt", () => {
  it("scales linearly from 1.00 to 1.08 when enabled and stays 1.00 when disabled", () => {
    expect(kenBurnsScaleAt(2, 4, false)).toBe(1);
    expect(kenBurnsScaleAt(0, 4, true)).toBeCloseTo(1.0);
    expect(kenBurnsScaleAt(2, 4, true)).toBeCloseTo(1.04);
    expect(kenBurnsScaleAt(4, 4, true)).toBeCloseTo(1.08);
  });
});

describe("shouldBlurVertical", () => {
  const settingsOn = { width: 3840, height: 2160, blurVerticalBackground: true };
  const settingsOff = { width: 3840, height: 2160, blurVerticalBackground: false };

  it("activates for portrait and square media when enabled", () => {
    expect(shouldBlurVertical({ width: 1080, height: 1920 }, settingsOn)).toBe(true);
    expect(shouldBlurVertical({ width: 1080, height: 1080 }, settingsOn)).toBe(true);
    expect(shouldBlurVertical({ width: 3840, height: 2160 }, settingsOn)).toBe(false);
    expect(shouldBlurVertical({ width: 1080, height: 1920 }, settingsOff)).toBe(false);
  });
});

describe("media extension filters", () => {
  it("recognises all supported photo and video formats", () => {
    for (const ext of ["jpg", "JPG", "jpeg", "png", "webp", "bmp", "heic", "HEIC"]) {
      expect(isImageFile(`trip.${ext}`)).toBe(true);
      expect(isMediaFile(`trip.${ext}`)).toBe(true);
      expect(isVideoFile(`trip.${ext}`)).toBe(false);
    }
    expect(isVideoFile("clip.mp4")).toBe(true);
    expect(isMediaFile("clip.mp4")).toBe(true);
    expect(isImageFile("clip.mp4")).toBe(false);
    expect(isMediaFile("notes.txt")).toBe(false);
  });
});
