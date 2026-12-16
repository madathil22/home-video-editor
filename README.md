# Home Video Editor

A fast, focused desktop video editor (Windows & macOS) for stitching action-cam
and phone clips into a single 4K YouTube upload. It does six things and nothing
else: import, timeline, trim, transitions, background music, and a
GPU-accelerated 4K export.

## The workflow it is built around

```
1. Import all clips     → drop the whole card in at once
2. Trim or delete       → cut clips down, drop the ones that don't make it
3. Apply transitions    → ONE click applies a transition to every boundary
4. Add background music → pick a track, set the level
                        → Export 4K
```

Step 3 is the point. You never place transitions one at a time: pick a
transition and a duration, press **Apply to all**, and every cut gets it. Any
single boundary can then be overridden or turned back into a hard cut.

## How it works

- **Tauri v2** shell — React + TypeScript UI, Rust backend.
- **ffmpeg is the entire media engine**, bundled as a sidecar binary. No native
  decoding code.
- **720p proxies** are generated on import and cached, so scrubbing and preview
  are instant and 4K HEVC never has to play inside the WebView.
- **The project is a JSON document** (`.hveproj`). Nothing is rendered until you
  export.
- **The timeline resolver lives in Rust** and is called over IPC on every edit,
  so the preview and the export filtergraph can never disagree about clip
  positions, clamped transition lengths, or total duration.

### Transitions

Rather than storing a record per boundary, the project holds one
`defaultTransition` plus a sparse list of `transitionOverrides` keyed by the
clip *before* the boundary. "Apply to all" is therefore a single idempotent
field write that survives reordering and deletion without orphaning anything.

Each boundary independently clamps its transition to
`min(clipA, clipB) / 2`, and degrades to a hard cut below 0.2s. A global 1.0s
transition next to a 1.5s clip is silently shortened and visibly marked, rather
than failing.

## Installing

Download the latest installer from the [Releases page](../../releases/latest).
`ffmpeg` and `ffprobe` are bundled in every installer, so there is nothing else
to install.

- **Windows (x64)**: Run `Home Video Editor_<version>_x64-setup.exe`. The NSIS
  installer creates Desktop and Start Menu shortcuts and registers `.hveproj`
  so double-clicking a saved project opens it directly in the app.
  - **Windows SmartScreen note**: Because releases are not yet signed with a
    paid Authenticode certificate, Windows Defender SmartScreen may show
    *"Windows protected your PC"*. Click **More info → Run anyway** to run the
    installer.
- **macOS (Apple Silicon / Intel)**: Open
  `Home Video Editor_<version>_aarch64.dmg` and drag **Home Video Editor** into
  **Applications**.
  - **macOS Gatekeeper note**: Because releases are not yet Apple-notarized,
    macOS may warn that the app is from an unidentified developer on first
    launch. Right-click **Home Video Editor** in Applications and choose
    **Open** (or allow it once under **System Settings → Privacy & Security**).

### Automatic in-app updates

Home Video Editor checks GitHub Releases (`latest.json`) quietly in the
background on launch, and you can also click **Updates** in the top bar at any
time. When a newer version is available, a banner appears with a live progress
bar and an **Update & Restart** button.

#### Maintainer setup for signed updater artifacts

Releases built via `.github/workflows/release.yml` have
`bundle.createUpdaterArtifacts: true` enabled and publish `latest.json` + `.sig`
files automatically when a Tauri signing keypair is configured:

```powershell
# Generate a signing keypair (keep the private key secret — NEVER commit *.key!)
npm run tauri signer generate -- -w ~/.tauri/home-video-editor.key
```

1. Copy the generated **public key** string into `plugins.updater.pubkey` in
   `src-tauri/tauri.conf.json`.
