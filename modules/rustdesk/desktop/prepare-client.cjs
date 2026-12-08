const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { createWriteStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const clientRelease = require('./client-release.cjs');

function desktopFetch(url, options) {
  // Chromium's network stack follows the desktop system proxy configuration.
  // Plain Node fetch does not inherit Windows system proxy settings.
  try { const { net } = require('electron'); if (net?.fetch) return net.fetch(url, options); } catch {}
  return globalThis.fetch(url, options);
}

async function ensureClient(destination, { fetch: request = desktopFetch, release = clientRelease, signal } = {}) {
  signal?.throwIfAborted();
  const downloadSha256 = release.downloadSha256 ?? release.sha256;
  try {
    const bytes = await fs.readFile(destination);
    const checksum = createHash('sha256').update(bytes).digest('hex');
    if (checksum !== release.sha256 && checksum !== downloadSha256) throw Error('ATB RustDesk 文件校验失败，请移除损坏的客户端缓存后重试');
    return destination;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  await fs.mkdir(path.dirname(destination), { recursive: true });
  const partial = destination + '.' + randomUUID() + '.part';
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(90000);
    const downloadSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      let url = release.url;
      const headers = { 'User-Agent': 'ATB-RustDesk' };
      if (attempt === 1) {
        const meta = await request(`https://api.github.com/repos/HYJJJJ/ATB/releases/tags/${encodeURIComponent(release.tag)}`, { headers, signal: downloadSignal });
        if (!meta.ok) throw Error('GitHub 发行信息暂不可用');
        const asset = (await meta.json()).assets?.find(item => item.name === release.asset);
        if (!asset || !/^https:\/\/api\.github\.com\/repos\/HYJJJJ\/ATB\/releases\/assets\/\d+$/.test(asset.url)) throw Error('未找到指定的 ATB RustDesk 客户端');
        url = asset.url; headers.Accept = 'application/octet-stream';
      }
      const response = await request(url, { headers, signal: downloadSignal });
      if (!response.ok || !response.body) throw Error('客户端下载暂不可用');
      const hash = createHash('sha256'); let size = 0;
      const check = new Transform({ transform(chunk, _encoding, done) {
        size += chunk.length;
        if (size > 64 * 1024 * 1024) return done(Error('客户端文件大小异常'));
        hash.update(chunk); done(null, chunk);
      } });
      await pipeline(Readable.fromWeb(response.body), check, createWriteStream(partial, { flags: 'wx' }), { signal: downloadSignal });
      if (hash.digest('hex') !== downloadSha256) throw Error('ATB RustDesk 下载文件校验失败');
      signal?.throwIfAborted();
      await fs.rename(partial, destination);
      return destination;
    } catch (error) {
      lastError = error;
      await fs.rm(partial, { force: true });
      signal?.throwIfAborted();
    }
  }
  throw Error(/校验/.test(lastError?.message) ? lastError.message : 'ATB RustDesk 自动准备失败，请检查网络后再次点击打开客户端；也可通过页面备用下载链接获取同版本客户端');
}
module.exports = { ensureClient };
