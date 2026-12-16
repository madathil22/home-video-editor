# Home Video Editor — TODO

**Product North Star:** Built for the everyday person making family vacation vlogs and permanent YouTube/Facebook memories — fast, obvious, zero video-engineering jargon.

---

## 0. Fix First (Bugs & Safety)

- [ ] **Timeline playhead drag-scrubbing broken**:
  - Unable to click-and-drag the playhead scrubber along the timeline ruler/track to scrub forward or backward (forcing repeated clicks on transport step-back/rewind buttons).
  - Fix in `src/components/Timeline/Timeline.tsx`: support `mousemove` scrubbing after `mousedown` on the ruler/playhead head (and make the playhead diamond handle interactive instead of `pointer-events-none`), pausing playback smoothly while dragging.
- [ ] **Auto-save recovery, unsaved-changes prompt & Recent Projects**:
  - Periodically auto-save recovery state so an hour of trimming is never lost on a crash/accidental close, prompt before closing with unsaved edits, and list Recent Projects on startup/Open.
- [ ] **Pre-export disk space check**:
  - Verify sufficient free space on both the temp workdir drive (uncompressed PCM chunk intermediates) and destination drive before starting a long 4K export.

## 1. Installer, Auto-Updates & `v0.3.0` Release

- [ ] **Polished one-click Windows Installer (NSIS)**:
  - Builds on the existing `nsis` bundle in `src-tauri/tauri.conf.json` and `.github/workflows/release.yml` (`Home Video Editor_<version>_x64-setup.exe` with `ffmpeg`/`ffprobe` bundled — zero manual setup).
  - Add Desktop & Start Menu shortcuts, `.hveproj` file association (double-click a saved project to open the app), updated Neon Studio app icon, and SmartScreen notes (plus optional Authenticode signing later).
- [ ] **macOS Installer (`.dmg`) & Apple VideoToolbox support**:
  - Enable `dmg` bundle target + `.icns` icon in `src-tauri/tauri.conf.json` and add a `macos-latest` build job in `.github/workflows/release.yml` (Apple Silicon `aarch64-apple-darwin`, optionally universal) producing `.dmg` + `.app.tar.gz`/`.sig` updater artifacts.
  - Add `tools/fetch-ffmpeg.sh` to download and bundle macOS `ffmpeg`/`ffprobe` sidecars into `src-tauri/binaries/`.
  - Add Apple **VideoToolbox** hardware encoding (`h264_videotoolbox` / `hevc_videotoolbox`) in `src-tauri/src/ffmpeg/caps.rs` and `filtergraph.rs` so Mac exports are hardware-accelerated instead of CPU-bound.
  - Include Gatekeeper open instructions (and optional Apple Developer ID signing + notarization later).
- [ ] **Electron-style automatic in-app updates from GitHub Releases**:
  - Supported natively in Tauri v2 via `tauri-plugin-updater` + `tauri-plugin-process` (downloads in the background, verifies cryptographic signature, silently updates NSIS install, and relaunches).
  - Generate Tauri signing keypair (`TAURI_SIGNING_PRIVATE_KEY` in GitHub Secrets, public key in `src-tauri/tauri.conf.json`), set `bundle.createUpdaterArtifacts: true`, and configure `.github/workflows/release.yml` to publish `latest.json` + `.sig` on every `v*` tag.
  - Add background startup check + *"Check for updates"* menu/button with a friendly *"Update & Restart"* banner and download progress bar.
- [ ] **Bump version & cut `v0.3.0` release**:
  - Update version to `0.3.0` in `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`.
  - Update `CHANGELOG.md` for `0.3.0` (drag media from bin to timeline, 4-clip chunked export + 2× GPU concurrency, Fast/Balanced/High quality presets, Neon Studio UI).
  - Tag `v0.3.0` and push to trigger `.github/workflows/release.yml` Windows installer build.
- [ ] **Validate against real DJI Action cam + phone footage**:
  - Test variable frame rate (VFR), mixed frame rates (e.g., 30/60/120 fps), portrait rotation metadata, and 10–15 minute 4K timelines end-to-end.
- [ ] **Benchmark real 4K chunked exports**:
  - Measure wall-clock time and peak RAM on a 16+ clip 4K project across `Fast`, `Balanced`, and `High quality` presets with 2× GPU concurrency, and update the benchmark table in `README.md`.

