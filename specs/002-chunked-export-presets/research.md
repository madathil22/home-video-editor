# Research Notes: Chunked Export & Speed/Quality Presets

## 1. Benchmarks from `README.md` & `tools/prototypes/`

Measured on a GTX 1660, 16 clips at 4K30 (65 s of output):
- One job per segment (v0.2.0): **98 s**, low RAM, 31 jobs + concat.
- Two segment jobs in parallel: **~75 s** (8 segments: 23.7 s → 17.6 s, ~26% faster).
- Chunked graph, 4 clips per chunk (`mkchunk.cjs`): **71 s**, 4.3 GB peak RAM, 4 jobs + concat.
- Chunked graph, 8 clips per chunk: **67 s**, 6.1 GB peak RAM, 2 jobs + concat.
- Encoder flags breakdown for a 4 s 4K body: 1.0 s decode, 0.8 s NVENC, 1.2 s for `-preset p6 -tune hq` + lookahead + AQ + B-frame refs. Dropping to `-preset p4` is ~40% faster at comparable output size.

## 2. Gaps between `mkchunk.cjs` and production Rust requirements

`tools/prototypes/mkchunk.cjs` proved the graph shape on homogeneous test projects. Porting to Rust must handle all real-world project edge cases:

1. **Heterogeneous boundaries**: Each boundary `i` has its own `Option<ResolvedTransition>` (varying `kind`, clamped `duration`, or `None` for hard cuts).
2. **Hard cuts at chunk boundaries**: If boundary `last_clip` is a hard cut (`None`), clip `last_clip + 1` must NOT be opened as an extra input.
3. **Input seeking for chunk's first clip**: `mkchunk.cjs` decoded the first clip from `inPoint` even when its `head` was already consumed by the previous chunk. Seeking directly to `in_point + earliest_needed_offset` with `-t needed_len` avoids wasted decode (matching v0.2.0's body seek behavior).
4. **Zero-length / eaten bodies**: When `clip.duration() - head - tail <= MIN_SEGMENT_SECS` (0.04 s), the body piece must be omitted so ffmpeg never receives a 0-length `trim`.
5. **Silent or muted clips & short audio tracks**: Clips with `!media.has_audio || clip.muted` must use `anullsrc`. Real audio streams must apply `apad,atrim=start=0:end=<src_len>` before `asplit` so a slightly short audio track never starves a trailing `acrossfade`.
6. **Single-piece chunks**: When a chunk produces only 1 `(v, a)` piece (e.g., 1-clip timeline or a final 1-clip chunk with no trailing transition), map that piece directly instead of emitting `concat=n=1`.
7. **Hardware decode (`use_nvdec`)**: Pass `-hwaccel cuda` before each video `-i` when enabled.
8. **Filter script files (`-/filter_complex`)**: `BuiltCommand::use_filter_script` moves each chunk's filtergraph to `chunk00000.graph` in `workdir`, guaranteeing short Windows command lines regardless of file path length or chunk size.

## 3. Parallelism & Cancellation

- **Concurrency = 2 for NVENC, 1 for CPU fallback**: Consumer NVIDIA GPUs support ≥ 3–8 concurrent NVENC sessions (driver 531+ raised consumer limit to 5–8), and 2 parallel jobs keep both decode/filter and NVENC busy without exhausting VRAM or system RAM (~8.6 GB across two 4-clip 4K chunks). On CPU (`libx264`/`libx265`), a single process already saturates all threads, so concurrency = 1 avoids thrashing.
- **Cancel-during-spawn race**: Checking `cancelled` (or `aborted`) under the `children` mutex right after `spawn()` ensures a child spawned concurrently with a cancel click is killed immediately instead of leaking.
- **Monotonic progress**: A shared `ProgressTracker` stores per-job `out_time` (clamped to `[0, job.duration]`, non-decreasing), `speed`, and `fps`. Combined `produced = sum(out_time)` is guaranteed monotonic; combined `speed` and `fps` sum active workers' rates so ETA accurately reflects parallel throughput.

## 4. Preset Flag Mapping

| Preset | NVENC (`h264_nvenc` / `hevc_nvenc`) | Software (`libx264` / `libx265`) |
|---|---|---|
| `fast` | `-preset p4 -rc vbr -cq <q> -b:v ...` (no `-tune hq`, no lookahead/AQ/b_ref) | `-preset veryfast -crf <q>` |
| `balanced` *(default)* | `-preset p4 -tune hq -rc vbr -cq <q> -b:v ... -bf 3 [-b_ref_mode middle] -rc-lookahead 20 -spatial-aq 1 -aq-strength 8 -temporal-aq 1` | `-preset fast -crf <q>` |
| `quality` | `-preset p6 -tune hq -rc vbr -cq <q> -b:v ... -bf 3 [-b_ref_mode middle] -rc-lookahead 20 -spatial-aq 1 -aq-strength 8 -temporal-aq 1` | `-preset medium -crf <q>` |

Note: For H.264 NVENC, keep `-profile:v high`; for HEVC NVENC, use `-profile:v main` so 8-bit `yuv420p` HEVC profiles match ffmpeg/NVENC expectations.
