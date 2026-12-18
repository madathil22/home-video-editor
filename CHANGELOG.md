# Changelog

## 0.3.2

**Apple HIG UI polish: higher contrast, calmer studio chrome, full keyboard/screen-reader accessibility, and plain-English export labels.**

### Changed & Improved

- **Contrast & calmer visual hierarchy**: Darkened primary action and playhead gradients (`sky-700`/`cyan-800`) to meet WCAG AA contrast, lifted muted secondary copy from `slate-500` to `slate-400`, enlarged `9px` micro-badges to `10px+`, removed distracting button shimmer animations, and toned down heavy blur/glow chrome.
- **Keyboard & assistive accessibility**: Added global `:focus-visible` focus rings, keyboard scrubbing (`Arrow` / `Shift+Arrow` / `Home` / `End`) on the timeline playhead, `role="dialog"` / `aria-modal` / `Escape` dismissal across modals, `aria-label`s on icon-only transport/bin/timeline controls, and CSS media queries for `prefers-reduced-motion`, `prefers-reduced-transparency`, and `prefers-contrast`.
- **Everyday usability & plain-English copy**: Error toasts now stay visible as `role="alert"` banners with a manual dismiss button; widened clip trim handles (`w-4`) and mute hit targets; tightened side panel widths on smaller screens; replaced jargon like `src` / `NVDEC` / `Software CPU` with plain-English labels in the Inspector and Export dialog.

## 0.3.1

**Windows-only release pipeline and reliable unsigned in-app auto-updates.**

### Fixed

- **Fixed `curl (22) 404` on update checks**: Added an automatic GitHub Releases API fallback (`/repos/.../releases/latest`) in the built-in updater when `latest.json` is unavailable, plus friendly offline/error messaging.
- **Automatic `latest.json` publishing on unsigned releases**: `.github/workflows/release.yml` now generates and uploads `latest.json` alongside `Home Video Editor_*_x64-setup.exe` even when updater signing keys are not configured yet.
- **Windows-only release builds**: Removed the failing `macos-latest` `.dmg` CI job from `.github/workflows/release.yml` and narrowed `bundle.targets` to `["nsis"]` (macOS packaging is deferred).

## 0.3.0

**Neon Studio UI, Windows/macOS installers, Apple VideoToolbox, in-app updates, everyday vlog editing tools, and 4K chunked speedups.**

### Added

- **Neon Studio UI & Usability**:
  - Deep dark studio workspace with cyan/violet neon accents, GPU encoder badge (`NVENC GPU` / `VideoToolbox GPU` / `CPU Mode`), and refined export progress & preset cards.
  - Visible undo/redo **History** popover to inspect recent edits and jump back multiple steps at once.
  - One-press **`?`** Keyboard Shortcuts cheat sheet modal.
- **Vacation Vlog Storytelling (Slides, Photos & Vertical Blur)**:
  - **Title, Chapter & Ending slides** (`Add Slide`): Intro title screens, mid-video chapter/day dividers, and ending credits with 4 themes (*Midnight*, *Sunset*, *Ocean*, *Cinema*), custom subtitles, durations, and fade-in/out.
  - **Photo import & Ken Burns zoom**: Import JPG/PNG/HEIC stills onto the timeline with editable duration and optional subtle `1.0× → 1.08×` Ken Burns slow zoom.
  - **Blurred background fill for vertical phone clips**: Optional project/export toggle to fill portrait sidebars with a soft blurred, zoomed backdrop instead of black bars on 16:9 exports.
- **Faster Timeline Editing**:
  - **Split clip at playhead (`S`)**: Razor-cut clips in one undoable edit (via `S`, the Timeline toolbar **Split** button, or Clip Inspector) while preserving downstream transitions cleanly.
  - **Randomize transitions**: One-click **Randomize** button next to **Apply to all** for varied, non-repeating cuts across the timeline.
  - **Sort clips by date recorded (`Date`)**: Chronologically orders imported iPhone, Android, and action-cam clips using `creationTime`.
  - **Drag media from bin to timeline** alongside click-to-append.
