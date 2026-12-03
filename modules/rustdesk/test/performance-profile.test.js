import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, writeFile, rm, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const script = fileURLToPath(new URL('../deploy/Optimize-Windows-Client.ps1', import.meta.url));
async function fixture(t, initial) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atb-rustdesk-profile-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'RustDesk', 'config');
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, 'RustDesk_default.toml');
  const identity = path.join(directory, 'RustDesk.toml');
  await writeFile(identity, 'password = "untouched-test-value"\n');
  if (initial !== undefined) await writeFile(file, initial);
  async function invoke(action, extra = []) {
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Action', action, ...extra], { env: { ...process.env, APPDATA: root }, timeout: 15000, windowsHide: true });
    assert.equal(await readFile(identity, 'utf8'), 'password = "untouched-test-value"\n');
    return JSON.parse(stdout.replace(/^\uFEFF/, ''));
  }
  return { file, invoke };
}

test('controller profile creates official defaults and restores an originally absent file', { skip: process.platform !== 'win32' }, async t => {
  const { file, invoke } = await fixture(t);
  assert.equal((await invoke('Inspect')).configured, false);
  await assert.rejects(access(file));
  const applied = await invoke('Apply');
  assert.equal(applied.action, 'applied');
  assert.deepEqual(applied.options, { 'image-quality': 'custom', 'custom-image-quality': '40', 'custom-fps': '60', 'codec-preference': 'h265', i444: 'N' });
  assert.equal((await invoke('Inspect')).options['custom-fps'], '60');
  await invoke('Apply');
  await invoke('Restore');
  await assert.rejects(access(file));
});

test('existing unrelated display options survive tuning and restore is byte exact', { skip: process.platform !== 'win32' }, async t => {
  const original = '\uFEFF# user defaults\r\n[options]\r\nview-style = "adaptive"\r\n"custom-fps" = "30"\r\ncodec-preference = \'h264\'\r\n';
  const { file, invoke } = await fixture(t, original);
  await invoke('Apply', ['-Codec', 'auto']);
  const modified = await readFile(file, 'utf8');
  assert.match(modified, /view-style = "adaptive"/);
  assert.match(modified, /codec-preference = 'auto'/);
  assert.equal((modified.match(/custom-fps/g) || []).length, 1);
  await invoke('Restore');
  assert.equal(await readFile(file, 'utf8'), original);
});

test('subsequent user edits prevent reapply and rollback from overwriting them', { skip: process.platform !== 'win32' }, async t => {
  const { file, invoke } = await fixture(t, '[options]\n');
  await invoke('Apply');
  const edited = (await readFile(file, 'utf8')) + 'view-style = "adaptive"\n';
  await writeFile(file, edited);
  for (const action of ['Apply', 'Restore']) await assert.rejects(invoke(action), /changed after tuning/i);
  assert.equal(await readFile(file, 'utf8'), edited);
});

test('unexpected TOML layout is rejected before any settings are rewritten', { skip: process.platform !== 'win32' }, async t => {
  for (const initial of ['[options]\ncustom-fps = "30"\n"custom-fps" = "45"\n', '[options]\ncustom-fps = """30"""\n', 'options = { custom-fps = "30" }\n']) {
    const { file, invoke } = await fixture(t, initial);
    await assert.rejects(invoke('Apply'), /Unsupported default configuration/i);
    assert.equal(await readFile(file, 'utf8'), initial);
  }
});
