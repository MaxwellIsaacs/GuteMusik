#!/usr/bin/env bash
# Builds GuteMusik's Rust audio engine for iOS and the iOS Simulator, packs it
# into build/gutemusik_engineFFI.xcframework, and regenerates the Swift bindings.
# Needs macOS with Xcode and rustup. Run from anywhere; rerun after engine changes.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
cd "$here"

targets=(aarch64-apple-ios aarch64-apple-ios-sim)
rustup target add "${targets[@]}" >/dev/null

export IPHONEOS_DEPLOYMENT_TARGET=17.0
for t in "${targets[@]}"; do
  cargo build --release --lib --target "$t"
done

# Bindings come from a host build (library mode reads the exported metadata).
cargo build --release --lib
gen="$here/build/generated"
rm -rf "$gen" && mkdir -p "$gen"
cargo run --release --quiet --bin uniffi-bindgen -- generate \
  --library "$here/target/release/libgutemusik_engine.dylib" \
  --language swift --out-dir "$gen"

headers="$here/build/headers"
rm -rf "$headers" && mkdir -p "$headers"
cp "$gen/gutemusik_engineFFI.h" "$headers/"
cp "$gen/gutemusik_engineFFI.modulemap" "$headers/module.modulemap"

xcf="$here/build/gutemusik_engineFFI.xcframework"
rm -rf "$xcf"
xcodebuild -create-xcframework \
  -library "target/aarch64-apple-ios/release/libgutemusik_engine.a" -headers "$headers" \
  -library "target/aarch64-apple-ios-sim/release/libgutemusik_engine.a" -headers "$headers" \
  -output "$xcf"

cp "$gen/gutemusik_engine.swift" "$here/Sources/GuteMusikEngine/gutemusik_engine.swift"
echo "Built $xcf"
