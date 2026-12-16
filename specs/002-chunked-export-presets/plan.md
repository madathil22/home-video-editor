# Implementation Plan: Chunked Export & Speed/Quality Presets

**Branch**: `002-chunked-export-presets` | **Date**: 2026-12-15 | **Spec**: [spec.md](spec.md)

## Summary

Replace the per-segment (one job per body/transition) export pipeline with a 4-clip chunked filtergraph exporter ported from `tools/prototypes/mkchunk.cjs`, add 2x concurrent chunk execution on GPU (with monotonic progress aggregation and multi-child cancellation), and expose a 3-tier speed/quality preset (`Fast`, `Balanced`, `High Quality`, default `Balanced`) in both Rust and the React Export dialog.

## Technical Context

**Language/Version**: Rust (edition 2021, MSRV 1.77.2) backend in `src-tauri/`; TypeScript 5.7 + React 18.3 frontend in `src/`.

**Primary Dependencies**: Tauri v2, `tauri-plugin-shell`, `tokio` (`sync`, `time`, `macros`), `parking_lot`, `serde`, `anyhow`; Vitest on frontend. **No new Cargo or npm dependencies required.**

**Storage**: `.hveproj` project schema is unchanged. `ExportSettings` gains `preset` with `#[serde(default)]` for backwards compatibility.

**Testing**: `cargo test` for Rust unit tests (presets, chunk planning, chunk filtergraph generation, progress aggregation, multi-child state); `cargo clippy --all-targets -- -D warnings`; `npm run typecheck` and `npm test` on the frontend.

**Target Platform**: Windows 10/11 x64 desktop (NVIDIA NVENC + CPU fallback).

**Performance Goals**:
- ~30% faster wall-clock time from 4-clip chunking at bounded peak RAM (~4.3 GB/chunk at 4K).
- Additional ~25% speedup from 2x concurrent chunk execution on GPU.
- Up to ~40% faster encode via `Fast` (`p4`) or balanced speedup via `Balanced` (`p4` + HQ) compared to `High Quality` (`p6`).

## Constitution Check

`.specify/memory/constitution.md` is still the unfilled template, so there are no ratified gates. Result: **PASS (no constraints)**.

## Project Structure

### Documentation (this feature)

```text
specs/002-chunked-export-presets/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── contracts/
│   └── export-contract.md
├── quickstart.md
└── tasks.md
```

### Source Code (files touched)

```text
src-tauri/
├── src/
│   ├── commands.rs              # Switch plan_export & start_export to chunked pipeline + concurrency
│   └── ffmpeg/
│       ├── filtergraph.rs       # Add ExportPreset enum, wire into ExportSettings & video_encoder_args
│       ├── segmented.rs         # Add ExportChunk, plan_chunks, chunk_args (port of mkchunk.cjs)
│       └── export.rs            # Multi-child ExportState, ProgressTracker, 2x concurrent chunk runner
└── examples/
    └── export_args.rs           # Update dev CLI to emit chunked export commands & accept --preset
src/
├── types/
│   └── project.ts               # Add ExportPreset type & preset field on ExportSettings
└── components/
    └── ExportDialog.tsx         # Add Speed / Quality preset selector (default Balanced)
README.md                        # Update "Export speed" section once built
```

**Structure Decision**: Keep the chunked planner and builder inside `src-tauri/src/ffmpeg/segmented.rs` (keeping `concat_args` and `concat_list` alongside it, and preserving or replacing segment helpers cleanly without dead code) so the module layout stays compact and clippy-clean.

## Complexity Tracking

No new dependencies. `ExportState` wraps an `Arc<ExportStateInner>` so `tauri::async_runtime::spawn` workers can register/unregister child handles and check cancellation safely without unsafe code.
