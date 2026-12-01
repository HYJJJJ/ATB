"""Package a committed ATB RustDesk tree and verified Windows runtime inputs."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import zipfile


def sha256(file):
    with file.open('rb') as stream:
        digest = hashlib.sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runtime', type=Path, required=True)
    parser.add_argument('--dll', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    source = Path(__file__).resolve().parents[2]
    revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=source, text=True).strip()
    dirty = subprocess.check_output(['git', 'status', '--porcelain'], cwd=source, text=True)
    if dirty.strip():
        parser.error('Commit the public source before packaging.')
    runtime = args.runtime.resolve(strict=True)
    dll = args.dll.resolve(strict=True)
    reference = json.loads((source / 'atb/runtime-reference.json').read_text(encoding='utf-8'))
    version = reference['version']
    if args.output.exists():
        parser.error('Output directory already exists; choose a new directory.')
    # Validate every input before writing any package output.
    for item in reference['files']:
        if item['path'] == 'librustdesk.dll':
            continue
        original = (runtime / item['path']).resolve(strict=True)
        original.relative_to(runtime)
        if sha256(original) != item['sha256']:
            parser.error('Official runtime file differs: ' + item['path'])
    args.output.mkdir(parents=True)
    name = 'ATB-RustDesk-' + version + '-Windows-x64'
    folder = args.output / name
    client = folder / 'client'
    manifest = {key: value for key, value in reference.items() if key != 'files'}
    manifest.update(sourceCommit=revision, sourceBranch='ATB_Rustdesk', files=[])
    for item in reference['files']:
        original = dll if item['path'] == 'librustdesk.dll' else runtime / item['path']
        target = client / item['path']
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(original, target)
        manifest['files'].append(dict(path=item['path'], sha256=sha256(target)))
    for origin, target in (
        ('atb/Start-ATB-RustDesk.ps1', 'Start-ATB-RustDesk.ps1'),
        ('atb/Start-ATB-RustDesk.cmd', 'Start-ATB-RustDesk.cmd'),
        ('atb/Inspect-P2P.ps1', 'Inspect-P2P.ps1'),
        ('atb/USER-GUIDE.md', 'README.md'),
        ('atb/VALIDATION.md', 'VALIDATION.md'),
        ('atb/THIRD-PARTY-NOTICES.md', 'THIRD-PARTY-NOTICES.md'),
        ('LICENCE', 'LICENCE'),
    ):
        shutil.copyfile(source / origin, folder / target)
    (folder / 'P2P-build.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    archive = args.output / (name + '.zip')
    with zipfile.ZipFile(archive, 'x', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as package:
        for file in sorted(folder.rglob('*')):
            if file.is_file():
                package.write(file, name + '/' + file.relative_to(folder).as_posix())
    with zipfile.ZipFile(archive) as package:
        assert package.testzip() is None
        for item in manifest['files']:
            data = package.read(name + '/client/' + item['path'])
            assert hashlib.sha256(data).hexdigest() == item['sha256']
    print(json.dumps(dict(archive=str(archive.resolve()), sha256=sha256(archive),
                         bytes=archive.stat().st_size, sourceCommit=revision,
                         version=version, runtimeFiles=len(manifest['files']))))


if __name__ == '__main__':
    main()
