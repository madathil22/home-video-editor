// Mirrors the serde structs in src-tauri/src/project.rs. The Rust side is
// annotated `#[serde(rename_all = "camelCase")]`, so field names match exactly.

export interface ProjectSettings {
  width: number;
  height: number;
  fps: number;
  normalizeAudio: boolean;
  blurVerticalBackground: boolean;
}

export type MediaKind = "video" | "image";

export interface MediaItem {
  id: string;
  path: string;
  fileName: string;
  kind: MediaKind;
  proxyPath: string | null;
  thumbnailPath: string | null;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  rotation: number;
  videoCodec: string;
  creationTime: string | null;
}

export type ClipRotation = 0 | 90 | 180 | 270;
export type ClipSpeed = 0.5 | 1 | 2 | 4;

export const CLIP_SPEEDS: readonly ClipSpeed[] = [0.5, 1, 2, 4] as const;

export type SlideTheme = "midnight" | "sunset" | "ocean" | "cinema";

export interface SlideConfig {
  title: string;
  subtitle: string;
  theme: SlideTheme;
  fadeIn: number;
  fadeOut: number;
}

export interface Clip {
  id: string;
  mediaId: string;
  inPoint: number;
  outPoint: number;
  muted: boolean;
  /** Per-clip volume gain (0.0 to 2.0, where 1.0 is 100%). */
  volume: number;
  /** Manual clockwise rotation override in degrees. */
  rotation: ClipRotation;
  /** Playback speed preset. */
  speed: ClipSpeed;
  kenBurns?: boolean;
  slide?: SlideConfig | null;
}

/** The transition applied to every boundary by "Apply to all". */
export interface TransitionSpec {
  kind: string;
  duration: number;
  enabled: boolean;
}

/** Sparse deviation at a single boundary, keyed by the clip before it. */
export interface TransitionOverride {
  afterClipId: string;
  kind: string | null;
  duration: number | null;
  enabled: boolean | null;
}

export interface MusicTrack {
  path: string;
  fileName: string;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  startOffset: number;
  duration: number;
  loopToFit: boolean;
  duckMusic: boolean;
}

export interface Project {
  version: number;
  settings: ProjectSettings;
  media: MediaItem[];
  timeline: Clip[];
  defaultTransition: TransitionSpec;
  transitionOverrides: TransitionOverride[];
  music: MusicTrack | null;
}

// --- resolver output (computed in Rust, cached in the store) ---------------

export interface ResolvedTransition {
  kind: string;
  duration: number;
}

export interface ResolvedBoundary {
  index: number;
  afterClipId: string;
  /** null means a hard cut. */
  transition: ResolvedTransition | null;
  requestedDuration: number;
  clamped: boolean;
  demotedToCut: boolean;
}

export interface ResolvedClip {
  clipId: string;
  mediaId: string;
  start: number;
  end: number;
  duration: number;
}

export interface ResolvedTimeline {
  clips: ResolvedClip[];
  boundaries: ResolvedBoundary[];
  totalDuration: number;
  clampedCount: number;
}

// --- capabilities & export -------------------------------------------------

export interface Capabilities {
  ffmpegVersion: string;
  nvencH264: boolean;
  nvencHevc: boolean;
  videotoolboxH264: boolean;
  videotoolboxHevc: boolean;
  bRefMode: boolean;
  nvencError: string | null;
  transitions: string[];
}

export type ExportPreset = "fast" | "balanced" | "quality";

export interface ExportSettings {
  outputPath: string;
  width: number;
  height: number;
  fps: number;
  codec: "h264" | "hevc";
  quality: number;
  bitrateMbps: number;
  audioBitrateKbps: number;
  useNvdec: boolean;
  preset: ExportPreset;
}

export interface ExportPlan {
  totalDuration: number;
  encoder: string;
  hardware: boolean;
  commandPreview: string;
}

export type DiskSpaceSeverity = "ok" | "warning" | "critical";

