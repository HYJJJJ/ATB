import { readFile, writeFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root, releaseDirectory, runtimePackage, sha256, fileList, sourceMetadata } from './package-atb.js';

const require = createRequire(import.meta.url);
const bundledClientPath='modules/rustdesk/runtime/ATB-RustDesk.exe';
const rustDeskRelease = require('../modules/rustdesk/desktop/client-release.cjs');
const rustDeskArtifacts = {
  'rustdesk-windows': `ATB-RustDesk-${rustDeskRelease.bundledVersion}-Windows-x64.exe`,
  'rustdesk-linux': `ATB-RustDesk-${rustDeskRelease.linuxBundledVersion}-Linux-x64.deb`,
};
export function assertPublicBinary(content,filename){
  if(filename!==bundledClientPath||createHash('sha256').update(content).digest('hex')!==require('../modules/rustdesk/desktop/client-release.cjs').sha256)throw Error(`Public binary checksum rejected: ${filename}`);
}
const privatePath = /(?:^|\/)(?:data|certs|private|desktop-profile|voice-runtime|tts-runtime|qwen-tts-runtime|\.venv|venv|test-results|node_modules|exports|\.git)(?:\/|$)|(?:^|\/)release[^/]*\/|(?:^|\/)\.env(?:\.|$)|\.(?:log|pem|key|crt|cer|pfx|p12|dpapi|sqlite|db|onnx|exe|zip)$/i;
export function assertPublicSourcePath(filename) {
  if(filename===bundledClientPath)return;
  if (filename.includes('\\') || filename.startsWith('/') || filename.split('/').some(part => part === '..') || privatePath.test(filename)) throw Error(`Private or unsafe source path rejected: ${filename}`);
  const allowed = /^(?:package(?:-lock)?\.json|README\.md|LICENSE|\.gitignore|\.gitattributes|Start-ATB(?:-Desktop|-Native|-Service)?\.cmd)$/i.test(filename)
    || /^\.github\/workflows\/release\.yml$/.test(filename)
    || /^docs\/(?:MODULES|RELEASING|RELEASE|DEPLOYMENT|SECURITY|THIRD-PARTY)\.md$/.test(filename)
    || /^deploy\/[a-zA-Z0-9_.\/-]+$/.test(filename)
    || /^desktop\/(?:main|preload|module-host|service|trust|ui-source|tray|music|electron-builder|native-launch|native-permissions)\.cjs$|^desktop\/connect\.(?:js|css|html)$|^desktop\/(?:tray|media-(?:previous|next|pause|play))\.png$/.test(filename)
    || /^(?:server\/[^/]+\.js|public\/[^/]+\.(?:js|css|html|svg)|test\/[^/]+\.test\.js)$/.test(filename)
    || /^scripts\/(?:package-atb|release-atb|check|test-all|test-packaged-atb|test-local-desktop-ui|network|setup-cert)\.js$|^scripts\/start-desktop\.cjs$/.test(filename)
    || /^modules\/(?:assistant|freecamera|hardware|rustdesk|vpn)\/(?:module\.json|package(?:-lock)?\.json|README\.md)$/.test(filename)
    || /^modules\/freecamera\/(?:RECORDING-ARCHIVE\.md|archive\/(?:baidu|receiver|store|verify|worker)\.js|archive\/package\.json)$/.test(filename)
    || /^modules\/assistant\/docs\/licenses\/(?:node|pinyin-pro|dsh-pet|dsh-music-panel)\/(?:LICENSE(?:\.txt)?|provenance\.json)$/.test(filename)
    || /^modules\/assistant\/public\/vision\/(?:LICENSE|(?:tiny_face_detector_model|face_landmark_68_model)-shard1|face_recognition_model-shard[12])$/.test(filename)
    || /^modules\/rustdesk\/tools\/standalone-windows\.nsi$/.test(filename)
    || /^modules\/(?:assistant|freecamera|hardware|rustdesk|vpn)\/(?:server|desktop|public|test|scripts|assistant|deploy|tools)\/[a-zA-Z0-9_.\/-]+\.(?:[cm]?js|html|css|svg|py|sh|service|timer|json|md|txt|ps1|rs)$/.test(filename)
    || /^modules\/(?:assistant|freecamera|hardware|rustdesk|vpn)\/docs\/(?:[a-zA-Z0-9_.-]+\.md|licenses\/[a-zA-Z0-9_.-]+\.txt)$/.test(filename)
    || /^modules\/freecamera\/models\/(?:metadata\.json|README\.md|LICENSE(?:\.txt)?)$/.test(filename);
  if (!allowed && filename !== 'modules/assistant/assistant/chattts-speakers.f32') throw Error(`Source file is not explicitly public: ${filename}`);
}
export function assertPublicText(content, filename) {
  if (/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|(?:ssh-ed25519|ssh-rsa) [A-Za-z0-9+/]{80,}|(?:sk-[a-zA-Z0-9]{24,})/.test(content)) throw Error(`Credential material rejected: ${filename}`);
  // Documentation examples must use placeholders, loopback, private LAN, or RFC 5737 addresses.
  for (const match of content.matchAll(/(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g)) {
    const ip = match[0], parts = ip.split('.').map(Number);
    // The official Node license quotes a four-part zlib version, not a host.
    if (filename === 'modules/assistant/docs/licenses/node/LICENSE.txt' && ip === [1, 3, 2, 1].join('.')
      && content.includes(`version ${ip}, February`)) continue;
    // These routable addresses exercise the SSRF classifier; they are fixtures,
    // never configured production servers. Reserved ranges cannot test that branch.
    const classifierFixtures = [[8, 8, 8, 8], [1, 1, 1, 1], [93, 184, 216, 34]].map(parts => parts.join('.'));
    if (filename === 'modules/assistant/test/model-request.test.js' && classifierFixtures.includes(ip)
      || filename === 'modules/assistant/test/public-information-request.test.js' && ip === classifierFixtures[0]) continue;
    // The subscription generator uses AliDNS and Cloudflare public DoH endpoints.
    const publicDns = [[223, 5, 5, 5], [223, 6, 6, 6], [1, 1, 1, 1], [1, 0, 0, 1]].map(parts => parts.join('.'));
    if (filename === 'modules/vpn/deploy/service.js' && publicDns.includes(ip)) continue;
    if (parts.some(n => n > 255)) continue;
    if (parts[0] >= 224 || /^(?:127\.|10\.|192\.168\.|169\.254\.|192\.0\.[02]\.|198\.51\.100\.|203\.0\.113\.)/.test(ip) || parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31 || parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127 || parts[0] === 198 && [18, 19].includes(parts[1])) continue;
    // Version numbers like 0.6.0.1 are not network addresses.
    if (parts[0] === 0) continue;
    throw Error(`Public instance address rejected: ${filename}`);
  }
}
function git(args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  if (result.status !== 0) throw Error(`Git verification failed: ${args.slice(0, 2).join(' ')}`);
  return result.stdout.trim();
}
function gitBlob(sourceCommit, filename) {
  const result = spawnSync('git', ['show', `${sourceCommit}:${filename}`], { cwd: root, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  if (result.status !== 0) throw Error(`Source blob unavailable: ${filename}`);
  return result.stdout;
}
function packagedSource(filename, variant) {
  if (/^(?:LICENSE|docs\/THIRD-PARTY\.md)$/.test(filename)
    || /^(?:server\/[^/]+\.js|public\/[^/]+\.(?:js|css|html|svg|png|jpg))$/.test(filename)
    || /^desktop\/(?:(?:main|preload|module-host|service|trust|ui-source|tray|music|native-permissions)\.cjs|connect\.(?:js|css|html)|(?:tray|media-(?:previous|next|pause|play))\.png)$/.test(filename)
    || /^scripts\/(?:network|setup-cert)\.js$/.test(filename)) return true;
  if (variant !== 'full') return false;
  if(filename==='modules/assistant/desktop/windows-automation.ps1')return true;
  if(/^modules\/assistant\/server\/native\/(?:ui|settings-ui|camera-ui|assistant-ui|model-ui|music-ui|session-ui)\/package\.json$/.test(filename))return true;
  if (/^modules\/assistant\/public\/vision\//.test(filename)
    || /^modules\/assistant\/docs\/licenses\/(?:node|pinyin-pro|dsh-pet|dsh-music-panel)\/(?:LICENSE(?:\.txt)?|provenance\.json)$/.test(filename)) return true;
  return /^modules\/(?:assistant|freecamera|hardware|rustdesk|vpn)\/(?:module\.json|package\.json|README\.md)$/.test(filename)
    || /^modules\/(?:assistant|freecamera|hardware|rustdesk|vpn)\/(?:server|desktop|public|assistant)\/[^\s]+\.(?:[cm]?js|html|css|svg|png|jpg|py)$/.test(filename)
    || /^modules\/(?:assistant|freecamera|hardware|rustdesk|vpn)\/deploy\//.test(filename)
    || /^modules\/assistant\/(?:scripts\/(?:setup-(?:assistant-voice|local-tts)\.py|import-chattts-speakers\.py|download-local-tts\.js|setup-native-market\.js|build-native-pet\.js)|assistant\/(?:(?:local-tts-manifest|qwen-tts-capabilities)\.json|chattts-speakers\.(?:json|f32))|server\/volcengine-voices\.json|docs\/(?:THIRD-PARTY-VOICE|LOCAL-TTS-LICENSES)\.md|docs\/licenses\/[^/]+\.txt)$/.test(filename)
    || /^modules\/freecamera\/models\/(?:metadata\.json|README\.md|LICENSE(?:\.txt)?)$/.test(filename);
}
export async function verifyFirstPartyRuntime(appDir, { sourceCommit, variant, sourceFiles, readSource } = {}) {
  sourceFiles ||= git(['ls-tree', '-r', '--name-only', sourceCommit]).split('\n').filter(Boolean);
  readSource ||= filename => gitBlob(sourceCommit, filename);
  const expected = sourceFiles.filter(filename => packagedSource(filename, variant)).sort();
  const actual = (await fileList(appDir)).filter(filename => !filename.split('/').includes('node_modules') && !['package.json', 'build-info.json', 'modules/freecamera/models/yolox_tiny.onnx', 'modules/rustdesk/runtime/ATB-RustDesk.exe'].includes(filename));
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw Error(`Packaged first-party file set differs from source commit: ${variant}`);
  for (const filename of actual) {
    const committed = await readSource(filename), packed = await readFile(path.join(appDir, filename));
    if (!packed.equals(Buffer.from(committed))) throw Error(`Packaged runtime differs from source commit: ${filename}`);
  }
  const committedPackage = JSON.parse(String(await readSource('package.json')));
  const packedPackage = JSON.parse(await readFile(path.join(appDir, 'package.json'), 'utf8'));
  if (!isDeepStrictEqual(packedPackage, runtimePackage(committedPackage))) throw Error(`Packaged platform manifest differs from source commit: ${variant}`);
}
async function inventory(output) {
  return Promise.all(Object.entries(rustDeskArtifacts).map(async ([variant, file]) => {
    const filename = path.join(output, file);
    const { size } = await stat(filename);
    if (!size) throw Error('Empty RustDesk package: ' + file);
    return { variant, file, size, sha256: await sha256(filename) };
  }));
}
export async function createManifest(output, { sourceCommit = git(['rev-parse', 'HEAD']) } = {}) {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  output ||= releaseDirectory(pkg.version);
  const manifest = {
    product: 'ATB RustDesk',
    version: rustDeskRelease.bundledVersion,
    sourceCommit,
    artifacts: await inventory(output),
  };
  await writeFile(path.join(output, 'release-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  await writeFile(path.join(output, 'SHA256SUMS'), checksumText(manifest));
  return manifest;
}
function checksumText(manifest) {
  return manifest.artifacts.map(({ file, sha256 }) => sha256 + '  ' + file).join('\n') + '\n';
}
export async function verifyChecksums(output, manifest) {
  const actual = await readFile(path.join(output, 'SHA256SUMS'), 'utf8');
  if (actual !== checksumText(manifest)) throw Error('SHA256SUMS must match the two RustDesk packages');
}
export async function checkRelease(output) {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  output ||= releaseDirectory(pkg.version);
  const manifest = JSON.parse(await readFile(path.join(output, 'release-manifest.json'), 'utf8'));
  if (manifest.product !== 'ATB RustDesk' || manifest.version !== rustDeskRelease.bundledVersion) throw Error('Release version mismatch');
  if (manifest.sourceCommit !== sourceMetadata().sourceCommit) throw Error('Release source commit must be the clean current HEAD');
  if (!isDeepStrictEqual(manifest.artifacts, await inventory(output))) throw Error('RustDesk package integrity or metadata mismatch');
  await verifyChecksums(output, manifest);
  console.log('Release validation passed for both standalone RustDesk UDP-only packages.');
  return manifest;
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const outputIndex = process.argv.indexOf('--output');
  const output = outputIndex < 0 ? undefined : path.resolve(process.argv[outputIndex + 1]);
  if (process.argv[2] === 'manifest') await createManifest(output);
  else if (process.argv[2] === 'check') await checkRelease(output);
  else throw Error('Usage: node scripts/release-atb.js manifest|check [--output directory]');
}
