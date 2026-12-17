# Home Video Editor

Turn a memory card full of vacation clips and photos into a polished 4K movie for YouTube, Facebook, or family archives — fast, obvious, and zero video-engineering jargon. Available for **Windows** and **macOS**.

---

## Download & Install

Grab the latest installer from the **[Releases page](../../releases/latest)**. Everything you need (`ffmpeg` and `ffprobe`) is already built in — there is nothing extra to download or set up.

### Windows (Windows 10 / 11, 64-bit)

1. Download **`Home Video Editor_<version>_x64-setup.exe`** from [Releases](../../releases/latest) and run it.
2. The installer creates Desktop and Start Menu shortcuts and registers `.hveproj` project files so you can double-click a saved project to open it.
   > **SmartScreen notice:** Because builds are not yet signed with a paid Windows certificate, Windows Defender SmartScreen may show *"Windows protected your PC"*. Click **More info → Run anyway** to run the installer.

### macOS (Apple Silicon, macOS 11+)

1. Download **`Home Video Editor_<version>_aarch64.dmg`** from [Releases](../../releases/latest).
2. Open the `.dmg` and drag **Home Video Editor** into **Applications**.
   > **Gatekeeper notice:** Because builds are not yet Apple-notarized, macOS may warn that the app is from an unidentified developer on first launch. Right-click **Home Video Editor** in **Applications** and choose **Open** (or click **Open Anyway** under **System Settings → Privacy & Security**).

### Automatic Updates

Home Video Editor checks GitHub Releases quietly when you open it, and you can click **Updates** in the top bar anytime. When a newer release is ready, an **Update available — Update & Restart** banner appears with a live download progress bar.

---

## How to Use It (Start to Finish)

```
1. Import clips & photos → drag files straight into the window (or click Add files)
2. Cut & arrange        → drag onto the timeline, trim ends, Split (S), Delete unwanted parts
3. Add slides & fades   → insert Title/Chapter/Ending cards and click Apply to all or Randomize
4. Tune audio & look    → adjust volume, turn on Even out audio / Duck music / Blur vertical clips
5. Export 4K movie      → pick YouTube 4K, YouTube 1080p, or Facebook / Family Share
```

### 1. Import Videos & Photos

- Drag video clips (`.mp4`, `.mov`, `.mkv`, etc.), still photos (`.jpg`, `.png`, `.heic`), or background music right into the window, or use **Add files** in the Media Bin.
- **Mixed camera cards? Click `Date`**: Automatically sorts all imported clips in chronological shooting order using their recording timestamp (`creationTime`), so iPhone, Android, and DJI Action cam footage line up cleanly.
- Smooth 720p editing previews are created automatically in the background so even 4K footage scrubs smoothly.

### 2. Build & Trim Your Timeline

- **Add to timeline**: Drag clips from the Media Bin onto the timeline track (or click/select to append), and drag clips along the track to reorder them.
- **Scrub freely**: Click or drag anywhere along the timeline ruler or playhead handle to scrub smoothly through your movie.
- **Trim ends**: Drag the left or right edge of any clip to trim off shaky starts and endings.
- **Split & cut out mistakes (`S`)**: Park the playhead where you want a cut and press **`S`** (or click **Split** in the timeline toolbar or Clip Inspector), then select the unwanted section and press **`Del`** to remove it and close the gap.

### 3. Add Title Screens, Chapter Cards & Photos

- Click **Add Slide** to insert a **Title Screen** (start), **Chapter Divider** (at the playhead, e.g. *"Day 2 — Yellowstone"*), or **Ending Credits** card.
- Customize the title, subtitle, duration, fade-in/fade-out, and theme (*Midnight*, *Sunset*, *Ocean*, *Cinema*).
- Still photos default to 4 seconds (drag or type any duration) and include an optional **Ken Burns slow zoom (`1.0× → 1.08×`)** toggle in the Clip Inspector.

### 4. Transitions in One Click

