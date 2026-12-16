# Feature Specification: Chunked Export & Speed/Quality Presets

**Feature Branch**: `002-chunked-export-presets`

**Created**: 2026-12-15

**Status**: Approved

**Input**: Port the 4-clip chunked filtergraph prototype (`tools/prototypes/mkchunk.cjs`) to Rust, run up to 2 chunk jobs concurrently on GPU, and expose a 3-tier speed/quality preset (`Fast`, `Balanced`, `High Quality`, default `Balanced`) in the Export dialog.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Faster exports via 4-clip chunked rendering (Priority: P1)

When exporting a multi-clip timeline, the app renders contiguous groups of up to 4 clips (bodies and transitions together) as single ffmpeg jobs rather than one job per clip body and per transition, then stitches the chunks with `-c:v copy` and mixes background music in the final pass.

**Why this priority**: Collapses ~31 ffmpeg processes for a 16-clip timeline into 4 while keeping memory bounded (~4.3 GB per 4K chunk), cutting wall-clock time by ~30% without losing reliability on long timelines.

**Independent Test**: Plan and generate ffmpeg arguments for timelines of 1, 2, 4, 5, 16, and 50 clips (with mixed transitions, hard cuts, clamped transitions, muted/silent clips, and zero-body clips) and confirm exact duration conservation, bounded input counts per chunk, valid filtergraphs, and PCM intermediate output.

**Acceptance Scenarios**:

1. **Given** a 16-clip timeline with transitions, **When** the export is planned, **Then** it produces 4 chunk jobs (4 clips per chunk) plus one concat pass, and the sum of chunk durations equals the resolved timeline duration.
2. **Given** a timeline with a transition spanning a chunk boundary (between clip `to` and `to + 1`), **When** chunk arguments are built, **Then** the first chunk opens only the head of clip `to + 1` as an extra input to render that transition, and the next chunk seeks past that already-consumed head.
3. **Given** a timeline with hard cuts at a chunk boundary, **When** chunk arguments are built, **Then** the chunk does not open clip `to + 1` as an extra input.
4. **Given** a timeline with muted clips, clips without audio, or a short clip whose body is completely consumed by adjacent transitions, **When** chunk arguments are built, **Then** silence is generated cleanly and zero-length bodies are omitted without invalid `trim` or `concat` filters.
5. **Given** a 1-clip timeline or single-piece chunk, **When** chunk arguments are built, **Then** the graph maps the single piece directly without an unnecessary `concat` filter.

---

### User Story 2 - Concurrent GPU chunk execution with monotonic progress and clean cancellation (Priority: P2)

When hardware encoding (NVENC) is active and an export has multiple chunks, up to 2 chunk jobs run concurrently while reporting accurate, monotonic combined progress, speed, fps, and ETA, and cleanly terminating all active processes on cancellation or error.

**Why this priority**: Running 2 jobs in parallel on NVENC yields an additional ~25–27% speedup on top of chunking.

**Independent Test**: Unit-test the progress aggregator across concurrent jobs (interleaved updates, job completion, speed/ETA sums) and verify `ExportState` tracks and cancels multiple concurrent child handles, while CPU fallback runs sequentially (`concurrency = 1`).

**Acceptance Scenarios**:

1. **Given** an export with 4 chunks using NVENC, **When** the export runs, **Then** at most 2 chunk ffmpeg processes run concurrently, and the concat pass runs only after all chunks finish successfully.
2. **Given** an export falling back to CPU encoding (`libx264`/`libx265`), **When** the export runs, **Then** chunks run sequentially (`concurrency = 1`) so software encoders do not contend for threads or double RAM.
3. **Given** 2 chunks running concurrently, **When** progress events arrive interleaved from both processes, **Then** reported `outTime` and `fraction` never jump backwards, and reported `speed`/`fps` reflect aggregate throughput.
4. **Given** 2 chunks running concurrently, **When** the user clicks Cancel (or one chunk exits with an error), **Then** all running chunk processes are terminated, no further chunks are started, the scratch directory and partial output file are removed, and the UI receives the appropriate `export:done` (cancelled) or `export:error` event.

---

### User Story 3 - Speed/Quality preset selection in Export dialog (Priority: P3)

Before starting an export, the user can choose between **Fast**, **Balanced** (default), and **High Quality** presets in the Export dialog, immediately reflected in the encoder flags and the command preview.

**Why this priority**: NVENC `-preset p6 -tune hq` plus lookahead/AQ accounted for a large share of per-frame encode time; defaulting to `Balanced` (`p4` + HQ flags) and offering `Fast` (`p4` without lookahead/AQ) and `High Quality` (`p6` + full HQ) gives users direct control over the speed/quality tradeoff.

