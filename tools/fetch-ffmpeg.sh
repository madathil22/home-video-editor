#!/usr/bin/env bash
# Downloads macOS ffmpeg and ffprobe static binaries and installs them as
# Tauri sidecars in src-tauri/binaries/.
#
# Usage:
#   ./tools/fetch-ffmpeg.sh                  # auto-detect host architecture
#   ./tools/fetch-ffmpeg.sh --arch aarch64   # Apple Silicon (aarch64-apple-darwin)
#   ./tools/fetch-ffmpeg.sh --arch x86_64    # Intel Mac (x86_64-apple-darwin)
#   ./tools/fetch-ffmpeg.sh --force          # re-download even if present
#
# Environment overrides (optional, for pinning mirrors or offline caches):
#   HVE_FFMPEG_URL   URL to a zip containing the `ffmpeg` binary
#   HVE_FFPROBE_URL  URL to a zip containing the `ffprobe` binary

set -euo pipefail

ARCH=""
FORCE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --arch)
      ARCH="${2:-}"
      shift 2
      ;;
    --force)
      FORCE=1
      shift
      ;;
    -h|--help)
      sed -n '2,14p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "$ARCH" ]]; then
  HOST_ARCH="$(uname -m)"
  case "$HOST_ARCH" in
    arm64|aarch64) ARCH="aarch64" ;;
    x86_64|amd64)  ARCH="x86_64" ;;
    *)
      echo "Unsupported macOS architecture: $HOST_ARCH (pass --arch aarch64 or --arch x86_64)" >&2
      exit 1
      ;;
  esac
fi

case "$ARCH" in
  aarch64|arm64)
    TRIPLE="aarch64-apple-darwin"
    MR_ARCH="arm64"
    ;;
  x86_64|amd64)
    TRIPLE="x86_64-apple-darwin"
    MR_ARCH="amd64"
    ;;
  *)
    echo "Invalid --arch '$ARCH' (expected aarch64 or x86_64)" >&2
    exit 1
    ;;
esac

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
BIN_DIR="$REPO_ROOT/src-tauri/binaries"

FFMPEG_DST="$BIN_DIR/ffmpeg-$TRIPLE"
FFPROBE_DST="$BIN_DIR/ffprobe-$TRIPLE"

if [[ "$FORCE" -eq 0 && -x "$FFMPEG_DST" && -x "$FFPROBE_DST" ]]; then
  echo "macOS sidecars already present for $TRIPLE. Pass --force to re-download."
  exit 0
fi

# Static GPL release builds compiled with Apple VideoToolbox enabled.
FFMPEG_URL="${HVE_FFMPEG_URL:-https://ffmpeg.martin-riedl.de/redirect/latest/macos/${MR_ARCH}/release/ffmpeg.zip}"
FFPROBE_URL="${HVE_FFPROBE_URL:-https://ffmpeg.martin-riedl.de/redirect/latest/macos/${MR_ARCH}/release/ffprobe.zip}"

mkdir -p "$BIN_DIR"
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/hve-ffmpeg-macos.XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

fetch_one() {
  local name="$1"
  local url="$2"
  local dst="$3"
  local zip_path="$TMP_DIR/${name}.zip"
  local extract_dir="$TMP_DIR/${name}"

  echo "Downloading macOS ${name} (${TRIPLE})..."
  curl -fsSL --retry 3 --retry-delay 2 -o "$zip_path" "$url"

  mkdir -p "$extract_dir"
  unzip -qo "$zip_path" -d "$extract_dir"

  local found
  found="$(find "$extract_dir" -type f -name "$name" | head -n 1)"
  if [[ -z "$found" ]]; then
    echo "Error: '$name' binary not found in archive from $url" >&2
    exit 1
  fi

  cp -f "$found" "$dst"
  chmod +x "$dst"
  if command -v xattr >/dev/null 2>&1; then
    xattr -dr com.apple.quarantine "$dst" 2>/dev/null || true
  fi
  echo "  -> $dst"
}

fetch_one "ffmpeg" "$FFMPEG_URL" "$FFMPEG_DST"
fetch_one "ffprobe" "$FFPROBE_URL" "$FFPROBE_DST"

echo ""
if [[ "$(uname -s)" == "Darwin" ]]; then
  "$FFMPEG_DST" -hide_banner -version | head -n 1
  if "$FFMPEG_DST" -hide_banner -encoders 2>/dev/null | grep -q "h264_videotoolbox"; then
    echo "VideoToolbox hardware encoder detected."
  else
    echo "Warning: h264_videotoolbox not listed in ffmpeg encoders." >&2
  fi
fi
echo "macOS sidecars installed for $TRIPLE."
