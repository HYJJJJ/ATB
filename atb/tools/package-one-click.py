"""Wrap the verified release ZIP in a no-console Windows portable EXE."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--package', type=Path, required=True)
    parser.add_argument('--package-sha256', required=True)
    parser.add_argument('--makensis', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--local-build', action='store_true', help='Build from uncommitted source for local use')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    if not args.local_build and subprocess.check_output(['git', 'status', '--porcelain'], cwd=root).strip():
        parser.error('Commit the public packaging source before building.')
    revision = None if args.local_build else subprocess.check_output(
        ['git', 'rev-parse', 'HEAD'], cwd=root, text=True).strip()
    package = args.package.resolve(strict=True)
    if digest(package) != args.package_sha256.lower():
        parser.error('Release ZIP does not match the expected SHA256.')
    output = args.output.resolve()
    if output.exists():
        parser.error('Output EXE already exists.')
    reference = json.loads((root / 'atb/runtime-reference.json').read_text(encoding='utf-8'))
    version = reference['version']
    prefix = f'ATB-RustDesk-{version}-Windows-x64/'
    docs = {'Start-ATB-RustDesk.ps1', 'Start-ATB-RustDesk.cmd', 'Inspect-P2P.ps1',
            'README.md', 'VALIDATION.md', 'THIRD-PARTY-NOTICES.md', 'LICENCE', 'P2P-build.json'}
    expected = {prefix + f'client/{f["path"]}' for f in reference['files']}
    expected.update(prefix + name for name in docs)
    with zipfile.ZipFile(package) as archive:
        if archive.testzip() is not None or set(archive.namelist()) != expected or len(archive.infolist()) != len(expected):
            parser.error('ZIP must contain only the complete public release package.')
        manifest = json.loads(archive.read(prefix + 'P2P-build.json'))
        assert manifest['version'] == version
        assert {f['path']: f['sha256'] for f in manifest['files']} == {
            f['path']: f['sha256'] for f in reference['files']}
        for f in manifest['files']:
            assert hashlib.sha256(archive.read(prefix + 'client/' + f['path'])).hexdigest() == f['sha256']
        # The EXE carries the existing, already released core; no extra user files.
        output.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='atb-rustdesk-exe-') as tmp:
            stage = Path(tmp)
            archive.extractall(stage)
            payload = stage / prefix.rstrip('/')
            # Launcher fixes can wrap the already verified core without rebuilding it.
            shutil.copyfile(root / 'atb/Start-ATB-RustDesk.ps1', payload / 'Start-ATB-RustDesk.ps1')
            shutil.copyfile(root / 'atb/USER-GUIDE.md', payload / 'README.md')
            copying = args.makensis.resolve(strict=True).parent.parent / 'COPYING'
            shutil.copyfile(copying, payload / 'NSIS-LICENSE.txt')
            (payload / 'one-click-build.json').write_text(json.dumps({
                'version': version, 'packagingCommit': revision,
                'runtimeSourceCommit': manifest['sourceCommit'],
                'originalZipSha256': digest(package),
                'launcherSha256': digest(payload / 'Start-ATB-RustDesk.ps1'),
                'launcherRevision': 3,
            }, indent=2) + '\n', encoding='utf-8')
            subprocess.run([
                str(args.makensis.resolve()), '/V2',
                f'/DOUTPUT_EXE={output}', f'/DPACKAGE_DIR={payload}',
                f'/DCLIENT_VERSION={version}',
                f'/DCLIENT_ICON={root / "flutter/windows/runner/resources/app_icon.ico"}',
                f'/DLAUNCHER_SCRIPT={payload / "Start-ATB-RustDesk.ps1"}',
                str(root / 'atb/windows/one-click.nsi'),
            ], check=True)
    print(json.dumps({'file': str(output), 'bytes': output.stat().st_size,
                      'sha256': digest(output), 'packagingCommit': revision,
                      'runtimeSourceCommit': manifest['sourceCommit']}))


if __name__ == '__main__':
    main()
