const path = require('node:path');
const fs = require('node:fs');

// A linked checkout contains code, not another copy of the user's account,
// connection profile or installed voice models. Resolve its main checkout
// without evaluating git configuration or relying on a machine-specific path.
function mainCheckout(projectRoot) {
  try {
    const git = fs.readFileSync(path.join(projectRoot, '.git'), 'utf8');
    const match = /^gitdir:\s*(.+)\s*$/m.exec(git);
    if (!match) return null;
    const directory = path.resolve(projectRoot, match[1].trim());
    const common = path.resolve(directory, fs.readFileSync(path.join(directory, 'commondir'), 'utf8').trim());
    if (path.basename(common) !== '.git') return null;
    return path.dirname(common);
  } catch { return null; }
}

function resolveNativeLaunch({ projectRoot, env = process.env, isolated = false }) {
  const explicit = env.ATB_DATA_DIR || env.FREECAMERA_DATA_DIR;
  const primary = mainCheckout(projectRoot);
  const dataRoot = explicit ? path.resolve(explicit) : isolated ? path.join(projectRoot, 'native-preview')
    : primary && fs.existsSync(path.join(primary, 'data')) ? primary : projectRoot;
  const launchEnv = { ...env, ATB_NATIVE_ASSISTANT: '1', ATB_DATA_DIR: dataRoot,
    HTTPS_PORT: env.HTTPS_PORT || '19443', HTTP_PORT: env.HTTP_PORT || '19080' };
  // Electron checks whether this variable exists; an empty value still selects
  // Node mode and leaves require('electron').app undefined.
  for (const key of Object.keys(launchEnv)) if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete launchEnv[key];
  return {
    dataRoot,
    env: launchEnv,
  };
}

module.exports = { mainCheckout, resolveNativeLaunch };

if (require.main === module) {
  const { spawnSync } = require('node:child_process');
  const projectRoot = path.resolve(__dirname, '..');
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--isolated')) {
    console.error('Usage: Start-ATB-Native.cmd [--isolated]'); process.exitCode = 1;
  } else {
    const launch = resolveNativeLaunch({ projectRoot, isolated: args.includes('--isolated') });
    console.log(args.includes('--isolated') ? '[ATB] Starting isolated native preview.' : '[ATB] Using existing ATB account, connection and voice data.');
    const setup = spawnSync(process.execPath, ['modules/assistant/scripts/setup-native-market.js'], { cwd: projectRoot, env: launch.env, stdio: 'inherit', windowsHide: true });
    if (setup.status !== 0 || setup.error) process.exitCode = setup.status || 1;
    else {
      const app = spawnSync(process.execPath, ['node_modules/electron/cli.js', '.'], { cwd: projectRoot, env: launch.env, stdio: 'inherit', windowsHide: true });
      process.exitCode = app.status || (app.error ? 1 : 0);
    }
  }
}
