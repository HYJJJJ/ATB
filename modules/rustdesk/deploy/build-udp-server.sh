#!/usr/bin/env bash
# Build the ATB compatibility fork locally. Does not connect to a production host.
set -euo pipefail
test "$#" = 1 || { echo 'Usage: build-udp-server.sh NEW_BUILD_DIRECTORY' >&2; exit 2; }
build_dir="$1"
test ! -e "$build_dir" || { echo 'Build directory must not exist' >&2; exit 2; }
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
command -v cargo >/dev/null
command -v cc >/dev/null
command -v pkg-config >/dev/null
command -v patch >/dev/null
mkdir -p -- "$build_dir"
build_dir="$(cd -- "$build_dir" && pwd)"
cd -- "$build_dir"
curl --fail --location --retry 2 --proto '=https' --tlsv1.2 \
  https://codeload.github.com/rustdesk/rustdesk-server/tar.gz/73523b31cfd25d77dee862e6fc9f5e1fb5e485ef -o server.tar.gz
curl --fail --location --retry 2 --proto '=https' --tlsv1.2 \
  https://codeload.github.com/rustdesk/hbb_common/tar.gz/83419b6549636ee39dacef7776c473f5802e08d6 -o common.tar.gz
printf '%s\n' \
  '69c52161a12bf172d115bc55fb300a80775fd6b1cc0b9c0799852fbd0b8b9818  server.tar.gz' \
  '5049b824df2567106907e22ae048f6b45bb9551a8eac5eac125571b87a826d6a  common.tar.gz' | sha256sum -c -
mkdir source
tar -xzf server.tar.gz --strip-components=1 -C source
tar -xzf common.tar.gz --strip-components=1 -C source/libs/hbb_common
cd source
patch --batch --fuzz=0 -p1 < "$script_dir/udp-p2p-1.1.16.patch.txt"
cargo +1.90.0 build --locked --release --bin hbbs
mkdir ../artifacts
cp target/release/hbbs ../artifacts/hbbs
../artifacts/hbbs --version > ../artifacts/version.txt
sha256sum ../artifacts/hbbs "$script_dir/udp-p2p-1.1.16.patch.txt" Cargo.lock > ../artifacts/build.sha256
cargo +1.90.0 --version > ../artifacts/toolchain.txt
rustc +1.90.0 --version >> ../artifacts/toolchain.txt
cp Cargo.lock ../artifacts/Cargo.lock
cp LICENSE ../artifacts/LICENSE
echo "ATB UDP build ready: $build_dir/artifacts"
