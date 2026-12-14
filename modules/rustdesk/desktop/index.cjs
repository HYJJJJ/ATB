const path = require('node:path');
const fs = require('node:fs');
const childProcess = require('node:child_process');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const clientRelease = require('./client-release.cjs');
const { ensureClient } = require('./prepare-client.cjs');
const { ensureWindowsService } = require('./windows-service.cjs');
const { restoreWindowsWindow, enableWindowsIncoming } = require('./windows-window.cjs');
const { readLocalConfiguration } = require('./local-configuration.cjs');

function bundleVersion(file) {
  const checksum = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (checksum === clientRelease.sha256) return clientRelease.bundledVersion;
  if (checksum === clientRelease.downloadSha256) return clientRelease.version;
  return null;
}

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
function createDesktopModule({
  prepareClient = ensureClient, restoreWindow = restoreWindowsWindow, enableIncoming = enableWindowsIncoming,
  readConfiguration = readLocalConfiguration, window, services,
} = {}) {
  let closed = false, servicePreparation = null, clientPreparation = null, bundledLaunch = null, openTask = null;
  const preparationAbort = new AbortController();
  const bundle = path.join(__dirname, '../runtime', clientRelease.file);
  const findClient = () => process.platform !== 'win32' ? undefined : fs.existsSync(bundle) ? bundle : clientCandidates().find(candidate => fs.existsSync(candidate));
  function localPage(owner) {
    const contents = window?.()?.webContents;
    const origin = services?.()?.local?.origin;
    if (closed || !contents || contents.id !== owner || contents.isDestroyed() || !origin) return null;
    const url = URL.parse(contents.getURL());
    if (url?.origin !== origin) return null;
    const rustdeskPage = url.pathname === '/modules/rustdesk/';
    const embeddedHost = process.env.ATB_NATIVE_ASSISTANT === '1' && url.pathname === '/modules/assistant/native.html';
    return rustdeskPage || embeddedHost ? contents : null;
  }
  const start = (executable, args, wait = false) => new Promise((resolve, reject) => {
    const child = childProcess.execFile(executable, args, { shell: false, windowsHide: false, detached: true, maxBuffer: 65536 }, error => {
      if (!wait) return;
      if (!error) return resolve();
      const exitCode = Number.isInteger(error.code) ? `（退出码 ${error.code}）` : '';
      reject(Error(`ATB RustDesk 启动或校验失败${exitCode}，请检查客户端提示`));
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
      if (!bundledLaunch) {
        const version = bundleVersion(bundle);
        if (!version) throw Error('ATB RustDesk 文件校验失败，请重新获取 ATB 客户端');
        // Open and Connect share extraction and main-window startup.
        bundledLaunch = start(bundle, [], true).then(() => version).finally(() => { bundledLaunch = null; });
      }
      const version = await bundledLaunch;
      if (closed) throw Error('RustDesk 模块已关闭');
      if (args.length) {
        if (!process.env.LOCALAPPDATA) throw Error('无法确定 RustDesk 用户目录');
        const unpacked = path.join(process.env.LOCALAPPDATA, 'ATB', 'RustDesk', version, 'client', 'rustdesk.exe');
        if (!fs.existsSync(unpacked)) throw Error('ATB RustDesk 展开后未找到客户端');
        await start(unpacked, args);
      }
      return { launched: true, installed: true, version, portable: true };
    }
    if (!servicePreparation) {
      servicePreparation = ensureWindowsService(executable).finally(() => { servicePreparation = null; });
    }
    await servicePreparation;
    if (closed) throw Error('RustDesk 模块已关闭');
    await start(executable, args);
    return { launched: true, installed: true };
  }
  async function openClient() {
    const signal = preparationAbort.signal;
    const reopened = process.platform === 'win32' && !bundledLaunch && await restoreWindow(signal);
    if (closed) throw Error('RustDesk 模块已关闭');
    const result = reopened ? { launched: true, installed: true, reopened: true } : await launch([]);
    if (!result.launched) return result;

    const configuration = await readConfiguration();
    if (closed) throw Error('RustDesk 模块已关闭');
    if (!configuration) return result;
    if (!configuration.incomingStopped) return { ...result, incomingEnabled: true };

    const started = await enableIncoming(signal).catch(() => false);
    const deadline = Date.now() + (started ? 4500 : 0);
    do {
      if (closed) throw Error('RustDesk 模块已关闭');
      const current = await readConfiguration();
      if (closed) throw Error('RustDesk 模块已关闭');
      if (current?.incomingStopped === false) return { ...result, incomingEnabled: true };
      if (Date.now() >= deadline) break;
      await delay(150, undefined, { signal });
    } while (true);
    throw Error('RustDesk 窗口已打开，但未能自动开启接收远控。请在客户端底部点击「启动服务」。');
  }
  return {
    handlers: {
      async status() {
        const client = findClient();
        const portable = client === bundle;
        const version = portable ? bundleVersion(bundle) : null;
        return { supported: process.platform === 'win32', canPrepare: process.platform === 'win32' && process.arch === 'x64', installed: Boolean(client), portable, version, configurationMethod: 'manual' };
      },
      async localConfiguration(owner) {
        if (process.platform !== 'win32') return null;
        const contents = localPage(owner);
        if (!contents) return null;
        const source = contents.getURL();
        const config = await readConfiguration();
        return localPage(owner) === contents && contents.getURL() === source ? config : null;
      },
      async copyConfiguration(owner, { text } = {}) {
        if (!localPage(owner) || typeof text !== 'string' || !text || text.length > 1024 || text.includes('\0')) return false;
        require('electron').clipboard.writeText(text);
        return true;
      },
      async open(owner) {
        if (closed) throw Error('RustDesk 模块已关闭');
        if (window && !localPage(owner)) throw Error('请在 ATB 远控页面打开 RustDesk');
        if (!openTask) openTask = openClient().finally(() => { openTask = null; });
        return openTask;
      },
      async connect(_owner, options = {}) { const id = validateRemoteId(options.id); return launch(['--connect', id]); }
    },
    close() { closed = true; preparationAbort.abort(); }
  };
}
module.exports = { createDesktopModule, validateRemoteId, clientCandidates };
