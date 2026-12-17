import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import path from 'node:path';
import { sessionToken } from '../../../server/accounts.js';
import { json, readJson, RequestError } from './http.js';
import { legacyConnections } from './legacy-connections.js';
import { createLegacyMonitor } from './legacy-monitor.js';

async function existingSubscriptions(dataDir) {
  const file = path.join(dataDir, 'vpn', 'existing.json');
  const entries = await readFile(file, 'utf8').then(JSON.parse, error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return entries.filter(entry => {
    const url = typeof entry?.url === 'string' && URL.parse(entry.url);
    return typeof entry?.name === 'string' && entry.name.trim() && url?.protocol === 'https:' && !url.username && !url.password;
  }).map(({ name, url }) => ({ name, url, key: createHash('sha256').update(url).digest('hex').slice(0, 24) }));
}

export default async function createModule({ accounts, dataDir }) {
  const legacyMonitor = createLegacyMonitor(dataDir, () => existingSubscriptions(dataDir), legacyConnections);
  return {
    attach() { legacyMonitor.start(); },
    close() { return legacyMonitor.close(); },
    async handle(req, res, pathname) {
      if (!pathname.startsWith('/api/vpn/')) return false;
      if (!req.socket.encrypted) { json(res, 403, { error: '请从 ATB HTTPS 工作区打开 VPN 模块' }); return true; }
      const session = accounts.session(sessionToken(req));
      if (!session) { json(res, 401, { error: '请先登录 ATB' }); return true; }
      if (session.user.role !== 'admin') { json(res, 403, { error: '需要管理员权限' }); return true; }
      try {
        const route = pathname.slice('/api/vpn'.length);
        const remarks = /^\/(existing|subscriptions)\/([a-f0-9]{24})\/remarks$/.exec(route);
        if (remarks) {
          const [, type, id] = remarks;
          const folder = path.join(dataDir, 'vpn', 'remarks', type, id);
          const validSource = source => typeof source === 'string' && (isIP(source) || (type === 'existing' && source === 'local'));
          if (req.method === 'GET') {
            const files = await readdir(folder).catch(error => {
              if (error.code === 'ENOENT') return [];
              throw error;
            });
            const entries = await Promise.all(files.filter(file => /^[\da-f]{64}\.json$/.test(file)).map(async file => {
              try {
                const entry = JSON.parse(await readFile(path.join(folder, file), 'utf8'));
                if (validSource(entry?.source) && typeof entry.remark === 'string') return [entry.source, entry.remark];
              } catch (error) {
                if (error.code !== 'ENOENT') throw error;
              }
              return null;
            }));
            json(res, 200, { remarks: Object.fromEntries(entries.filter(Boolean)) });
            return true;
          }
          if (req.method !== 'PATCH') throw new RequestError(405, '请求方法不受支持');
          if (req.headers.origin !== 'https://' + req.headers.host) throw new RequestError(403, '请在 ATB 模块内提交操作');
          const { source, remark } = await readJson(req);
          if (!validSource(source) || typeof remark !== 'string' || remark.length > 80 || /[\u0000-\u001f\u007f]/.test(remark)) {
            throw new RequestError(400, '请输入不超过 80 字的单行备注');
          }
          const value = remark.trim();
          const file = path.join(folder, createHash('sha256').update(source).digest('hex') + '.json');
          if (value) {
            await mkdir(folder, { recursive: true });
            const temporary = file + '.' + randomUUID() + '.tmp';
            try {
              await writeFile(temporary, JSON.stringify({ source, remark: value }), { mode: 0o600, flag: 'wx' });
              await rename(temporary, file);
            } finally { await rm(temporary, { force: true }); }
          } else await rm(file, { force: true });
          json(res, 200, { remark: value });
          return true;
        }
        if (route === '/existing') {
          if (req.method !== 'GET') throw new RequestError(405, '请求方法不受支持');
          json(res, 200, { subscriptions: await existingSubscriptions(dataDir) });
          return true;
        }
        const legacy = /^\/existing\/([a-f0-9]{24})\/connections$/.exec(route);
        if (legacy) {
          if (req.method !== 'GET') throw new RequestError(405, '请求方法不受支持');
          if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) {
            throw new RequestError(403, '请在本机 ATB 中查看实时连接');
          }
          const snapshot = await legacyMonitor.get(legacy[1]);
          if (!snapshot) throw new RequestError(404, '订阅不存在');
          json(res, 200, snapshot);
          return true;
        }
        const list = route === '/subscriptions';
        const item = /^\/subscriptions\/[a-f0-9]{24}(?:\/(?:events|link))?$/.test(route);
        if (!list && !item) throw new RequestError(404, '接口不存在');
        if (!['GET', 'POST', 'PATCH'].includes(req.method)) throw new RequestError(405, '请求方法不受支持');
        const mutations = req.method === 'POST' || req.method === 'PATCH';
        if (mutations) {
          const ownOrigin = 'https://' + req.headers.host;
          if (req.headers.origin !== ownOrigin) throw new RequestError(403, '请在 ATB 模块内提交操作');
        }
        const file = path.join(dataDir, 'vpn', 'connection.json');
        const settings = await readFile(file, 'utf8').then(JSON.parse, error => {
          if (error.code === 'ENOENT') throw new RequestError(503, 'VPN 服务尚未配置，请参阅模块部署说明');
          throw error;
        });
        const origin = URL.parse(settings.origin);
        if (!origin || origin.origin !== settings.origin || !['https:', 'http:'].includes(origin.protocol)
          || (origin.protocol === 'http:' && origin.hostname !== '127.0.0.1') || !/^[A-Za-z0-9_-]{32,128}$/.test(settings.token)) {
          throw new RequestError(503, 'VPN 服务连接配置无效');
        }
        const response = await fetch(origin.origin + '/admin' + route, {
          method: req.method, redirect: 'error', signal: AbortSignal.timeout(8000),
          headers: { Authorization: 'Bearer ' + settings.token, ...(mutations && { 'Content-Type': 'application/json' }) },
          ...(mutations && { body: JSON.stringify(await readJson(req)) }),
        });
        json(res, response.status, await response.json());
      } catch (error) {
        json(res, error.status || 502, { error: error.status ? error.message : '无法读取 VPN 服务，请检查连接配置和服务状态' });
      }
      return true;
    },
  };
}
