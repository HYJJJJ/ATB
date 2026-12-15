import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

from client_profile import profile


CORE_VERSION = "1.5.3-atb.p2p1"
DEB_VERSION = "1.5.3+atb.p2p1+udp.only-2"
MAX_GLIBC = (2, 31)
RUNTIME_SHA256 = "81096d2f65fd43352540c351bca15bb0712a2a6f9efa4c95e9fff25cb97b3b81"


def output(*args):
    return subprocess.check_output(args, text=True)


def ffi_exports(library):
    symbols = output("nm", "-D", "--defined-only", "--format=posix", library)
    return {line.split()[0] for line in symbols.splitlines() if not line.startswith("hwcodec_")}


def verify_glibc(bundle):
    for binary in (bundle / "rustdesk", *sorted((bundle / "lib").glob("*.so"))):
        versions = output("readelf", "--version-info", binary)
        required = {tuple(map(int, version.split(".")))
                    for version in re.findall(r"Name: GLIBC_(\d+(?:\.\d+)+)\b", versions)}
        if required and max(required) > MAX_GLIBC:
            version = ".".join(map(str, max(required)))
            raise SystemExit(f"{binary.name} needs glibc {version}; rebuild on Ubuntu 20.04")


def package(runtime, core, source, destination):
    if hashlib.sha256(runtime.read_bytes()).hexdigest() != RUNTIME_SHA256:
        raise SystemExit("Official RustDesk DEB checksum mismatch")
    defaults = profile()
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmpdir:
        temporary = Path(tmpdir)
        root = temporary / "package"
        subprocess.run(["dpkg-deb", "--raw-extract", runtime, root], check=True)
        bundle = root / "usr/share/rustdesk"
        library = bundle / "lib/librustdesk.so"
        required = ffi_exports(library)
        missing = required - ffi_exports(core)
        if not required or missing:
            raise SystemExit("RustDesk Flutter ABI mismatch: " + ", ".join(sorted(missing)))
        binary = core.read_bytes()
        if b"UDP-only mode: no direct UDP connection could be established" not in binary:
            raise SystemExit("RustDesk Linux core was not built with UDP-only enabled")
        if not all(value.encode("ascii") in binary for value in defaults.values()):
            raise SystemExit("RustDesk core is missing the embedded public connection settings")
        shutil.copyfile(core, library)
        verify_glibc(bundle)
        linked = subprocess.check_output(["ldd", library], text=True, env={
            **os.environ, "LD_LIBRARY_PATH": str(bundle / "lib"),
        })
        if "not found" in linked:
            raise SystemExit("RustDesk Linux shared library dependencies are missing")
        if output(bundle / "rustdesk", "--version").strip() != CORE_VERSION:
            raise SystemExit("RustDesk Linux runner did not report the patched core version")

        preinst = root / "DEBIAN/preinst"
        shutil.copyfile(Path(__file__).with_name("linux-client-preinst.sh"), preinst)
        prerm = root / "DEBIAN/prerm"
        script = prerm.read_text()
        # Upgrades stop the running service in preinst and start it in postinst.
        # Keep the existing unit and its enablement in place between those steps.
        script = script.replace("    remove|upgrade)", "    remove)", 1)
        script = script.replace("rm /etc/systemd/system/rustdesk.service",
                                "rm -f /etc/systemd/system/rustdesk.service", 1)
        prerm.write_text(script)
        control = root / "DEBIAN/control"
        fields = control.read_text()
        fields = re.sub(r"^Version: 1\.5\.3$", f"Version: {DEB_VERSION}", fields, flags=re.M)
        fields = fields.replace("Depends: ", "Depends: libc6 (>= 2.31), ", 1)
        fields = fields.replace("Description: A remote control software.",
                                "Description: ATB RustDesk with UDP-only direct connections.")
        control.write_text(fields)
        doc = root / "usr/share/doc/rustdesk"
        doc.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source / "LICENCE", doc / "copyright")
        shutil.copyfile(Path(__file__).with_name("linux-client-defaults.txt"), doc / "linux-client-defaults.txt")
        shutil.copyfile(Path(__file__).with_name("linux-sudo-prompt.patch.txt"), doc / "linux-sudo-prompt.patch.txt")
        udp_patch = Path(__file__).resolve().parent.parent / "deploy/client-udp-only-1.5.3.patch.txt"
        shutil.copyfile(udp_patch, doc / udp_patch.name)
        commit = output("git", "-C", source, "rev-parse", "HEAD").strip()
        (doc / "ATB-SOURCE").write_text(
            f"RustDesk core: https://github.com/HYJJJJ/ATB/tree/{commit}\n"
            "The ATB Linux build scripts add the public connection defaults at build time.\n"
            f"Apply {udp_patch.name} and build with atb-udp-only enabled.\n"
            "See linux-sudo-prompt.patch.txt for the Linux authorization prompt fix.\n"
            f"Official 1.5.3 Linux Flutter bundle SHA-256: {RUNTIME_SHA256}\n"
        )
        manifest = root / "DEBIAN/md5sums"
        manifest.write_text("".join(
            f"{hashlib.md5(file.read_bytes()).hexdigest()}  {file.relative_to(root)}\n"
            for file in sorted((root / "usr").rglob("*")) if file.is_file() and not file.is_symlink()
        ))
        artifact = temporary / destination.name
        subprocess.run(["dpkg-deb", "--root-owner-group", "-Zxz", "--build", root, artifact], check=True)
        artifact.replace(destination)


if __name__ == "__main__":
    if len(sys.argv) != 5:
        raise SystemExit("Usage: package-linux-client.py OFFICIAL_DEB CORE_SO SOURCE_DIRECTORY OUTPUT_DEB")
    package(*(Path(argument).resolve() for argument in sys.argv[1:]))
