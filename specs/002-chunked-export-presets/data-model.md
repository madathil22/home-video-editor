# Data Model: Chunked Export & Speed/Quality Presets

No change to the persisted `.hveproj` `Project` schema. Changes apply to export configuration and internal Rust export planning/runtime types.

## 1. Export Preset & Settings (Rust + TypeScript)

### `ExportPreset`

| Rust variant | JSON / TS value | Label in UI | Default |
|---|---|---|---|
| `ExportPreset::Fast` | `"fast"` | Fast — quickest export (`p4`) | |
| `ExportPreset::Balanced` | `"balanced"` | Balanced — fast with HQ tuning (`p4`) | Yes |
| `ExportPreset::Quality` | `"quality"` | High quality — slowest (`p6`) | |

### `ExportSettings` (extended)

Adds one field (with `#[serde(default)]` in Rust so older JSON deserializes as `Balanced`):

| Field | Rust Type | TS Type | Default |
|---|---|---|---|
| `preset` | `ExportPreset` | `"fast" \| "balanced" \| "quality"` | `Balanced` (`"balanced"`) |

## 2. Chunk Planning (`src-tauri/src/ffmpeg/segmented.rs`)

### `ExportChunk`

| Field | Type | Description |
|---|---|---|
| `first_clip` | `usize` | Inclusive index of first clip owned by this chunk |
| `last_clip` | `usize` | Inclusive index of last clip owned by this chunk |
| `includes_trailing_transition` | `bool` | True when boundary `last_clip` has a transition (requires head of `last_clip + 1`) |
| `transition_count` | `usize` | Number of `xfade`/`acrossfade` boundaries rendered inside this chunk |
| `duration` | `f64` | Total output duration of this chunk in seconds |

## 3. Concurrent Export Runtime (`src-tauri/src/ffmpeg/export.rs`)

### `ExportState` (internally `Arc<ExportStateInner>`)

| Field | Type | Description |
|---|---|---|
| `children` | `Mutex<HashMap<usize, CommandChild>>` | All currently running ffmpeg child processes, keyed by job ID |
| `cancelled` | `Mutex<bool>` | Set on user cancellation |
| `aborted` | `Mutex<bool>` | Set when a worker fails so sibling workers stop immediately |
| `active` | `Mutex<bool>` | True for the entire duration of an export |

### `ProgressTracker` (pure, unit-tested)

| Field | Type | Description |
|---|---|---|
| `job_durations` | `Vec<f64>` | Planned output duration of each chunk job |
| `job_out_times` | `Vec<f64>` | Highest `out_time` reported by each job, clamped to `[0, duration]` |
| `job_speeds` | `Vec<f64>` | Latest speed multiplier for each active job (`0.0` when idle/done) |
| `job_fps` | `Vec<f64>` | Latest fps for each active job (`0.0` when idle/done) |
| `total_duration` | `f64` | Total resolved timeline duration |