2. Add the **private key** contents as the `TAURI_SIGNING_PRIVATE_KEY` GitHub
   Actions repository secret (and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` if you
   set a passphrase).

To build it yourself, see [Development](#development).

See [CHANGELOG.md](CHANGELOG.md) for what changed between versions.

## Requirements

- **Windows 10/11 x64** (NVIDIA NVENC GPU optional — falls back to `libx264`)
  or **macOS 11+** (Apple Silicon or Intel with Apple **VideoToolbox** hardware
  encoding, falling back to `libx264`)
- Node 18+ and the Rust toolchain (MSVC + VS 2022 C++ Build Tools on Windows,
  Xcode Command Line Tools on macOS)

The `ffmpeg` and `ffprobe` sidecars are **not committed** — they are ~138 MB
each, past GitHub's 100 MB file limit:

- Windows: `.\tools\fetch-ffmpeg.ps1` downloads the pinned Windows build into
  `src-tauri/binaries/`.
- macOS: `./tools/fetch-ffmpeg.sh` (auto-detects Apple Silicon `aarch64` or
  Intel `x86_64`) downloads static macOS VideoToolbox-enabled binaries into
  `src-tauri/binaries/`.

Windows sidecars are **pinned to ffmpeg 8.1.x**. Do not upgrade them without
re-running the NVENC trial encode: ffmpeg 9.0 and master require NVENC API 13.1
(driver ≥ 610.00), and will fail to open `h264_nvenc` on older drivers.

## Development

```powershell
# Windows
npm install
.\tools\fetch-ffmpeg.ps1   # once, to populate src-tauri\binaries
npm run tauri dev          # run the app
npm run typecheck          # TypeScript
npm test                   # Vitest unit tests
cargo test --manifest-path src-tauri\Cargo.toml
npm run tauri build        # produce Windows NSIS installer

# macOS
npm install
./tools/fetch-ffmpeg.sh    # once, to populate src-tauri/binaries
npm run tauri dev
npm run tauri build        # produce macOS .dmg + updater bundle
```

Release builds **must** go through `npm run tauri build`; a plain
`cargo build --release` bakes in the localhost dev URL and the app will come up
blank.

### Inspecting a generated export command

`src-tauri/examples/export_args.rs` prints the exact ffmpeg argument vector a
project would export with, so the filtergraph can be validated against the real
binary without launching the app:

```powershell
cd src-tauri
cargo run --example export_args -- ..\path\to\project.hveproj D:\out.mp4 | Set-Content args.txt
.\binaries\ffmpeg-x86_64-pc-windows-msvc.exe @(Get-Content args.txt)
```

The human-readable timeline duration goes to stderr, so redirecting only stdout
keeps `args.txt` clean enough to splat straight back into ffmpeg.

## Export speed

Export renders the timeline as contiguous **4-clip chunks** (bodies and `xfade`
overlaps joined by the `concat` filter into one NVENC encode per chunk), running
up to **2 chunks in parallel on GPU** (sequential on CPU fallback), and stitches
them with the concat demuxer (`-c:v copy`) while laying background music over
the top. This is both a **correctness** requirement and a speed optimisation: a
single filtergraph over the whole timeline runs out of memory well before a
realistic project. See `src-tauri/src/ffmpeg/segmented.rs` and
`src-tauri/src/ffmpeg/export.rs`.

Two separate bugs killed the original single-graph exporter, both only visible
at realistic scale:

1. **`could not start ffmpeg: The filename or extension is too long`.** Windows
   caps a command line at 32,767 characters and the filtergraph alone blows
   past it — 28,640 characters at 60 clips, 38,138 at 80. Fixed by writing the
   graph to a file and passing `-/filter_complex <path>`.
2. **`Cannot allocate memory` (-12).** One input per clip with every clip's PTS
   reset to zero makes ffmpeg decode them all concurrently and buffer frames
   for clips whose `xfade` is not ready yet. Confirmed failing at **16 clips at
   4K** and **80 clips at 720p**.

An earlier benchmark here concluded segmented export was not worth building. It
used three clips, never reached either failure, and was wrong.

### Measured on a GTX 1660 (driver 610.88, FFmpeg 8.1.4), 16 clips at 4K30, 65 s of output

#### Historical architecture comparison

| Approach | Wall clock | Peak RAM | Notes |
|---|---|---|---|
| Segmented, one job per segment (v0.2.0) | 98 s | low | 31 jobs + concat |
| Same, 4 segments batched per ffmpeg process | 98 s | low | no gain at all |
| Same, 8 segments batched per process | — | — | fails with -12 |
| Two segment jobs in parallel | ~75 s | low | 8 segments: 23.7 s → 17.6 s |
| One graph, whole timeline, concat filter | 66 s | 9.2 GB | writes the MP4 directly |
| One graph, one input per clip + `split` | 54 s | 9.5 GB | fewest decodes |
| Chunked graph, 4 clips per chunk (1× baseline) | 71 s | 4.3 GB | 4 jobs + concat (v0.2 prototype) |
| Chunked graph, 8 clips per chunk | 67 s | 6.1 GB | 2 jobs + concat |

#### v0.3.0 chunked export presets (`tools/bench-4k.ps1`, 4-clip chunks + concat)

| Preset | Concurrency | Wall clock | Peak RAM | Output size | Speed |
|---|---|---|---|---|---|
| **Balanced** *(default)* | **2× GPU** | **64.6 s** | **8.2 GB** | 434 MB | **1.01×** |
| High quality (`p6 HQ`) | 2× GPU | 78.3 s | 8.1 GB | 433 MB | 0.83× |
| Fast (`p4`) | 2× GPU | 83.5 s | 7.5 GB | 425 MB | 0.78× |
| Balanced *(sequential)* | 1× GPU | 93.1 s | 4.3 GB | 434 MB | 0.70× |

*Note: running 2 chunks in parallel cuts Balanced 4K export time by **30.5%**
(93.1 s → 64.6 s, achieving >1.0× realtime on a GTX 1660) at ~2× per-chunk RAM
(~4.3 GB × 2). End-to-end VFR + mixed 60/120 fps + 90°-rotated portrait
validation (`tools/bench-4k.ps1`) also passes cleanly (`3840×2160 @ 30 fps`,
exact 13.0 s output in 20.5 s wall / 3.35 GB peak RAM).*

What this says:

- **Batching several segments into one process is worthless.** The fixed cost
  per segment is the NVENC session, not the process, so sharing a process saves
  nothing — and eight 4K outputs at once runs the GPU out of memory. Tried,
  measured, removed.
- **Memory scales with the number of pieces in a graph**, roughly 300–400 MB per
  piece at 4K. That is why a whole-timeline graph cannot work, and why a graph
  over a handful of clips can.
- **Encoder flags cost more than anything else.** For a 4-second 4K body:
  1.0 s decode, 0.8 s NVENC, and **1.2 s for `-preset p6 -tune hq` plus
  lookahead, spatial/temporal AQ and B-frame refs**. Dropping to `-preset p4`
  is ~40% faster at the same output size.

### Speed / quality presets

The Export dialog exposes three presets (defaulting to **Balanced**):

- **Fast** — NVENC `-preset p4` without lookahead/AQ overhead, VideoToolbox `-prio_speed 1`, or `veryfast` on CPU.
- **Balanced** *(default)* — NVENC `-preset p4 -tune hq` with lookahead and AQ, VideoToolbox balanced (`-prio_speed 0`), or `fast` on CPU.
- **High quality** — NVENC `-preset p6 -tune hq` with lookahead and AQ, VideoToolbox lookahead (`-frames_before 1 -frames_after 1`), or `medium` on CPU.

### Reproducing validation & 4K benchmarks

Run `.\tools\bench-4k.ps1` to validate variable frame rate (VFR), mixed
60/120 fps timelines, and 90°-rotated portrait clips end-to-end, and to
benchmark 16-clip 4K30 chunked exports across all presets on your machine's
bundled FFmpeg and GPU.

The earlier prototype scripts remain in `tools/prototypes/` (`mkconcat.cjs`,
`mkconcat2.cjs`, `mkchunk.cjs`) for reference.

## Keyboard

| Key | Action |
|---|---|
| `Space` | Play / pause |
| `←` `→` | Step one frame (hold `Shift` for one second) |
| `Home` / `End` | Jump to start / end |
| `Del` | Delete the selected clips and close the gap |
| `Ctrl+A` | Select all clips |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / redo |
| `Ctrl+S` / `Ctrl+Shift+S` | Save / save as |
| `Ctrl+O` | Open a project |
| `Ctrl+E` | Export |
| `Ctrl` + scroll | Zoom the timeline |

## Not in this version

Titles and text, colour grading, speed ramping, multiple video tracks,
keyframed effects, and audio ducking. The architecture leaves room for all of
them.

## Licence

Application code is MIT — see [LICENSE](LICENSE). The bundled ffmpeg and
ffprobe binaries are redistributed under the GPL; see
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for the exact build and what
that entails.