## 2. Essential Vacation Vlog Features (High Impact, Zero Jargon)

- [ ] **Split clip on the timeline (razor cut at playhead)**:
  - Drag a long video onto the timeline, scrub to a timestamp, and split it into two independent clips (`[inPoint, splitSrcTime]` and `[splitSrcTime, outPoint]` with a fresh UUID) in one undoable commit so unwanted sections can be selected and deleted (`Del`).
  - Trigger via `S` keyboard shortcut and a Split button in the Timeline toolbar / `ClipInspector`.
  - Migrate any trailing `transitionOverrides` entry (`afterClipId`) from the original clip to the right-hand clip so downstream transitions stay intact.
- [ ] **Random / varied transitions between clips**:
  - Add a button right next to **Apply to all** in `src/components/TransitionBar.tsx` (e.g., **Randomize all** / **Vary transitions**).
  - Assigns a different transition to each boundary (avoiding back-to-back repeats) via `transitionOverrides` in a single undoable commit, using the current duration slider and active transition pool (curated vs. `all`).
- [ ] **Title, Chapter & Ending slides**:
  - Configurable intro title screen, mid-video chapter/day divider cards (e.g., *"Day 2 — Yellowstone"*), and ending card/credits (title, subtitle, duration, background style, fade-in/out) rendered into the timeline and export pipeline.
- [ ] **Import photos into the timeline**:
  - Support JPG/PNG/HEIC still photos alongside video clips (default ~4s duration, editable like any clip, with optional subtle Ken Burns slow zoom).
- [ ] **One-click "Sort clips by date recorded"**:
  - Button in `MediaBin` to sort imported clips chronologically using `creationTime` so mixed iPhone, Android, and DJI Action cam files automatically line up in trip order.
- [ ] **Blurred background fill for vertical phone clips**:
  - Project-level toggle to fill sidebars of vertical 9:16 phone footage with a soft blurred, zoomed copy of the video instead of harsh black bars on 16:9 YouTube/TV exports.
- [ ] **YouTube / Facebook export targets & estimated file size**:
  - Friendly one-click presets at the top of `ExportDialog` (*YouTube 4K Permanent Archive*, *YouTube 1080p*, *Facebook / Family Share*) with an estimated output file size (`~X.X GB`), plus remembering the user's last export settings and folder.

## 3. Audio & Everyday Polish

- [ ] **Per-clip volume slider + one-click "Even out audio"**:
  - Adjust volume per clip (not just mute/unmute) and add an optional loudness/auto-level toggle so quiet conversations and loud wind/waterfalls balance smoothly.
- [ ] **Audio ducking**:
  - Automatically lower background music underneath clips that have active unmuted speech/audio.
- [ ] **Manual 90° rotate button per clip**:
  - Quick rotate button in `ClipInspector` for occasional phone/action-cam clips with missing or wrong rotation metadata.
- [ ] **Simple clip speed selector (`0.5×` slow-mo, `1×`, `2×`, `4×` timelapse)**:
  - Easy preset speed dropdown per clip (great for scenic drives or action moments without complex keyframe curves).
- [ ] **Save cover / thumbnail image from preview frame**:
  - One-click *"Save frame as cover image"* button in the preview player for YouTube/Facebook thumbnails.
- [ ] **Visible undo / redo history**:
  - History popover listing recent edits so users can inspect and jump back multiple steps.
- [ ] **Keyboard shortcuts cheat sheet (`?`)**:
  - Quick modal listing playback, split, trim, undo, and export shortcuts.

## 4. Nice-to-Have / Later

- [ ] **Simple text captions / lower-thirds on clips** (e.g., location/date labels)
- [ ] **One-click "Auto Enhance" / simple brightness & warmth slider**
- [ ] **Real audio waveform peaks for `MusicStrip`** (extracted in Rust via `ffmpeg`/`ffprobe`)
- [ ] **Multiple video tracks / picture-in-picture**

## 5. Repo Housekeeping

- [ ] **Ratify `.specify/memory/constitution.md`**:
  - Replace the Spec-Kit placeholder template with the project's Average-Joe-first engineering principles.
- [ ] **Clean up merged branch**:
  - Delete local `002-chunked-export-presets` (`git branch -d 002-chunked-export-presets`) once no longer needed.