export interface DriveSpaceInfo {
  label: string;
  path: string;
  availableBytes: number;
  requiredBytes: number;
  severity: DiskSpaceSeverity;
}

export interface DiskSpaceReport {
  estimatedTempBytes: number;
  estimatedOutputBytes: number;
  sameDrive: boolean;
  tempDrive: DriveSpaceInfo;
  outputDrive: DriveSpaceInfo | null;
  overallSeverity: DiskSpaceSeverity;
  message: string | null;
}

export interface ExportProgressEvent {
  fraction: number;
  outTime: number;
  totalDuration: number;
  speed: number;
  fps: number;
  etaSecs: number | null;
}

export interface ExportDoneEvent {
  outputPath: string;
  cancelled: boolean;
}

export interface ProxyResult {
  mediaId: string;
  proxyPath: string;
  thumbnailPath: string;
}

export interface AudioInfo {
  path: string;
  fileName: string;
  duration: number;
}

export interface CacheStats {
  fileCount: number;
  bytes: number;
}

export const emptyProject = (): Project => ({
  version: 1,
  settings: {
    width: 3840,
    height: 2160,
    fps: 30,
    normalizeAudio: false,
    blurVerticalBackground: false,
  },
  media: [],
  timeline: [],
  defaultTransition: { kind: "fade", duration: 1.0, enabled: true },
  transitionOverrides: [],
  music: null,
});

export interface SlideThemeStyle {
  id: SlideTheme;
  label: string;
  gradientCss: string;
  accentHex: string;
  titleHex: string;
  subtitleHex: string;
}

export const SLIDE_THEMES: Record<SlideTheme, SlideThemeStyle> = {
  midnight: {
    id: "midnight",
    label: "Midnight",
    gradientCss: "linear-gradient(135deg, #0b1021 0%, #162447 100%)",
    accentHex: "#22d3ee",
    titleHex: "#ffffff",
    subtitleHex: "#cbd5e1",
  },
  sunset: {
    id: "sunset",
    label: "Sunset",
    gradientCss: "linear-gradient(135deg, #26101e 0%, #4a1d24 100%)",
    accentHex: "#fb923c",
    titleHex: "#ffffff",
    subtitleHex: "#fde68a",
  },
  ocean: {
    id: "ocean",
    label: "Ocean",
    gradientCss: "linear-gradient(135deg, #061b26 0%, #0f3b4c 100%)",
    accentHex: "#2dd4bf",
    titleHex: "#ffffff",
    subtitleHex: "#bae6fd",
  },
  cinema: {
    id: "cinema",
    label: "Cinema",
    gradientCss: "linear-gradient(135deg, #0a0a0d 0%, #1a1a22 100%)",
    accentHex: "#eab308",
    titleHex: "#ffffff",
    subtitleHex: "#d4d4d8",
  },
};

export const SLIDE_THEME_LIST: SlideThemeStyle[] = [
  SLIDE_THEMES.midnight,
  SLIDE_THEMES.sunset,
  SLIDE_THEMES.ocean,
  SLIDE_THEMES.cinema,
];

export const DEFAULT_SLIDE_DURATION = 4.0;
export const DEFAULT_IMAGE_DURATION = 4.0;

/**
 * Transitions surfaced first in the picker. The full runtime-enumerated list
 * from ffmpeg sits behind "more" -- these are the ones that actually suit
 * home video, in the order most people reach for them.
 */
export const CURATED_TRANSITIONS = [
  "fade",
  "fadeblack",
  "dissolve",
  "wipeleft",
  "wiperight",
  "slideleft",
  "slideright",
  "circleopen",
  "smoothleft",
  "smoothright",
] as const;

export const VIDEO_EXTENSIONS = ["mp4", "mov", "mkv", "avi", "m4v", "mts", "m2ts", "webm"];
export const IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "bmp", "heic"];
export const AUDIO_EXTENSIONS = ["mp3", "m4a", "aac", "wav", "flac", "ogg", "opus"];
