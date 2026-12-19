#!/usr/bin/env bash
# Builds the "Talk to your PC" helper (native/computer-helper-windows, ENG-5822)
# as one self-contained single-file exe at build/computer-helper-windows/, where
# the Windows pack picks it up. Runs in Git Bash on Windows and on macOS or
# Linux (cross-publish: .NET 8 publishes win-x64 and win-arm64 from any OS).
#
#   bash scripts/build-computer-helper-windows.sh [x64|arm64]   (default x64)
#
# Needs the .NET 8 SDK on PATH. Without it the script says so and fails.
set -euo pipefail

ARCH="${1:-x64}"
case "$ARCH" in
  x64|arm64) ;;
  *) echo "[computer-helper-windows] arch must be x64 or arm64, got: $ARCH" >&2; exit 2 ;;
esac

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT="$ROOT/native/computer-helper-windows/src/CoworkComputerHelper/CoworkComputerHelper.csproj"
OUT="$ROOT/build/computer-helper-windows"
PRODUCT="CoworkComputerHelper.exe"

if ! command -v dotnet >/dev/null 2>&1; then
  echo "[computer-helper-windows] the .NET 8 SDK (dotnet) is not on PATH" >&2
  exit 1
fi

export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1

rm -rf "$OUT"
dotnet publish "$PROJECT" \
  -c Release \
  -r "win-$ARCH" \
  --self-contained \
  -p:PublishSingleFile=true \
  -p:IncludeNativeLibrariesForSelfExtract=false \
  -p:EnableCompressionInSingleFile=true \
  -p:DebugType=none \
  -o "$OUT"

if [[ ! -f "$OUT/$PRODUCT" ]]; then
  echo "[computer-helper-windows] publish finished without $OUT/$PRODUCT" >&2
  exit 1
fi
# No native library may need unpacking to %TEMP% at start: with self-extract off, one would land
# beside the exe, and only the exe ships, so the build stops here instead.
if compgen -G "$OUT/*.dll" > /dev/null; then
  echo "[computer-helper-windows] a native library sits beside the exe; only the exe ships:" >&2
  ls "$OUT"/*.dll >&2
  exit 1
fi
# Only the exe ships: nothing else the publish leaves behind is needed at run time.
find "$OUT" -mindepth 1 ! -name "$PRODUCT" -exec rm -rf {} +
echo "[computer-helper-windows] built $OUT/$PRODUCT ($ARCH)"
