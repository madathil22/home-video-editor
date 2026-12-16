import type {
  ClipRotation,
  MediaItem,
  ProjectSettings,
  SlideConfig,
  SlideTheme,
} from "@/types/project";

export type SlidePlacement = "start" | "playhead" | "end";

export interface SlidePreset {
  id: "intro" | "chapter" | "outro";
  label: string;
  description: string;
  placement: SlidePlacement;
  duration: number;
  config: SlideConfig;
}

export const SLIDE_PRESETS: SlidePreset[] = [
  {
    id: "intro",
    label: "Title Screen",
    description: "Opening title card at the start",
    placement: "start",
    duration: 4.0,
    config: {
      title: "Summer Vacation 2026",
      subtitle: "Family Memories",
      theme: "midnight",
      fadeIn: 0.6,
      fadeOut: 0.6,
    },
  },
  {
    id: "chapter",
    label: "Chapter Divider",
    description: "Day or location card at playhead",
    placement: "playhead",
    duration: 3.5,
    config: {
      title: "Day 2 — Yellowstone",
      subtitle: "Old Faithful & Grand Prismatic",
      theme: "ocean",
      fadeIn: 0.5,
      fadeOut: 0.5,
    },
  },
  {
    id: "outro",
    label: "Ending Credits",
    description: "Closing card at the end",
    placement: "end",
    duration: 5.0,
    config: {
      title: "Thanks for Watching",
      subtitle: "Filmed with Love",
      theme: "cinema",
      fadeIn: 0.6,
      fadeOut: 0.8,
    },
  },
];

/**
 * Compute slide opacity (0..1) from its fade-in and fade-out durations,
 * matching the Rust `slide_video_chain` fade clamping.
 */
export function slideOpacityAt(
  localTime: number,
  duration: number,
  fadeIn: number,
  fadeOut: number
): number {
  if (duration <= 0) return 1;
  const t = Math.max(0, Math.min(duration, localTime));
  const maxFade = duration / 2;
  const fi = Math.max(0, Math.min(maxFade, fadeIn));
  const fo = Math.max(0, Math.min(maxFade, fadeOut));

  let opacity = 1;
  if (fi > 0.01 && t < fi) {
    opacity = Math.min(opacity, t / fi);
  }
  if (fo > 0.01 && duration - t < fo) {
    opacity = Math.min(opacity, (duration - t) / fo);
  }
  return Math.max(0, Math.min(1, opacity));
}

/**
 * Compute smooth Ken Burns zoom scale (1.0 -> 1.08) across a photo clip's
 * duration, matching the FFmpeg `zoompan` expression.
 */
export function kenBurnsScaleAt(localTime: number, duration: number, enabled: boolean): number {
  if (!enabled || duration <= 0) return 1;
  const p = Math.max(0, Math.min(1, localTime / duration));
  return 1 + 0.08 * p;
}

/**
 * Mirrors Rust `should_blur_background`: activates when the project toggle is
 * enabled and the media's display aspect ratio is noticeably narrower than the
 * output canvas (e.g., 9:16 portrait or 1:1 square inside 16:9).
 */
export function shouldBlurVertical(
  media: Pick<MediaItem, "width" | "height"> | undefined,
  settings: Pick<ProjectSettings, "width" | "height" | "blurVerticalBackground">,
  clipRotation: ClipRotation = 0
): boolean {
  if (!settings.blurVerticalBackground) return false;
  if (!media || media.width <= 0 || media.height <= 0) return false;
  if (settings.width <= 0 || settings.height <= 0) return false;
  const swapped = clipRotation === 90 || clipRotation === 270;
  const w = swapped ? media.height : media.width;
  const h = swapped ? media.width : media.height;
  const srcAr = w / h;
  const dstAr = settings.width / settings.height;
  return srcAr < dstAr - 0.05;
}

export function normalizeSlideTheme(theme: string | undefined): SlideTheme {
  if (theme === "midnight" || theme === "sunset" || theme === "ocean" || theme === "cinema") {
    return theme;
  }
  return "midnight";
}
