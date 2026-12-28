#!/usr/bin/env bash
set -euo pipefail

if [[ $(uname -s) != Darwin ]]; then
    echo 'Build on macOS with Xcode.' >&2
    exit 1
fi
if [[ $# -ne 1 ]]; then
    echo 'Usage: bash atb/tools/build-macos.sh OUTPUT_DIRECTORY' >&2
    exit 2
fi

mkdir -p "$1"
output=$(cd "$1" && pwd)
cd "$(dirname "$0")/../.."

export RUSTUP_TOOLCHAIN=1.90.0
export CARGO_PROFILE_RELEASE_LTO=thin
export CARGO_PROFILE_RELEASE_CODEGEN_UNITS=8
build_args=(--flutter --hwcodec --unix-file-copy-paste)
arch=$(uname -m)
case "$arch" in
    arm64)
        flutter_version=3.44.9
        triplet=arm64-osx
        export MACOSX_DEPLOYMENT_TARGET=12.3
        build_args+=(--screencapturekit)
        ;;
    x86_64)
        flutter_version=3.24.5
        triplet=x64-osx
        export MACOSX_DEPLOYMENT_TARGET=10.14
        # FFmpeg's VideoToolbox availability checks use Apple's Clang runtime.
        # Rust passes -nodefaultlibs when linking and does not add this archive.
        clang_runtime=$(xcrun clang -arch "$arch" --print-libgcc-file-name)
        [[ -f $clang_runtime ]] || { echo "Missing Clang runtime: $clang_runtime" >&2; exit 1; }
        if ! xcrun nm -arch "$arch" -gU "$clang_runtime" | awk '$NF == "___isPlatformVersionAtLeast" { found = 1 } END { exit !found }'; then
            echo "Missing VideoToolbox availability symbol in $clang_runtime" >&2
            exit 1
        fi
        export CARGO_TARGET_X86_64_APPLE_DARWIN_RUSTFLAGS="-C link-arg=$clang_runtime"
        ;;
    *) echo "Unsupported Mac architecture: $arch" >&2; exit 1 ;;
esac

xcodebuild -version
export PATH="$(brew --prefix gnu-sed)/libexec/gnubin:$PATH"
export LIBCLANG_PATH="${LIBCLANG_PATH:-$(brew --prefix llvm)/lib}"
for program in flutter dart cargo nasm pod pkg-config cmake ninja autoconf automake libtool; do
    command -v "$program" >/dev/null || { echo "Missing $program" >&2; exit 1; }
done
sed --version >/dev/null
[[ $(nasm -v) == 'NASM version 2.'* ]] || { echo 'NASM 2.x is required.' >&2; exit 1; }
actual_flutter=$(flutter --version --machine | python3 -c 'import json,sys; print(json.load(sys.stdin)["frameworkVersion"])')
[[ $actual_flutter == "$flutter_version" ]] || { echo "Flutter $flutter_version is required for $arch." >&2; exit 1; }

flutter_sdk=$(cd "$(dirname "$(command -v flutter)")/.." && pwd)
scheduler="$flutter_sdk/packages/flutter/lib/src/scheduler/binding.dart"
sed -i 's/^\([[:space:]]*\)_setFramesEnabledState(false);/\1\/\/_setFramesEnabledState(false);/' "$scheduler"
if [[ $arch == arm64 ]]; then
    flutter config --no-enable-swift-package-manager
    # The upstream patch reports its changes with git diff, including in a source ZIP.
    [[ -e .git ]] || git init --quiet
    bash .github/patches/apply_flutter_3.44_source_patches.sh
    sed -i "s/platform :osx, '.*'/platform :osx, '$MACOSX_DEPLOYMENT_TARGET'/" flutter/macos/Podfile
    sed -i "s/osx_minimum_system_version = \"[0-9]*\.[0-9]*\"/osx_minimum_system_version = \"$MACOSX_DEPLOYMENT_TARGET\"/" Cargo.toml
    sed -i "s/MACOSX_DEPLOYMENT_TARGET = [0-9]*\.[0-9]*;/MACOSX_DEPLOYMENT_TARGET = $MACOSX_DEPLOYMENT_TARGET;/" flutter/macos/Runner.xcodeproj/project.pbxproj
