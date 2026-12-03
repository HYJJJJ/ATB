import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const { resolveNativeLaunch } = createRequire(import.meta.url)('../desktop/native-launch.cjs');

test('native launcher uses main checkout data and preserves explicit/isolated paths', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'atb-launch-'));
  try {
    const primary = path.join(root, 'primary'), linked = path.join(root, 'linked');
    const admin = path.join(primary, '.git', 'worktrees', 'linked');
    await mkdir(admin, { recursive: true }); await mkdir(path.join(primary, 'data'));
    await mkdir(linked); await writeFile(path.join(linked, '.git'), 'gitdir: ' + admin + '\n');
    await writeFile(path.join(admin, 'commondir'), '../..\n');
    const normal = resolveNativeLaunch({ projectRoot: linked, env: {} });
    assert.equal(normal.dataRoot, primary);
    assert.equal(normal.env.ATB_DATA_DIR, primary);
    assert.equal(normal.env.ATB_NATIVE_ASSISTANT, '1');
    assert.equal(resolveNativeLaunch({ projectRoot: linked, env: {}, isolated: true }).dataRoot, path.join(linked, 'native-preview'));
    const explicit = path.join(root, 'custom');
    const custom = resolveNativeLaunch({ projectRoot: linked, env: { ATB_DATA_DIR: explicit, HTTPS_PORT: '25443' }, isolated: true });
    assert.equal(custom.dataRoot, explicit); assert.equal(custom.env.HTTPS_PORT, '25443');
    assert.equal(resolveNativeLaunch({ projectRoot: linked, env: { FREECAMERA_DATA_DIR: explicit } }).dataRoot, explicit);
    assert.equal(resolveNativeLaunch({ projectRoot: primary, env: {} }).dataRoot, primary);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('native launcher removes the Electron Node-mode flag, including inherited empty values', () => {
  for (const value of ['1', '']) {
    const inherited = { ELECTRON_RUN_AS_NODE: value, PATH: process.env.PATH };
    const launch = resolveNativeLaunch({ projectRoot: process.cwd(), env: inherited, isolated: true });
    assert.equal(Object.hasOwn(launch.env, 'ELECTRON_RUN_AS_NODE'), false);
    assert.equal(inherited.ELECTRON_RUN_AS_NODE, value, 'the parent environment is not mutated');
  }
});

test('native launch environment runs the real Electron binary in desktop mode', () => {
  const require = createRequire(import.meta.url);
  const launch = resolveNativeLaunch({ projectRoot: process.cwd(), env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, isolated: true });
  const child = spawnSync(require('electron'), ['--version'], { env: launch.env, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(child.error, undefined);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout.trim(), 'v' + require('electron/package.json').version);
});
