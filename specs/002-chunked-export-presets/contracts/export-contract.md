# Export IPC & UI Contract

## Tauri Commands

### `plan_export(project: Project, settings: ExportSettings) -> ExportPlan`
- Accepts `settings.preset: "fast" | "balanced" | "quality"` (defaults to `"balanced"` if omitted).
- Plans chunks via `plan_chunks(&project, &resolved, DEFAULT_CHUNK_SIZE)`.
- Returns `ExportPlan`:
  - `totalDuration`: resolved timeline duration in seconds.
  - `encoder`: actual encoder selected (e.g., `h264_nvenc`, `hevc_nvenc`, `libx264`, `libx265`).
  - `hardware`: whether NVENC is used.
  - `commandPreview`: summary line reporting chunk count, transition count, and concurrency (e.g. `4 chunks (15 transitions, 2 parallel), then one concat pass.`), followed by the first chunk command and the concat stitch command.

### `start_export(project: Project, settings: ExportSettings) -> ()`
- Plans chunks via `plan_chunks(&project, &resolved, DEFAULT_CHUNK_SIZE)`.
- Writes each chunk's filtergraph to `chunk{i:05}.graph` in the scratch workdir and passes `-/filter_complex` so command lines never hit Windows' 32,767-char limit.
- Runs chunk jobs with `concurrency = 2` when `caps.uses_hardware(prefer_hevc)` is true, or `concurrency = 1` on CPU fallback.
- After all chunks succeed, runs the single concat demuxer pass (`-c:v copy`, AAC audio + optional music mix).
- Emits existing events with unchanged payload shapes:
  - `export:progress` (`ExportProgressEvent`)
  - `export:done` (`ExportDoneEvent`)
  - `export:error` (`ExportErrorEvent`)

### `cancel_export() -> ()`
- Marks the export cancelled and kills every currently active ffmpeg child process (including all concurrent chunk jobs or the concat job).

## Export Dialog UI (`src/components/ExportDialog.tsx`)

- Adds a **Speed / quality** `<select>` control in the export settings grid with options:
  - `fast`: `Fast — quicker export`
  - `balanced`: `Balanced — recommended` *(default)*
  - `quality`: `High quality — slower`
- Disabled while an export is running (`busy`).
- Changing the preset immediately triggers `planExport`, updating `commandPreview` with the corresponding ffmpeg flags.
