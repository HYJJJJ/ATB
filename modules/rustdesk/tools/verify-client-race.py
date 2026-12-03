"""Compile extracted upstream Rust connection selectors, not a Windows client.

Use a fresh output directory, an unmodified pinned client.rs, and optionally the
ATB patch. No network, installation, running-client or server changes occur.
"""
import argparse
import hashlib
import pathlib
import shutil
import subprocess

PINNED_SHA256 = "2904bf5eb82a1f617599dfbbb2a29edcd00d9ca3e8658365a17901c243a58fdc"


def block(source, marker):
    start = source.index(marker)
    opening = source.index("{", start)
    depth = 1
    end = opening + 1
    while depth:
        depth += (source[end] == "{") - (source[end] == "}")
        end += 1
    return source[start:end]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=pathlib.Path)
    parser.add_argument("output", type=pathlib.Path)
    parser.add_argument("--dependency-lock", type=pathlib.Path, required=True)
    parser.add_argument("--patch", type=pathlib.Path)
    args = parser.parse_args()
    raw = args.source.read_bytes()
    if hashlib.sha256(raw).hexdigest() != PINNED_SHA256:
        parser.error("client.rs does not match pinned upstream source")
    args.output.mkdir(parents=True, exist_ok=False)
    target = args.output / "src"
    target.mkdir()
    (target / "client.rs").write_bytes(raw)
    if args.patch:
        with args.patch.open("rb") as patch:
            subprocess.run(["patch", "--batch", "--fuzz=0", "-p1"],
                           cwd=args.output, stdin=patch, check=True)
    source = (target / "client.rs").read_text(encoding="utf-8")
    helper = block(source, "async fn race_transports_prefer_webrtc")
    start = source.index("        if has_webrtc_offerer", source.index("let fallback_fut"))
    end = source.index("\n    fn is_expected_webrtc_ice_candidate", start)
    outer = source[start:end].rstrip().removesuffix("}").rstrip()
    outer = outer.replace("Self::relay_fallback_delay_ms()", "2500")
    # Only the final legacy RelayResponse else branch; WebRTC branch stays upstream.
    relay_race = source.index("let race_result = if let Some(webrtc)")
    legacy_start = source.index("\n                        } else {\n", relay_race)
    legacy = block(source[legacy_start:], "} else {")
    inner = legacy[legacy.index("{") + 1:-1]
    inner = inner.replace("interface.is_policy_relay()", "policy_relay")
    inner = inner.replace("Self::relay_fallback_delay_ms()", "2500")
    upstream_tests = block(source, "mod webrtc_race_tests")
    upstream_tests = upstream_tests.replace("use hbb_common::{", "use crate::hbb_common::{")
    tests = (pathlib.Path(__file__).resolve().parents[1] / "test" / "client-race.rs").read_text()
    header = """#![cfg(test)]
use anyhow::{anyhow, bail};
use futures::future::{select_ok, BoxFuture};
use tokio::time::{Duration, Instant};
type ResultType<T> = anyhow::Result<T>;
mod hbb_common {
    pub use anyhow;
    pub use futures;
    pub use tokio;
    pub type ResultType<T> = anyhow::Result<T>;
}
type Transport = (&'static str, (), (), bool);
type Attempt = ((&'static str, bool, (), (), &'static str), (i32, String), bool);
"""
    wrappers = """
async fn outer(preferred_fut: BoxFuture<'_, ResultType<Attempt>>, fallback_fut: BoxFuture<'_, ResultType<Attempt>>) -> ResultType<Attempt> {
    let has_webrtc_offerer = false;
    let udp = (Some(()), None::<()>);
""" + outer + "\n}\n" + """
async fn inner(mut connect_futures: Vec<BoxFuture<'_, ResultType<Transport>>>, policy_relay: bool) -> ResultType<Transport> {
""" + inner + "\n}\n"
    (target / "lib.rs").write_text(header + helper + wrappers + upstream_tests + tests, encoding="utf-8")
    (args.output / "Cargo.toml").write_text("""[package]
name = "atb-client-race-check"
version = "0.1.0"
edition = "2021"
[dependencies]
anyhow = "1"
futures = "0.3"
log = "0.4"
tokio = { version = "1", features = ["rt", "macros", "time", "test-util"] }
""", encoding="utf-8")
    (args.output / "Cargo.lock").write_bytes(args.dependency_lock.read_bytes())
    cargo = shutil.which("cargo") or str(pathlib.Path.home() / ".cargo" / "bin" / "cargo")
    raise SystemExit(subprocess.run([cargo, "+1.90.0", "test", "--offline"],
                                   cwd=args.output).returncode)


if __name__ == "__main__":
    main()