**Independent Test**: Inspect generated encoder arguments for each preset on NVENC (H.264 & HEVC, with and without `b_ref_mode`) and on CPU fallback (`libx264` & `libx265`), and verify the Export dialog renders the selector, defaults to Balanced, and updates the plan preview when changed.

**Acceptance Scenarios**:

1. **Given** the Export dialog is opened, **When** no preset has been changed, **Then** **Balanced** is selected by default.
2. **Given** **Fast** is selected on NVENC, **When** encoder arguments are generated, **Then** ffmpeg uses `-preset p4` without `-tune hq`, `-rc-lookahead`, AQ, or `-b_ref_mode`.
3. **Given** **Balanced** is selected on NVENC, **When** encoder arguments are generated, **Then** ffmpeg uses `-preset p4 -tune hq` with lookahead, spatial/temporal AQ, and B-frame refs (when supported).
4. **Given** **High Quality** is selected on NVENC, **When** encoder arguments are generated, **Then** ffmpeg uses `-preset p6 -tune hq` with lookahead, spatial/temporal AQ, and B-frame refs (when supported).
5. **Given** CPU fallback is active, **When** Fast / Balanced / High Quality is selected, **Then** ffmpeg uses `-preset veryfast` / `fast` / `medium` respectively with `-crf`.

---

### Edge Cases

- Existing serialized `ExportSettings` payloads omitting `preset` must deserialize cleanly with default `Balanced`.
- Every chunk in an export uses identical video encoder arguments so `-c:v copy` in the concat demuxer pass never encounters parameter mismatches.
- Filtergraphs are written to script files (`-/filter_complex <path>`) in the scratch directory during real exports so command lines always stay well below Windows' 32,767-character limit.
- A timeline with clips shorter than `MIN_SEGMENT_SECS` (0.04 s) and no transitions fails cleanly with a clear error message.
- Portrait / rotated clips, mixed frame rates, `useNvdec`, and looping/faded background music continue to work identically to v0.2.0.
- Cancelling during the brief window between spawning a chunk process and registering its handle still kills the process cleanly.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Export MUST group contiguous timeline clips into chunks of up to `DEFAULT_CHUNK_SIZE = 4` clips, rendering each chunk as one ffmpeg job writing Matroska with `pcm_s16le` audio, followed by a single `-c:v copy` concat pass that mixes music and encodes AAC once.
- **FR-002**: Each chunk MUST open at most `chunk_size + 1` video inputs (clips `first_clip..=last_clip`, plus the head of `last_clip + 1` only when boundary `last_clip` has an active transition).
- **FR-003**: Each chunk input MUST seek on the input (`-ss` / `-t` before `-i`) to only the source range needed by that chunk.
- **FR-004**: Inside each chunk, body segments MUST stay in `yuv420p` while transition heads/tails convert to `yuv444p` for `xfade` and convert back to `yuv420p` before `concat`.
- **FR-005**: Muted clips and clips without audio MUST receive generated stereo 48 kHz silence (`anullsrc`), and real audio streams MUST be padded (`apad`) to the exact slice length before splitting/trimming so short audio tracks never starve transitions.
- **FR-006**: When hardware encoding is used, export MUST run up to 2 chunk jobs concurrently; when CPU fallback is used, export MUST run 1 chunk job at a time.
- **FR-007**: Concurrent export MUST emit monotonic aggregated `export:progress` events and terminate all active child processes immediately on user cancellation or any chunk failure.
- **FR-008**: `ExportSettings` MUST include a `preset` field (`"fast" | "balanced" | "quality"`, defaulting to `"balanced"`) wired from the Export dialog to `video_encoder_args`.
- **FR-009**: `plan_export` MUST report chunk count, transition count, concurrency, and preview of the first chunk + concat command.
- **FR-010**: The `export_args` dev example MUST support generating chunked export commands (`--chunks` / `--segments` and `--preset`).

### Success Criteria *(mandatory)*

- **SC-001**: For a 16-clip timeline with transitions, chunk count is 4 (down from 31 segment jobs) and every chunk opens at most 5 media inputs.
- **SC-002**: Sum of chunk durations matches `ResolvedTimeline.total_duration` within `1e-6` s across all test cases (including hard cuts, clamped transitions, and zero-body clips).
- **SC-003**: All existing and new Rust unit tests (`cargo test`), `cargo clippy --all-targets -- -D warnings`, `npm run typecheck`, and `npm test` pass cleanly.
- **SC-004**: Preset selection in the Export dialog immediately updates the command preview with the expected encoder flags.
