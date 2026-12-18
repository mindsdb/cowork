#!/usr/bin/env bash
# Builds the "Talk to your Mac" helper (native/computer-helper, ENG-5748) as one
# universal (arm64 + x86_64) release binary at build/computer-helper/, where
# electron-builder's mac.extraResources picks it up and signs it with the app's
# identity under the hardened runtime. scripts/before-pack.js runs it before
# every macOS pack; it can also run by hand.
#
# Each architecture builds on its own and lipo joins them, so Command Line
# Tools are enough (a multi-arch `swift build --arch a --arch b` needs Xcode's
# xcbuild). A stamp of the sources skips a rebuild when nothing changed.
# On any other OS it does nothing: Linux CI never needs Swift.
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "[computer-helper] not macOS: skipped"
  exit 0
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PKG="$ROOT/native/computer-helper"
OUT="$ROOT/build/computer-helper"
PRODUCT="CoworkComputerHelper"
MIN_MACOS="13.0"

STAMP="$( (cd "$PKG" && find Package.swift Sources -type f -print0 | sort -z | xargs -0 shasum -a 256; swift --version 2>&1) | shasum -a 256 | cut -d' ' -f1)"
if [[ -x "$OUT/$PRODUCT" && -f "$OUT/.stamp" && "$(cat "$OUT/.stamp")" == "$STAMP" ]]; then
  echo "[computer-helper] up to date: $OUT/$PRODUCT"
  exit 0
fi

slices=()
for arch in arm64 x86_64; do
  echo "[computer-helper] building $arch"
  swift build -c release --package-path "$PKG" --product "$PRODUCT" --triple "$arch-apple-macosx$MIN_MACOS"
  bin="$(swift build -c release --package-path "$PKG" --triple "$arch-apple-macosx$MIN_MACOS" --show-bin-path)/$PRODUCT"
  slices+=("$bin")
done

mkdir -p "$OUT"
lipo -create "${slices[@]}" -output "$OUT/$PRODUCT"
chmod 755 "$OUT/$PRODUCT"
# iCloud and quarantine attributes make codesign refuse the file later.
xattr -c "$OUT/$PRODUCT" 2>/dev/null || true
lipo -info "$OUT/$PRODUCT"
echo "$STAMP" > "$OUT/.stamp"