- Pick a transition style and duration in the Transition Bar, then click **Apply to all** to smoothly connect every cut in one click.
- Want variety without picking transitions manually? Click **Randomize** right next to **Apply to all** to assign varied, non-repeating transitions across every boundary.
- Click any individual boundary marker between two clips to override just that transition or switch it back to a hard cut.

### 5. Polish Video & Audio

- **Fix sideways or upside-down clips**: Select any video or photo and click **Rotate 90°** in the right-hand Inspector.
- **Slow-mo & timelapse**: Choose **`0.5×`**, **`1×`**, **`2×`**, or **`4×`** in the Clip Inspector.
- **Fix black bars on vertical phone clips**: Enable **Blur background on vertical clips** (in the Project Inspector or Export dialog) to fill black sidebars on portrait footage with a soft blurred, zoomed backdrop.
- **Per-clip volume & Even out audio**: Adjust any clip's volume (`0%–200%`), mute noisy clips, or enable **Even out audio** so quiet voices and loud wind/waterfalls play at a comfortable, consistent level.
- **Background music & automatic ducking**: Drop an audio file onto the window (or use Music Inspector) to set volume, fade-in/fade-out, offset, or looping, and turn on **Duck under clip audio** so music dips gently whenever people are talking.

### 6. Grab a Cover Thumbnail & Export

- **Save a YouTube/Facebook thumbnail**: Park the playhead on your favorite frame and click **Save cover** at the bottom-right of the preview pane to export a crisp PNG or JPEG still image.
- **Export your final video (`Ctrl+E`)**: Choose a quick preset at the top of the Export dialog:
  - **YouTube 4K (Archive)** (`4K · 45 Mb/s`)
  - **YouTube 1080p** (`1080p · 14 Mb/s`)
  - **Facebook / Family Share** (`1080p · 8 Mb/s`)
- Check the live **Estimated size** and automatic **Disk space check** before starting, and save `.hveproj` project files anytime (`Ctrl+S`) so you can re-open or double-click them later.

---

## Built-In Safety Nets & Shortcuts

- **Auto-save recovery**: Edits are auto-saved in the background; if the app ever closes unexpectedly, a **Restore session** banner offers to bring your timeline back on next launch.
- **Unsaved-changes prompt**: Warns before closing or opening another project with unsaved edits.
- **Recent Projects menu & History popover**: Jump back to recent `.hveproj` files or inspect and undo multiple steps at once via the History button.
- **Keyboard shortcuts cheat sheet**: Press **`?`** anywhere in the app.

| Key | Action |
|---|---|
| `Space` | Play / Pause preview |
| `←` `→` | Step one frame (`Shift` + `←` `→` jumps 1 second) |
| `Home` / `End` | Jump to start / end of timeline |
| `S` | Split clip at playhead |
| `Del` / `Backspace` | Delete selected clip(s) and close the gap |
| `Ctrl+A` | Select all clips |
| `Ctrl+Z` / `Ctrl+Shift+Z` (`Ctrl+Y`) | Undo / Redo |
| `Ctrl+O` | Open project |
| `Ctrl+S` / `Ctrl+Shift+S` | Save / Save as |
| `Ctrl+E` | Export video |
| `Ctrl` + scroll | Zoom timeline in / out |
| `Esc` | Clear selection / close dialog |
| `?` | Show / hide Keyboard Shortcuts cheat sheet |

---

## Coming Later

Planned for future updates:

- Simple text captions / lower-thirds on clips (e.g., location and date labels)
- One-click **Auto Enhance** brightness & warmth slider
- Real audio waveform peaks on the music track strip
- Multiple video tracks / picture-in-picture

---

## For the Nerds (Architecture, Building & Benchmarks)

Everything below covers internal architecture, building from source, updater signing, and 4K export benchmarks.

### Architecture Overview

