import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, writeFile, rm, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const script = fileURLToPath(new URL('../deploy/Enable-UDP-P2P.ps1', import.meta.url));
async function fixture(t, initial) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atb-udp-profile-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'RustDesk', 'config');
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, 'RustDesk_local.toml');
  const identity = path.join(directory, 'RustDesk2.toml');
  await writeFile(identity, '[options]\ncustom-rendezvous-server = "fixture-host"\n');
  if (initial !== undefined) await writeFile(file, initial);
  async function invoke(action, active = false) {
    // Replace only OS process discovery inside this isolated PowerShell process.
    // Real parsing/writing/locking/backups run unchanged against temporary APPDATA.
    const discovery = active ? '[pscustomobject]@{ SessionId = [Diagnostics.Process]::GetCurrentProcess().SessionId }' : '@()';
    const command = `function Get-Process { ${discovery} }; & '${script.replaceAll("'", "''")}' -Action ${action}`;
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
      { env: { ...process.env, APPDATA: root }, windowsHide: true, timeout: 15000 });
    assert.equal(await readFile(identity, 'utf8'), '[options]\ncustom-rendezvous-server = "fixture-host"\n');
    return JSON.parse(stdout.replace(/^\uFEFF/, ''));
  }
  return { file, invoke };
}

test('UDP profile creates local options with byte-exact absence restoration', { skip: process.platform !== 'win32' }, async t => {
  const { file, invoke } = await fixture(t);
  assert.deepEqual((await invoke('Inspect')).options, {});
  await assert.rejects(access(file));
  const applied = await invoke('Apply');
  assert.deepEqual(applied.options, { 'enable-udp-punch': 'Y', 'enable-ipv6-punch': 'Y' });
  assert.equal(applied.relayFallbackPreserved, true);
  assert.equal(applied.realP2PVerified, false);
  await invoke('Apply');
  await invoke('Restore');
  await assert.rejects(access(file));
});

test('UDP profile preserves other tables and original bytes on restore', { skip: process.platform !== 'win32' }, async t => {
  const initial = '\uFEFFremote_id = "fixture"\r\n[options]\r\n"enable-udp-punch" = "N"\r\nlang = "cn"\r\n[flutter]\r\nwindow = "fixture-json"\r\n';
  const { file, invoke } = await fixture(t, initial);
  await invoke('Apply');
  const result = await readFile(file, 'utf8');
  assert.ok(result.indexOf("enable-ipv6-punch = 'Y'") < result.indexOf('[flutter]'));
  assert.match(result, /window = "fixture-json"/);
  assert.match(result, /lang = "cn"/);
  assert.equal((result.match(/enable-udp-punch/g) || []).length, 1);
  await invoke('Restore');
  assert.equal(await readFile(file, 'utf8'), initial);
});

test('UDP profile refuses active user sessions and later settings edits', { skip: process.platform !== 'win32' }, async t => {
  const { file, invoke } = await fixture(t, '[options]\n');
  await assert.rejects(invoke('Apply', true), /Exit RustDesk from its tray menu/);
  assert.equal(await readFile(file, 'utf8'), '[options]\n');
  await invoke('Apply');
  const edited = (await readFile(file, 'utf8')) + '# later edit\n';
  await writeFile(file, edited);
  for (const action of ['Apply', 'Restore']) await assert.rejects(invoke(action), /refusing to overwrite later edits/);
  assert.equal(await readFile(file, 'utf8'), edited);
});

test('UDP profile rejects ambiguous TOML before writing', { skip: process.platform !== 'win32' }, async t => {
  for (const initial of [
    '[options]\nenable-udp-punch = "N"\n"enable-udp-punch" = "Y"\n',
    'text = """\n[options]\n"""\n', '[options]\n[options]\n',
    'options = { "enable-udp-punch" = "N" }\n',
    '["options"]\nenable-udp-punch = "N"\n',
  ]) {
    const { file, invoke } = await fixture(t, initial);
    await assert.rejects(invoke('Apply'), /Unsupported|Duplicate/);
    assert.equal(await readFile(file, 'utf8'), initial);
  }
});
