const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

function checkNodeVersion(nodeVersion = process.versions.node) {
  if (Number(nodeVersion.split('.')[0]) < 22) throw Error('Please install Node.js 22 or newer, then run Start-ATB-Desktop.cmd again.');
}

function updateSource({ root, run, env, log }) {
  if (!fs.existsSync(path.join(root, '.git'))) return false;
  const gitEnv = { ...env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
  const git = (args, options) => run('git', args, { cwd: root, env: gitEnv, windowsHide: true, encoding: 'utf8', ...options });
  const skip = reason => {
    log(`[ATB] ${reason} Starting current source.`);
    return false;
  };
  const branch = git(['symbolic-ref', '--quiet', 'HEAD']);
  if (branch.error?.code === 'ENOENT') return skip('Git is unavailable.');
  if (branch.status !== 0) return skip('No checked-out Git branch to update.');
  const branchRef = branch.stdout.trim();
  const tracking = git(['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)', '--', branchRef]);
  const [remote, remoteRef, upstream] = tracking.stdout?.trim().split('\0') ?? [];
  if (tracking.status !== 0 || !remote || !remoteRef || !upstream) return skip('This branch has no configured upstream.');

  log('[ATB] Checking for source updates...');
  const fetch = git(['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--', remote, remoteRef], { timeout: 15000 });
  if (fetch.status !== 0) return skip(fetch.error?.code === 'ETIMEDOUT' ? 'Source update check timed out.' : 'Could not fetch source updates.');
  const target = git(['rev-parse', '--verify', upstream + '^{commit}']);
  if (target.status !== 0) return skip('Could not read the fetched source revision.');
  const revision = target.stdout.trim();
  const local = git(['rev-parse', '--verify', 'HEAD']);
  if (local.status !== 0) return skip('Could not read the current source revision.');
  const current = local.stdout.trim();
  const distance = git(['rev-list', '--left-right', '--count', `${current}...${revision}`]);
  if (distance.status !== 0) return skip('Could not compare local and upstream revisions.');
  const [ahead, behind] = distance.stdout.trim().split(/\s+/).map(Number);
  if (!behind) return skip(ahead ? 'Local source already includes the upstream revision.' : 'Source is up to date.');
  if (ahead) return skip('The local branch and upstream have diverged.');

  const status = git(['status', '--porcelain', '--untracked-files=normal']);
  if (status.status !== 0) return skip('Could not check for local source changes.');
  if (status.stdout.trim()) return skip('Source updates are available. Local changes need to be saved before updating.');
  const active = git(['symbolic-ref', '--quiet', 'HEAD']);
  if (active.status !== 0 || active.stdout.trim() !== branchRef) return skip('The checked-out branch changed during the update check.');
  const merged = git(['merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', '--quiet', '--', revision]);
  if (merged.status !== 0) return skip('Could not fast-forward local source.');
  log(`[ATB] Updated source to ${revision.slice(0, 12)}.`);
  return true;
}

function prepareDesktop({ root, run = spawnSync, env = process.env, platform = process.platform, arch = process.arch, nodeVersion = process.versions.node, log = console.log }) {
  checkNodeVersion(nodeVersion);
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
      const npmArgs = ['ci', '--include=dev', '--include=optional', '--no-audit', '--no-fund'];
      // cmd.exe is required for npm.cmd. All its command arguments are fixed;
      // shell:true plus an argument array triggers Node DEP0190.
      invoke(platform === 'win32' ? (env.ComSpec || 'cmd.exe') : 'npm', platform === 'win32' ? ['/d', '/s', '/c', 'npm.cmd', ...npmArgs] : npmArgs, folder, installEnv);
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
    // Keep the official package's pinned checksums, including for mirror downloads.
    for (const key of Object.keys(installEnv)) if (/^(?:npm_config_)?electron_use_remote_checksums$/i.test(key)) delete installEnv[key];
    const customSource = Object.keys(installEnv).some(key => /(?:^|_)electron_(?:mirror|nightly_?mirror|custom_?(?:dir|filename|version))$/i.test(key) && installEnv[key]);
    const sources = customSource ? [installEnv, installEnv] : [
      { ...installEnv, ELECTRON_MIRROR: 'https://npmmirror.com/mirrors/electron/', ELECTRON_CUSTOM_DIR: '{{ version }}' },
      installEnv,
    ];
    let installed = false;
    for (const [index, sourceEnv] of sources.entries()) {
      const label = customSource ? 'configured source' : index === 0 ? 'npmmirror' : 'official GitHub';
      log(`[ATB] Electron download ${index + 1}/${sources.length}: ${label} (SHA256 verification enabled).`);
      const result = run(process.execPath, [path.join(electron, 'install.js')], { cwd: root, env: sourceEnv, windowsHide: true, stdio: 'inherit', timeout: 300000 });
      if (!result.error && result.status === 0) {
        if (!electronReady()) throw Error('Electron installation is incomplete. Check the download error above and run this script again.');
        installed = true; break;
      }
      log(`[ATB] Electron download failed${result.error?.code === 'ETIMEDOUT' ? ' (5 minute timeout)' : ''}.${index + 1 < sources.length ? ' Retrying...' : ''}`);
    }
    if (!installed) throw Error('Electron download failed. Check your network/proxy or set ELECTRON_MIRROR, then run Start-ATB-Desktop.cmd again. Completed npm dependencies are kept.');
  }
}

function startDesktop(options = {}) {
  const root = options.root || path.resolve(__dirname, '..');
  const args = options.args || [];
  if (args.some(arg => !['--isolated', '--setup-only'].includes(arg))) throw Error('Usage: Start-ATB-Desktop.cmd [--isolated] [--setup-only]');
  checkNodeVersion(options.nodeVersion);
  const run = options.run || spawnSync, log = options.log || console.log;
  const env = { ...(options.env || process.env) };
  const restarted = env.ATB_SOURCE_UPDATE_REEXEC === '1';
  delete env.ATB_SOURCE_UPDATE_REEXEC;
  if (!restarted && updateSource({ root, run, env, log })) {
    log('[ATB] Restarting the launcher.');
    const result = run(process.execPath, [path.join(root, 'scripts/start-desktop.cjs'), ...args], {
      cwd: root, env: { ...env, ATB_SOURCE_UPDATE_REEXEC: '1' }, windowsHide: true, stdio: 'inherit',
    });
    if (result.error || result.status !== 0) throw Error(result.error?.message || `Updated launcher exited with code ${result.status}.`);
    return;
  }
  prepareDesktop({ ...options, root, env });
  if (args.includes('--setup-only')) return;
  env.ATB_NATIVE_ASSISTANT = '1';
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[key];
  log('[ATB] Starting DeepSeek Harness with embedded ATB tools from this checkout.');
  const result = run(process.execPath, [path.join(root, 'desktop/native-launch.cjs'), ...args], { cwd: root, env, windowsHide: true, stdio: 'inherit' });
  if (result.error || result.status !== 0) throw Error(result.error?.message || `DSH exited with code ${result.status}. See the error above.`);
}

module.exports = { prepareDesktop, startDesktop };
if (require.main === module) {
  const args = process.argv.slice(2);
  try {
    if (args.length === 1 && args[0] === '--update-only') {
      updateSource({ root: path.resolve(__dirname, '..'), run: spawnSync, env: process.env, log: console.log });
    } else {
      startDesktop({ args });
    }
  }
  catch (error) { console.error('[ATB] ' + error.message); process.exitCode = 1; }
}
