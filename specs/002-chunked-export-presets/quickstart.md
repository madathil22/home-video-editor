# Quickstart: Validate Chunked Export & Speed/Quality Presets

## Prerequisites

- Rust toolchain (`cargo`)
- Node 18+ (`npm install`)
- Optional (for real ffmpeg benchmark / app run): `.\tools\fetch-ffmpeg.ps1`

## Automated Checks

```powershell
cargo test --manifest-path src-tauri\Cargo.toml
cargo clippy --manifest-path src-tauri\Cargo.toml --all-targets -- -D warnings
npm run typecheck
npm test
```

Expected: all Rust tests, Clippy lints, TypeScript typecheck, and Vitest unit tests pass with zero warnings/errors.

## CLI Command Verification (no GUI needed)

```powershell
cd src-tauri
cargo run --example export_args -- ..\path\to\project.hveproj D:\out.mp4 --chunks .\tmp-chunks --preset balanced
```

Expected: emits `chunk00000.args` / `chunk00000.graph`, `chunks.txt`, and `concat.args` (4 chunks for a 16-clip timeline) and prints chunk count to stdout.

## Manual Validation (`npm run tauri dev`)

1. Open a multi-clip project (e.g. 6+ clips with transitions and background music) and open the **Export** dialog (`Ctrl+E`).
2. Confirm **Speed / quality** defaults to **Balanced**.
3. Click **Show ffmpeg command**:
   - Confirm summary shows chunk count (e.g. `2 chunks (... transitions, 2 parallel), then one concat pass.` on NVENC) and `-preset p4 -tune hq`.
   - Switch to **Fast**: confirm command switches to `-preset p4` without `-tune hq` / `-rc-lookahead` / AQ.
   - Switch to **High quality**: confirm command switches to `-preset p6 -tune hq` with lookahead and AQ.
4. Start an export and confirm progress bar advances smoothly without jumping backwards, and the exported MP4 plays cleanly with transitions and audio in sync.
5. Start another export and click **Cancel export** mid-way; confirm export stops promptly, no orphaned `ffmpeg` processes remain, and no partial MP4 is left behind.
