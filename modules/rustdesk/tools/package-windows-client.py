import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from client_profile import profile


def package(makensis, destination):
    tools = Path(__file__).resolve().parent
    settings = profile()
    module = tools.parent
    release = json.loads(subprocess.check_output([
        "node", "-p", "JSON.stringify(require('./desktop/client-release.cjs'))",
    ], cwd=module))
    client = module / "runtime" / release["file"]
    if hashlib.sha256(client.read_bytes()).hexdigest() != release["sha256"]:
        raise SystemExit("Bundled ATB RustDesk Windows checksum mismatch")

    destination.mkdir(parents=True, exist_ok=True)
    final = destination / f'ATB-RustDesk-{release["bundledVersion"]}-Windows-x64.exe'
    with tempfile.TemporaryDirectory(dir=destination) as temporary:
        work = Path(temporary)
        for name in ("start-standalone-windows.ps1", "standalone-windows.nsi"):
            shutil.copyfile(tools / name, work / name)
        shutil.copyfile(client, work / "ATB-RustDesk.exe")
        (work / "RustDesk2.toml").write_text("[options]\n" + "".join(
            f"{key} = {json.dumps(value)}\n" for key, value in settings.items()
        ), encoding="utf-8")
        subprocess.run([makensis, "/V2", "standalone-windows.nsi"], cwd=work, check=True)
        (work / "standalone.exe").replace(final)
    print(final.name)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: package-windows-client.py MAKENSIS OUTPUT_DIRECTORY")
    package(sys.argv[1], Path(sys.argv[2]).resolve())