- **Audio, Speed, Rotation & Cover Tools**:
  - **Per-clip volume (`0%–200%`) & "Even out audio"**: Adjust individual clip loudness or apply one-click `loudnorm` leveling on export.
  - **Automatic music ducking**: **Duck under clip audio** sidechain-compresses background music underneath active unmuted speech/clips.
  - **Manual `90°` clip rotation** in Clip Inspector for rotated phone or action-cam footage (reflected in preview, vertical blur, cover capture, and export).
  - **Clip speed presets (`0.5×` / `1×` / `2×` / `4×`)** for slow-mo and timelapse segments.
  - **Save cover image**: Export the current preview frame as a crisp PNG or JPEG thumbnail for YouTube/Facebook.
- **Export UX & Safety Nets**:
  - **YouTube & Facebook export presets** (*YouTube 4K Archive*, *YouTube 1080p*, *Facebook / Family Share*) with live estimated file size and remembered export folder/settings.
  - **Pre-export disk space check**: Verifies free space on both the temp working drive and output drive before starting long 4K exports.
  - **Auto-save crash recovery, unsaved-changes close prompt, & Recent Projects menu**.
- **Installers, macOS VideoToolbox & In-App Updates**:
  - **Windows NSIS installer & `.hveproj` file association**: Desktop & Start Menu shortcuts, per-user install, refreshed Neon Studio icons across `.ico` and `.icns`, and `.hveproj` double-click/drag-and-drop project opening.
  - **macOS `.dmg` & Apple VideoToolbox**: Added `dmg` bundle config, `tools/fetch-ffmpeg.sh`, cross-platform GitHub Actions release matrix (`windows-latest` + `macos-latest`), and `h264_videotoolbox` / `hevc_videotoolbox` encoding & proxies with `hvc1` QuickTime/iOS compatibility.
  - **Automatic in-app updates**: Background launch check and header **Updates** button paired with a live **Update & Restart** banner and progress bar.
  - **Speed / quality export presets** (*Fast*, *Balanced*, *High quality*) and **`tools/bench-4k.ps1`** reproducible VFR/mixed-fps/4K benchmark harness.

### Fixed & Changed

- **Fixed timeline playhead drag-scrubbing**: Click and drag anywhere on the ruler or diamond playhead handle to scrub smoothly while pausing playback cleanly.
- **4-clip chunked export with 2× GPU concurrency**: Collapses a 16-clip timeline from 31 separate jobs down to 4 chunks (run 2 in parallel on GPU) plus one `-c:v copy` concat + music pass, reaching `1.01×` realtime (`64.6 s` for 65 s 4K30 on GTX 1660).

## 0.2.0

**Export now works on real projects.** 0.1.0 could not export anything past a
handful of clips; both failures are fixed.

### Fixed

- **`could not start ffmpeg: The filename or extension is too long`.** Windows
  caps a command line at 32,767 characters and the filtergraph alone exceeded it
  — 28,640 characters at 60 clips, 38,138 at 80. The graph is now written to a
  file and passed as `-/filter_complex <path>`.
- **`Cannot allocate memory` (-12) partway through an export.** Rendering the
  whole timeline as one filtergraph made ffmpeg decode every clip at once and
  buffer frames for clips whose crossfade was not ready yet, so memory grew with
  the length of the timeline. It failed at **16 clips at 4K** and **80 clips at
  720p** — well short of a normal holiday video.

### Changed

- Export is now **segmented**: the timeline is cut into clip bodies and
  transition overlaps, each rendered by its own short ffmpeg job, then joined
  with the concat demuxer in a single pass that copies the video through
  untouched and lays the background music over the top. No job opens more than
  two clips, so peak memory is flat no matter how long the project is.
- Segments are rendered to Matroska with PCM audio. AAC carries a per-file
  encoder delay that would click at every join.
- Export can be cancelled between jobs, not just during one.
- Clip rotation is honoured when working out display dimensions, so portrait
  footage is no longer letterboxed as if it were landscape.

### Known limitations

- A 15-minute 4K export takes roughly 20–25 minutes on a GTX 1660. The
  measurements and the plan to cut that by ~30% are in the README under
  "Export speed".
- Start/end slides, a visible undo history, and in-app updates are not built yet.
- Tested against synthetic 4K footage; not yet validated against real DJI Action
  cam files (variable frame rate and mixed frame rates are handled in code and
  unit tests only).

## 0.1.0

First release: import, timeline, trimming, transitions, background music, and
GPU-accelerated 4K export.
