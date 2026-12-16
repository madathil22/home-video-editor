# Tasks: Chunked Export & Speed/Quality Presets

**Input**: Design documents from `/specs/002-chunked-export-presets/`

**Prerequisites**: spec.md, plan.md, research.md, data-model.md, contracts/export-contract.md

## Phase 1: Speed/Quality Presets (US3 Foundation)

- [X] T001 Add `ExportPreset` (`Fast`, `Balanced` default, `Quality`) to `src-tauri/src/ffmpeg/filtergraph.rs` and add `#[serde(default)] pub preset: ExportPreset` to `ExportSettings`
- [X] T002 Update `video_encoder_args` in `src-tauri/src/ffmpeg/filtergraph.rs` to emit preset-specific flags for NVENC (`p4` fast / `p4` + HQ / `p6` + HQ, with `high`/`main` profile for H.264/HEVC) and software fallback (`veryfast` / `fast` / `medium`)
- [X] T003 Add unit tests in `src-tauri/src/ffmpeg/filtergraph.rs` covering `Fast`, `Balanced`, and `Quality` on NVENC (with/without `b_ref_mode`, H.264 & HEVC), CPU fallback, and serde default deserialization

## Phase 2: Chunked Export Planner & Filtergraph Builder (US1)

- [X] T004 Add `DEFAULT_CHUNK_SIZE = 4`, `ExportChunk`, and `plan_chunks(project, resolved, chunk_size)` in `src-tauri/src/ffmpeg/segmented.rs`, conserving resolved timeline duration and handling hard cuts, clamped transitions, and zero-body clips
- [X] T005 Implement `chunk_args(project, resolved, chunk, caps, settings, output)` in `src-tauri/src/ffmpeg/segmented.rs` returning `BuiltCommand`: direct input seeking (`-ss`/`-t` before `-i`), `use_nvdec`, per-clip `split`/`asplit` only when needed, `yuv420p` bodies vs `yuv444p` transition overlaps, `anullsrc` + `apad` audio normalization, `xfade`/`acrossfade`, `concat` (omitted for single-piece chunks), PCM audio, and `use_filter_script` support
- [X] T006 Add comprehensive unit tests in `src-tauri/src/ffmpeg/segmented.rs` for `plan_chunks` and `chunk_args` (chunk counts, duration conservation, trailing transition extra input vs hard cut, seeking past consumed head on chunk 2+, eaten body omitted, single-clip/single-piece direct map, muted/silent audio, `yuv444p`/`yuv420p`, `use_nvdec`, `use_filter_script`, Windows command-line budget)

## Phase 3: Concurrent GPU Chunk Runner & Commands (US2)

- [X] T007 Refactor `ExportState` in `src-tauri/src/ffmpeg/export.rs` to wrap `Arc<ExportStateInner>` tracking multiple concurrent `CommandChild` handles (`HashMap<usize, CommandChild>`), cancel-during-spawn guard, and `abort` short-circuit on worker error
- [X] T008 Add pure `ProgressTracker` struct in `src-tauri/src/ffmpeg/export.rs` for monotonic aggregated `out_time`, `fraction`, `speed`, `fps`, and `eta_secs` across concurrent chunk jobs, plus unit tests covering interleaved updates, clamping, completion, and ETA
- [X] T009 Update `run_segmented_export` in `src-tauri/src/ffmpeg/export.rs` to take `concurrency: usize` and execute chunk jobs concurrently using `tokio::sync::Semaphore` + `tauri::async_runtime::spawn`, aborting sibling jobs on error or cancel, then running the concat pass
- [X] T010 Update `plan_export` and `start_export` in `src-tauri/src/commands.rs` to use `plan_chunks`, `chunk_args` with `use_filter_script` (`chunk{i:05}.graph`), and `concurrency = if hardware { 2 } else { 1 }`
- [X] T011 Update `src-tauri/examples/export_args.rs` to support `--chunks` (and keep `--segments` compatible) plus `--preset <fast|balanced|quality>`

## Phase 4: Frontend Preset Wiring (US3)

- [X] T012 Add `ExportPreset` type and `preset: ExportPreset` field on `ExportSettings` in `src/types/project.ts`
- [X] T013 Add **Speed / quality** selector (default `"balanced"`) in `src/components/ExportDialog.tsx` wired to `settings.preset` and disabled while exporting

## Phase 5: Verification & Docs

- [X] T014 Run `cargo test --manifest-path src-tauri/Cargo.toml` and `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`; fix any issues
- [X] T015 Install frontend deps if needed and run `npm run typecheck` and `npm test`; fix any issues
- [X] T016 Update `README.md` ("Export speed" section) and check off completed tasks in `specs/002-chunked-export-presets/tasks.md`
