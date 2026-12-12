#!/usr/bin/env bash
# Builds GuteMusik's Rust audio engine for iOS, packs it into
# build/gutemusik_engineFFI.xcframework, and regenerates the Swift bindings.
# Needs macOS with Xcode and rustup. Run from anywhere; rerun after engine changes.
#
#   TARGETS  space-separated Rust targets (default: device and simulator).
#            CI builds only aarch64-apple-ios, which is all an .ipa needs.
#   PROFILE  cargo profile (default: release). CI uses "ci" (no fat LTO).
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
cd "$here"

read -r -a targets <<< "${TARGETS:-aarch64-apple-ios aarch64-apple-ios-sim}"
profile="${PROFILE:-release}"
rustup target add "${targets[@]}" >/dev/null

export IPHONEOS_DEPLOYMENT_TARGET=17.0
for t in "${targets[@]}"; do
  cargo build --profile "$profile" --lib --target "$t"
done

# Bindings come from the first target's static library (library mode reads the
# exported metadata), using the small bindgen crate so the host never builds
# the engine itself.
lib0="target/${targets[0]}/$profile/libgutemusik_engine.a"
gen="$here/build/generated"
rm -rf "$gen" && mkdir -p "$gen"
cargo run --quiet --release --manifest-path bindgen/Cargo.toml -- generate \
  --library "$here/$lib0" --language swift --out-dir "$gen"

headers="$here/build/headers"
rm -rf "$headers" && mkdir -p "$headers"
cp "$gen/gutemusik_engineFFI.h" "$headers/"
cp "$gen/gutemusik_engineFFI.modulemap" "$headers/module.modulemap"

xcf="$here/build/gutemusik_engineFFI.xcframework"
rm -rf "$xcf"
args=()
for t in "${targets[@]}"; do
  args+=(-library "target/$t/$profile/libgutemusik_engine.a" -headers "$headers")
done
xcodebuild -create-xcframework "${args[@]}" -output "$xcf"

cp "$gen/gutemusik_engine.swift" "$here/Sources/GuteMusikEngine/gutemusik_engine.swift"
echo "Built $xcf (${targets[*]}, $profile)"
