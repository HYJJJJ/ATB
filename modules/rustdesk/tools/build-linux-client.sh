#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 || "$(uname -m)" != x86_64 ]]; then
  echo "Usage on x86_64 Linux: bash $0 BUILD_DIRECTORY OUTPUT_DIRECTORY" >&2
  exit 2
fi
if [[ "$(getconf GNU_LIBC_VERSION)" != 'glibc 2.31' ]]; then
  echo "Build the RustDesk client in an Ubuntu 20.04 x86_64 environment (glibc 2.31)." >&2
  exit 2
fi
tools="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
python3 "$tools/client_profile.py"
mkdir -p "$1" "$2"
work="$(realpath "$1")"
output="$(realpath "$2")"
version='1.5.3-atb.p2p1-udp-only-r2'
source_commit='9bf4fe809e8b7dbee512edabdbf9fd0554ef4646'
vcpkg_commit='9e593bb18ea69cc5095e012465dcd675a822ed0d'
runtime_sha='81096d2f65fd43352540c351bca15bb0712a2a6f9efa4c95e9fff25cb97b3b81'
runtime="$work/rustdesk-1.5.3-x86_64.deb"

if ! git -C "$work/source" rev-parse --verify HEAD >/dev/null 2>&1; then
  git init "$work/source"
  git -C "$work/source" fetch --depth=1 https://github.com/HYJJJJ/ATB.git "$source_commit"
  git -C "$work/source" checkout --detach FETCH_HEAD
fi
if [[ "$(git -C "$work/source" rev-parse HEAD)" != "$source_commit" ]]; then
  echo "Unexpected RustDesk source commit" >&2
  exit 1
fi
udp_patch="$tools/../deploy/client-udp-only-1.5.3.patch.txt"
# Refresh the files this build owns so a reused build directory can pick up a new patch.
while IFS= read -r file; do
  git -C "$work/source" show "HEAD:$file" > "$work/source/$file"
done < <(git -C "$work/source" apply --numstat "$udp_patch" | cut -f3)
git -C "$work/source" apply "$udp_patch"
python3 -c '
from pathlib import Path
import sys
path = Path(sys.argv[2])
source = path.read_text()
anchor = "pub fn load_custom_client() {\n"
if source.count(anchor) != 1:
    sys.exit("RustDesk client settings initialization changed")
defaults = Path(sys.argv[1]).read_text()
path.write_text(source.replace(anchor, anchor + defaults, 1))
' "$tools/linux-client-defaults.txt" "$work/source/src/common.rs"
git -C "$work/source" show HEAD:src/platform/gtk_sudo.rs > "$work/source/src/platform/gtk_sudo.rs"
git -C "$work/source" apply "$tools/linux-sudo-prompt.patch.txt"

if [[ ! -f "$runtime" ]] || ! printf '%s  %s\n' "$runtime_sha" "$runtime" | sha256sum --status -c; then
  curl --fail --location --retry 3 \
    https://github.com/rustdesk/rustdesk/releases/download/1.5.3/rustdesk-1.5.3-x86_64.deb \
    -o "$runtime.part"
  printf '%s  %s\n' "$runtime_sha" "$runtime.part" | sha256sum -c
  mv "$runtime.part" "$runtime"
fi

export VCPKG_ROOT="$work/vcpkg"
export CARGO_NET_GIT_FETCH_WITH_CLI=true
export CARGO_PROFILE_RELEASE_LTO=thin
export CARGO_PROFILE_RELEASE_CODEGEN_UNITS=8
if ! git -C "$VCPKG_ROOT" rev-parse --verify HEAD >/dev/null 2>&1; then
  git init "$VCPKG_ROOT"
  git -C "$VCPKG_ROOT" fetch https://github.com/microsoft/vcpkg.git "$vcpkg_commit"
  git -C "$VCPKG_ROOT" checkout --detach FETCH_HEAD
fi
if [[ "$(git -C "$VCPKG_ROOT" rev-parse HEAD)" != "$vcpkg_commit" ]]; then
  echo "Unexpected vcpkg commit" >&2
  exit 1
fi
if [[ ! -x "$VCPKG_ROOT/vcpkg" ]]; then
  "$VCPKG_ROOT/bootstrap-vcpkg.sh" -disableMetrics
fi
mkdir -p "$work/triplets"
printf 'include("%s/triplets/x64-linux.cmake")\nset(VCPKG_BUILD_TYPE release)\n' "$VCPKG_ROOT" \
  > "$work/triplets/x64-linux.cmake"
cd "$work/source"
"$VCPKG_ROOT/vcpkg" install --triplet x64-linux --overlay-triplets="$work/triplets" \
  --x-install-root="$VCPKG_ROOT/installed"
cargo +1.90.0 build --locked --release --lib --features flutter,hwcodec,unix-file-copy-paste,atb-udp-only

python3 "$tools/package-linux-client.py" "$runtime" target/release/liblibrustdesk.so \
  "$work/source" "$output/ATB-RustDesk-$version-Linux-x64.deb"