- **Tauri v2** desktop shell — React + TypeScript + Tailwind frontend, Rust backend.
- **`ffmpeg` / `ffprobe` sidecar binaries** power probing, proxy generation, cover frame capture, and export (`src-tauri/src/ffmpeg/`).
- **720p cached proxies** (`src-tauri/src/ffmpeg/proxy.rs`) keep timeline scrubbing responsive without decoding 4K HEVC inside the WebView.
- **Non-destructive `.hveproj` JSON** project files (`src-tauri/src/project.rs`) with backward-compatible `#[serde(default)]` fields.
- **Authoritative Rust timeline resolver** (`resolve_timeline`) runs over IPC on every edit so the React preview and FFmpeg export filtergraph agree on offsets, transition clamping, and total duration.
- **Sparse transitions**: `defaultTransition` + sparse `transitionOverrides` keyed by `afterClipId`. Each boundary independently clamps to `min(clipA, clipB) / 2` and demotes below `0.2s` to a hard cut.

### 4K Chunked Export Pipeline & Benchmarks

Export renders the timeline in contiguous **4-clip chunks** (concatenating normalized clip bodies and `xfade` overlaps into one hardware/software encode per chunk, running **2 chunks concurrently on GPU** and sequentially on CPU), then joins chunks with the concat demuxer (`-c:v copy`) while running audio normalization (`loudnorm=I=-16:TP=-1.5:LRA=11`) and background music mixing/ducking (`sidechaincompress`). See `src-tauri/src/ffmpeg/segmented.rs`, `src-tauri/src/ffmpeg/filtergraph.rs`, and `src-tauri/src/ffmpeg/export.rs`.

Single-graph whole-timeline export failed at realistic vacation scale for two reasons:

1. **Windows 32,767-character command line cap** (`The filename or extension is too long`): fixed by writing complex graphs to a file passed via `-/filter_complex <path>`.
2. **`Cannot allocate memory` (`-12`)**: decoding every clip concurrently in a single graph exhausted memory at **16 clips at 4K** and **80 clips at 720p**.

#### Measured on GTX 1660 (driver 610.88, FFmpeg 8.1.4), 16 clips at 4K30 (65 s output)

##### Historical architecture comparison

| Approach | Wall clock | Peak RAM | Notes |
|---|---|---|---|
| Segmented, one job per segment (v0.2.0) | 98 s | low | 31 jobs + concat |
| Same, 4 segments batched per ffmpeg process | 98 s | low | No gain |
| Same, 8 segments batched per process | — | — | Fails with `-12` |
| Two segment jobs in parallel | ~75 s | low | 8 segments: 23.7 s → 17.6 s |
| One graph, whole timeline, concat filter | 66 s | 9.2 GB | Direct MP4 |
| One graph, one input per clip + `split` | 54 s | 9.5 GB | Fewest decodes |
| Chunked graph, 4 clips per chunk (1× baseline) | 71 s | 4.3 GB | 4 jobs + concat (v0.2 prototype) |
| Chunked graph, 8 clips per chunk | 67 s | 6.1 GB | 2 jobs + concat |

##### v0.3.0 chunked export presets (`tools/bench-4k.ps1`, 4-clip chunks + concat)

| Preset | Concurrency | Wall clock | Peak RAM | Output size | Speed |
|---|---|---|---|---|---|
| **Balanced** *(default)* | **2× GPU** | **64.6 s** | **8.2 GB** | 434 MB | **1.01×** |
| High quality (`p6 HQ`) | 2× GPU | 78.3 s | 8.1 GB | 433 MB | 0.83× |
| Fast (`p4`) | 2× GPU | 83.5 s | 7.5 GB | 425 MB | 0.78× |
| Balanced *(sequential)* | 1× GPU | 93.1 s | 4.3 GB | 434 MB | 0.70× |

*Running 2 GPU chunks in parallel cuts Balanced 4K export time by **30.5%** (`93.1 s → 64.6 s`, >1.0× realtime on GTX 1660). End-to-end synthetic VFR + mixed 60/120 fps + 90°-rotated portrait validation in `tools/bench-4k.ps1` passes cleanly (`3840×2160 @ 30 fps`, exact `13.0 s` output in `20.5 s` wall / `3.35 GB` peak RAM).*

