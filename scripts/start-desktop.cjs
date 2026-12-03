const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

function prepareDesktop({ root, run = spawnSync, env = process.env, platform = process.platform, arch = process.arch, nodeVersion = process.versions.node, log = console.log }) {
  if (Number(nodeVersion.split('.')[0]) < 22) throw Error('Please install Node.js 22 or newer, then run Start-ATB-Desktop.cmd again.');
  if (!fs.existsSync(path.join(root, 'modules/assistant/package-lock.json'))) throw Error('Assistant source is missing. Download or clone the complete main branch, including modules/assistant.');
  function invoke(command, args, cwd, childEnv, shell = false) {
    const result = run(command, args, { cwd, env: childEnv, shell, windowsHide: true, stdio: 'inherit' });
    if (result.error || result.status !== 0) throw Error(`Setup failed: ${path.basename(command)} ${args.join(' ')}${result.error ? ': ' + result.error.message : ` (exit ${result.status})`}`);
  }
  for (const relative of ['', 'modules/assistant']) {
    const folder = path.join(root, relative);
    const manifestText = fs.readFileSync(path.join(folder, 'package.json'), 'utf8');
    const lockText = fs.readFileSync(path.join(folder, 'package-lock.json'), 'utf8');
    const manifest = JSON.parse(manifestText), lock = JSON.parse(lockText);
    const fingerprint = createHash('sha256').update(JSON.stringify([manifestText, lockText, platform, arch, nodeVersion.split('.')[0]])).digest('hex');
    const marker = path.join(folder, 'node_modules/.atb-source-lock');
    const dependenciesReady = () => Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).every(name => {
      try { return JSON.parse(fs.readFileSync(path.join(folder, 'node_modules', name, 'package.json'), 'utf8')).version === lock.packages['node_modules/' + name].version; }
      catch { return false; }
    });
    let previous;
    try { previous = fs.readFileSync(marker, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (previous !== fingerprint || !dependenciesReady()) {
      log(`[ATB] Preparing locked dependencies: ${relative || 'platform'} (first run or source update).`);
      // Install Electron explicitly below so npm cannot leave an ambiguous
      // half-downloaded runtime, and keep dev tools even under NODE_ENV=production.
      const installEnv = { ...env, ELECTRON_SKIP_BINARY_DOWNLOAD: '1' };
      invoke(platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--include=dev', '--include=optional', '--no-audit', '--no-fund'], folder, installEnv, platform === 'win32');
      if (!dependenciesReady()) throw Error(`Dependency installation is incomplete: ${relative || 'platform'}. Run this script again to retry.`);
      fs.writeFileSync(marker, fingerprint);
    }
  }
  const electron = path.join(root, 'node_modules/electron');
  const version = JSON.parse(fs.readFileSync(path.join(electron, 'package.json'), 'utf8')).version;
  const electronReady = () => {
    try {
      const binary = fs.readFileSync(path.join(electron, 'path.txt'), 'utf8').trim();
      return fs.statSync(path.join(electron, 'dist', binary)).size > 0
        && fs.readFileSync(path.join(electron, 'dist/version'), 'utf8').trim().replace(/^v/, '') === version;
    } catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
  };
  if (!electronReady()) {
    log(`[ATB] Preparing Electron ${version}. Keep the network connected.`);
    const installEnv = { ...env }; delete installEnv.ELECTRON_SKIP_BINARY_DOWNLOAD; delete installEnv.ELECTRON_RUN_AS_NODE;
    invoke(process.execPath, [path.join(electron, 'install.js')], root, installEnv);
    if (!electronReady()) throw Error('Electron installation is incomplete. Check the download error above and run this script again.');
  }
}

function startDesktop(options = {}) {
  const root = options.root || path.resolve(__dirname, '..');
  const args = options.args || [];
  if (args.some(arg => !['--isolated', '--setup-only'].includes(arg))) throw Error('Usage: Start-ATB-Desktop.cmd [--isolated] [--setup-only]');
  prepareDesktop({ ...options, root });
  if (args.includes('--setup-only')) return;
  const env = { ...(options.env || process.env), ATB_NATIVE_ASSISTANT: '1' };
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[key];
  (options.log || console.log)('[ATB] Starting DeepSeek Harness with embedded ATB tools from this checkout.');
  const result = (options.run || spawnSync)(process.execPath, [path.join(root, 'desktop/native-launch.cjs'), ...args.filter(arg => arg !== '--setup-only')], { cwd: root, env, windowsHide: true, stdio: 'inherit' });
  if (result.error || result.status !== 0) throw Error(result.error?.message || `DSH exited with code ${result.status}. See the error above.`);
}

module.exports = { prepareDesktop, startDesktop };
if (require.main === module) {
  try { startDesktop({ args: process.argv.slice(2) }); }
  catch (error) { console.error('[ATB] ' + error.message); process.exitCode = 1; }
}
