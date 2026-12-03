const path = require('node:path');
const fs = require('node:fs');
const childProcess = require('node:child_process');
const { createHash } = require('node:crypto');
const clientRelease = require('./client-release.cjs');
const { ensureClient } = require('./prepare-client.cjs');
const { ensureWindowsService } = require('./windows-service.cjs');

function validateRemoteId(value) {
  if (typeof value !== 'string' || !/^[0-9 ]{6,30}$/.test(value)) throw Error('请输入 6 至 20 位数字的 RustDesk ID');
  const id = value.replaceAll(' ', '');
  if (!/^[0-9]{6,20}$/.test(id)) throw Error('请输入 6 至 20 位数字的 RustDesk ID');
  return id;
}
function clientCandidates(env = process.env) {
  const candidates = [];
  for (const root of [env.ProgramW6432 || env.ProgramFiles, env['ProgramFiles(x86)']]) if (typeof root === 'string' && /^[a-z]:\\/i.test(root)) candidates.push(path.win32.join(root, 'RustDesk', 'rustdesk.exe'));
  if (typeof env.LOCALAPPDATA === 'string' && /^[a-z]:\\/i.test(env.LOCALAPPDATA)) {
    candidates.push(path.win32.join(env.LOCALAPPDATA, 'Programs', 'RustDesk', 'rustdesk.exe'), path.win32.join(env.LOCALAPPDATA, 'RustDesk', 'rustdesk.exe'));
  }
  return [...new Set(candidates)];
}
function createDesktopModule({ prepareClient = ensureClient } = {}) {
  let closed = false, servicePreparation = null, clientPreparation = null;
  const preparationAbort = new AbortController();
  const bundle = path.join(__dirname, '../runtime', clientRelease.file);
  const findClient = () => process.platform !== 'win32' ? undefined : fs.existsSync(bundle) ? bundle : clientCandidates().find(candidate => fs.existsSync(candidate));
  const start = (executable, args, wait = false) => new Promise((resolve, reject) => {
    const child = childProcess.execFile(executable, args, { shell: false, windowsHide: false, detached: true, maxBuffer: 65536 }, error => {
      if (wait) error ? reject(Error('ATB RustDesk 启动或校验失败，请检查客户端提示')) : resolve();
    });
    for (const stream of [child.stdout, child.stderr]) { stream?.removeAllListeners('data'); stream?.resume(); }
    child.stdin?.end();
    child.once('error', () => reject(Error('无法启动 RustDesk，请检查客户端安装状态')));
    child.once('spawn', () => { child.unref(); if (!wait) resolve(); });
  });
  async function launch(args) {
    if (closed) throw Error('RustDesk 模块已关闭');
    let executable = findClient();
    if (!executable && process.platform === 'win32' && process.arch === 'x64') {
      if (!clientPreparation) clientPreparation = prepareClient(bundle, { signal: preparationAbort.signal }).finally(() => { clientPreparation = null; });
      await clientPreparation;
      if (closed) throw Error('RustDesk 模块已关闭');
      executable = findClient();
    }
    if (!executable) return { launched: false, installed: false, error: '当前系统不支持 ATB RustDesk Windows x64 客户端。' };
    if (executable === bundle) {
      if (createHash('sha256').update(fs.readFileSync(bundle)).digest('hex') !== clientRelease.sha256) throw Error('ATB RustDesk 文件校验失败，请重新获取 ATB 客户端');
      // The verified launcher restores a running copy and validates its native
      // files. It never overwrites or stops an unrelated installed client.
      await start(bundle, [], true);
      if (closed) throw Error('RustDesk 模块已关闭');
      if (args.length) {
        if (!process.env.LOCALAPPDATA) throw Error('无法确定 RustDesk 用户目录');
        const unpacked = path.join(process.env.LOCALAPPDATA, 'ATB', 'RustDesk', clientRelease.version, 'client', 'rustdesk.exe');
        if (!fs.existsSync(unpacked)) throw Error('ATB RustDesk 展开后未找到客户端');
        await start(unpacked, args);
      }
      return { launched: true, installed: true, version: clientRelease.version, portable: true };
    }
    if (!servicePreparation) {
      servicePreparation = ensureWindowsService(executable).finally(() => { servicePreparation = null; });
    }
    await servicePreparation;
    if (closed) throw Error('RustDesk 模块已关闭');
    await start(executable, args);
    return { launched: true, installed: true };
  }
  return {
    handlers: {
      async status() { const client = findClient(); return { supported: process.platform === 'win32', canPrepare: process.platform === 'win32' && process.arch === 'x64', installed: Boolean(client), portable: client === bundle, version: client === bundle ? clientRelease.version : null, configurationMethod: 'manual' }; },
      async open() { return launch([]); },
      async connect(_owner, options = {}) { const id = validateRemoteId(options.id); return launch(['--connect', id]); }
    },
    close() { closed = true; preparationAbort.abort(); }
  };
}
module.exports = { createDesktopModule, validateRemoteId, clientCandidates };
