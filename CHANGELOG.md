# Changelog

## 0.3.0

**Installers, cross-platform macOS/VideoToolbox support, in-app updates, and chunked 4K speedups.**

### Added

- **Polished Windows NSIS installer & `.hveproj` file association**: Desktop and
  Start Menu shortcuts, clean per-user install mode, refreshed Neon Studio app
  icon across Windows (`.ico`) and macOS (`.icns`), and `.hveproj` double-click
  and drag-and-drop project opening on launch.
- **macOS `.dmg` & Apple VideoToolbox support**: Added `dmg` bundle configuration,
  `tools/fetch-ffmpeg.sh` to bundle Apple Silicon / Intel macOS `ffmpeg` and
  `ffprobe` sidecars, a cross-platform GitHub Actions release matrix
  (`windows-latest` + `macos-latest`), and hardware-accelerated
  `h264_videotoolbox` / `hevc_videotoolbox` encoding (plus VideoToolbox proxy
  generation) with `hvc1` tagging for native QuickTime/iOS playback.
- **Automatic in-app updates**: Background startup check and header *Updates*
  button backed by the Tauri v2 `latest.json` GitHub Releases manifest, paired
  with a Neon Studio *"Update available — Update & Restart"* banner and live
  download progress bar.
- **Drag media from bin to timeline** alongside click-to-append, making clip
  ordering faster for large holiday cards.
- **Speed / quality export presets**: *Fast*, *Balanced* (default), and
  *High quality* presets tuned for NVENC, VideoToolbox, and CPU fallback.
- **Reproducible 4K & VFR validation harness (`tools/bench-4k.ps1`)**:
  Validates variable frame rate (VFR), mixed 24/30/60/120 fps timelines, and
  rotated portrait footage end-to-end, and benchmarks 16-clip 4K30 chunked
  exports across all presets.

### Changed

- **4-clip chunked export with 2× GPU concurrency**: Collapses a 16-clip
  timeline from 31 separate jobs down to 4 chunks (run 2 in parallel on GPU)
  plus one `-c:v copy` concat + music pass, cutting 4K export wall-clock time
  dramatically while keeping peak RAM bounded.
- **Neon Studio UI**: Deep dark studio surface, cyan/violet neon accents, GPU
  status badge (`NVENC GPU` / `VideoToolbox GPU` / `CPU Mode`), and refined
  export progress & preset cards.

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