else
    dropdown_patch="$PWD/.github/patches/flutter_3.24.4_dropdown_menu_enableFilter.diff"
    if ! git -C "$flutter_sdk" apply --reverse --check "$dropdown_patch" >/dev/null 2>&1; then
        git -C "$flutter_sdk" apply "$dropdown_patch"
    fi
fi

(
    cd flutter
    flutter pub get
    if [[ $arch == arm64 ]]; then
        dart run build_runner build --delete-conflicting-outputs --build-filter=lib/generated_bridge.freezed.dart
    fi
    flutter test --timeout 60s
)

export VCPKG_ROOT=${VCPKG_ROOT:-"$HOME/.cache/atb-rustdesk/vcpkg"}
export VCPKG_INSTALLED_ROOT="$VCPKG_ROOT/installed"
baseline=$(python3 -c 'import json; print(json.load(open("vcpkg.json"))["vcpkg-configuration"]["default-registry"]["baseline"])')
if [[ ! -d $VCPKG_ROOT ]]; then
    mkdir -p "$(dirname "$VCPKG_ROOT")"
    git clone --no-checkout https://github.com/microsoft/vcpkg.git "$VCPKG_ROOT"
    git -C "$VCPKG_ROOT" checkout --detach "$baseline"
fi
[[ $(git -C "$VCPKG_ROOT" rev-parse HEAD) == "$baseline" ]] || { echo "vcpkg must be at $baseline" >&2; exit 1; }
if [[ ! -x $VCPKG_ROOT/vcpkg ]]; then
    "$VCPKG_ROOT/bootstrap-vcpkg.sh" -disableMetrics
fi
"$VCPKG_ROOT/vcpkg" install --triplet "$triplet" --host-triplet "$triplet" --x-install-root="$VCPKG_INSTALLED_ROOT"

features="$(python3 build.py "${build_args[@]}" --print-features),atb-udp-only"
cargo test --locked --release --lib --features "$features" webrtc_race_tests
cargo test --locked --release --lib --features "$features" kcp_stream::tests
cargo test --locked --release --lib --features "$features" atb_udp_only_tests
cargo build --locked --release --features "$features"
python3 build.py "${build_args[@]}" --skip-cargo

version=$(python3 -c 'import build; print(build.get_version())')
app=flutter/build/macos/Build/Products/Release/RustDesk.app
runner="$app/Contents/MacOS/RustDesk"
core="$app/Contents/Frameworks/liblibrustdesk.dylib"
service="$app/Contents/MacOS/service"
lipo "$runner" -verify_arch "$arch"
lipo "$core" -verify_arch "$arch"
lipo "$service" -verify_arch "$arch"
codesign --force --sign - "$service"
codesign --force --sign - --entitlements flutter/macos/Runner/Release.entitlements "$app"
codesign --verify --deep --strict "$app"
python3 - "$runner" "$version" <<'PY'
import subprocess
import sys

runner, expected = sys.argv[1:]
actual = subprocess.check_output([runner, "--version"], text=True, timeout=30).strip()
if actual != expected:
    raise SystemExit(f"Expected RustDesk {expected}, got {actual!r}")
PY

stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
ditto "$app" "$stage/RustDesk.app"
ln -s /Applications "$stage/Applications"
dmg="ATB-RustDesk-$version-udp-only-macOS-$arch.dmg"
hdiutil create -volname 'ATB RustDesk' -srcfolder "$stage" -format UDZO "$output/$dmg"
hdiutil verify "$output/$dmg"
(cd "$output" && shasum -a 256 "$dmg" > "$dmg.sha256")