#### Encoder Presets

- **Fast** — NVENC `-preset p4` (no lookahead/AQ), VideoToolbox `-prio_speed 1`, or `libx264 -preset veryfast`
- **Balanced** *(default)* — NVENC `-preset p4 -tune hq` with lookahead & AQ, VideoToolbox `-prio_speed 0`, or `libx264 -preset fast`
- **High quality** — NVENC `-preset p6 -tune hq` with lookahead & AQ, VideoToolbox `-prio_speed 0 -frames_before 1 -frames_after 1`, or `libx264 -preset medium`

### Building from Source & Development

**Requirements:**
- **Windows 10/11 x64** (optional NVIDIA NVENC GPU; falls back to `libx264`) or **macOS 11+** (Apple **VideoToolbox** hardware encoding, or `libx264` fallback)
- Node 18+ and Rust toolchain (VS 2022 C++ Build Tools + MSVC on Windows; Xcode Command Line Tools on macOS)

Bundled `ffmpeg` and `ffprobe` sidecars (~138 MB each) are omitted from git. Fetch them once per machine:

```powershell
# Windows (pinned to FFmpeg 8.1.x for NVENC API compatibility)
npm install
.\tools\fetch-ffmpeg.ps1
npm run tauri dev          # Run desktop app in dev mode
npm run typecheck          # TypeScript check
npm test                   # Vitest unit tests
cargo test --manifest-path src-tauri\Cargo.toml
cargo clippy --manifest-path src-tauri\Cargo.toml --all-targets -- -D warnings
npm run tauri build        # Build Windows NSIS installer
```

```bash
# macOS (auto-detects Apple Silicon aarch64 or Intel x86_64)
npm install
./tools/fetch-ffmpeg.sh
npm run tauri dev
npm run tauri build        # Build macOS .dmg
```

> **Windows FFmpeg note:** Do not upgrade Windows sidecars to FFmpeg 9.0/master without re-validating NVENC trial encodes, as newer FFmpeg builds require NVENC API 13.1 (driver ≥ 610.00).
> **Release build note:** Always package via `npm run tauri build`; a bare `cargo build --release` points at the localhost Vite dev URL.

#### Helper Scripts & Filtergraph Inspection

- **Benchmark & VFR validation:** Run `.\tools\bench-4k.ps1` to verify VFR, mixed frame rates, rotated portrait clips, and 4K preset timings against your local bundled FFmpeg.
- **Inspect generated export commands:**
  ```powershell
  cd src-tauri
  cargo run --example export_args -- ..\path\to\project.hveproj D:\out.mp4 | Set-Content args.txt
  .\binaries\ffmpeg-x86_64-pc-windows-msvc.exe @(Get-Content args.txt)
  ```

### Release & Signed Auto-Updater Setup (Maintainers)

`.github/workflows/release.yml` builds **Windows NSIS (`.exe`)** and **macOS Apple Silicon (`.dmg`)** installers automatically whenever a `v*` tag is pushed (or via `workflow_dispatch`):

```powershell
git tag v0.3.0
git push origin v0.3.0
```

To enable cryptographic signing for automatic in-app updates (`.sig` + `latest.json`):

```powershell
# Keep the generated private key secret — NEVER commit *.key files
npm run tauri signer generate -- -w ~/.tauri/home-video-editor.key
```

1. Paste the **public key** string into `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`.
2. Add the **private key** contents as `TAURI_SIGNING_PRIVATE_KEY` in GitHub Repository **Settings → Secrets and variables → Actions** (plus `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` if passphrase-protected).
3. When `TAURI_SIGNING_PRIVATE_KEY` is present in CI, `.github/workflows/release.yml` automatically appends `--config src-tauri/tauri.updater.conf.json` to emit signed updater archives and `latest.json` alongside the installers.

### Licence

Application code is MIT — see [LICENSE](LICENSE). Bundled `ffmpeg` and `ffprobe` binaries are redistributed under the GPL — see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
