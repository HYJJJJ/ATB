import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { json, readJson, RequestError } from '../server/http.js';
import { engineId, parseEngineLog, status, Store, subscriptionId } from './store.js';

function authorized(value, token) {
  if (typeof value !== 'string') return false;
  const received = Buffer.from(value);
  const expected = Buffer.from('Bearer ' + token);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

const idPattern = '[a-f0-9]{24}';

function display(item, live) {
  const { secret, link, events, sources, connectionVersion, ...info } = item;
  return { ...info, status: status(item), online: live?.online ?? null,
    uploadBps: live?.uploadBps ?? null, downloadBps: live?.downloadBps ?? null };
}

function subscriptionName(item) {
  return item.name.toWellFormed().replace(/[\x00-\x1f\x7f]/g, ' ').trim() || 'ATB VPN';
}

function subscriptionDisposition(name) {
  const safe = name.replace(/[\\/]/g, '-');
  const fallback = safe.replace(/[^a-zA-Z0-9 ._-]/g, '').trim() || 'ATB VPN';
  const encoded = encodeURIComponent(safe).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

function hysteriaProxy(item, node, name, defaultUp, defaultDown) {
  const proxy = { name, type: 'hysteria2', server: node.host, port: node.port,
    password: item.secret, sni: node.sni || node.host, udp: true };
  if (node.obfs) Object.assign(proxy, { obfs: 'salamander', 'obfs-password': node.obfs });
  const up = item.upMbps ?? defaultUp;
  const down = item.downMbps ?? defaultDown;
  if (up) proxy.up = up + ' Mbps';
  if (down) proxy.down = down + ' Mbps';
  return proxy;
}

function splitRouting(node, group) {
  const version = isIP(node.host);
  const directNode = version ? `IP-CIDR${version === 6 ? '6' : ''},${node.host}/${version === 6 ? 128 : 32},DIRECT,no-resolve`
    : `DOMAIN,${node.host},DIRECT`;
  const domesticDns = ['https://223.5.5.5/dns-query', 'https://223.6.6.6/dns-query'];
  return {
    'geox-url': {
      geosite: 'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat',
      mmdb: 'https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/country.mmdb',
    },
    dns: {
      enable: true, ipv6: false, 'enhanced-mode': 'redir-host', 'use-hosts': true,
      nameserver: ['https://1.1.1.1/dns-query#' + group, 'https://1.0.0.1/dns-query#' + group],
      'nameserver-policy': { 'geosite:private': 'system', 'geosite:cn': domesticDns },
      'proxy-server-nameserver': domesticDns,
      'direct-nameserver': domesticDns,
      'direct-nameserver-follow-policy': true,
    },
    rules: [directNode, 'IP-CIDR,127.0.0.0/8,DIRECT,no-resolve', 'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve',
      'IP-CIDR,172.16.0.0/12,DIRECT,no-resolve', 'IP-CIDR,192.168.0.0/16,DIRECT,no-resolve',
      'IP-CIDR,169.254.0.0/16,DIRECT,no-resolve', 'IP-CIDR6,::1/128,DIRECT,no-resolve',
      'IP-CIDR6,fe80::/10,DIRECT,no-resolve', 'IP-CIDR6,fc00::/7,DIRECT,no-resolve',
      'GEOSITE,private,DIRECT', 'GEOSITE,cn,DIRECT', 'GEOSITE,geolocation-!cn,' + group,
      'GEOIP,CN,DIRECT', 'MATCH,' + group],
  };
}

function subscription(item, node) {
  if (item.profile === 'racknerd') return racknerdProfile(item, node);
  const title = subscriptionName(item);
  const name = /^(?:DIRECT|REJECT|REJECT-DROP|PASS|COMPATIBLE|GLOBAL)$/i.test(title) ? 'ATB · ' + title : title;
  const group = name === 'VPN' ? 'ATB VPN' : 'VPN';
  return { mode: 'rule', ...splitRouting(node, group), proxies: [hysteriaProxy(item, node, name)], 'proxy-groups': [
    { name: group, type: 'select', proxies: [name] },
  ] };
}

function racknerdProfile(item, node) {
  const group = 'RackNerd';
  const parallel = '多线程下载 · 三路均衡';
  const fastest = '最低延迟 · 自动选择';
  const streaming = '流媒体 · 自动调速';
  const download = '高速下载 · ' + (item.downMbps ?? 600) + ' Mbps 目标';
  const lanes = ['单路连接', '均衡成员 · 2', '均衡成员 · 3'];
  const check = { url: 'https://www.gstatic.com/generate_204', interval: 600, timeout: 5000, lazy: true };
  return {
    'mixed-port': 7890, 'allow-lan': false, mode: 'rule', 'log-level': 'warning', ipv6: true,
    ...splitRouting(node, group),
    tun: { enable: false, stack: 'gvisor', 'auto-route': true, 'strict-route': true,
      'auto-detect-interface': true, 'dns-hijack': ['any:53', 'tcp://any:53'] },
    proxies: [
      ...lanes.map(name => hysteriaProxy(item, node, name, 50, 100)),
      hysteriaProxy(item, node, streaming), hysteriaProxy(item, node, download, undefined, 600),
    ],
    'proxy-groups': [
      { name: group, type: 'select', proxies: [parallel, streaming, download, lanes[0], fastest] },
      { name: parallel, type: 'load-balance', strategy: 'round-robin', proxies: lanes, ...check },
      { name: fastest, type: 'url-test', proxies: [streaming, download, lanes[0]], ...check },
    ],
  };
}

export async function createService(settings, { launch = spawn, request = fetch } = {}) {
  const origin = new URL(settings.publicOrigin);
  if (origin.protocol !== 'https:' || origin.origin !== settings.publicOrigin
    || !/^[A-Za-z0-9_-]{32,128}$/.test(settings.adminToken)
    || !/^[A-Za-z0-9_-]{32,128}$/.test(settings.statsToken)
    || !settings.node?.host || !Number.isInteger(settings.node.port) || settings.node.port < 1 || settings.node.port > 65535
    || !Number.isInteger(settings.statsPort) || settings.statsPort < 1 || settings.statsPort > 65535
    || !Number.isInteger(settings.port) || settings.port < 0 || settings.port > 65535) {
    throw Error('VPN service configuration invalid');
  }
  const store = await Store.open(settings.dataFile);
  const engine = randomBytes(16).toString('hex');
  const startedAt = Date.now();
  let live = null;
  let freshAt = 0;
  const pending = [];
  const sessions = new Map();
  const observedSources = new Map();
  let child;
  let timer;
  let stopping = false;
  let sampleJob;
  const stats = async (endpoint, body) => {
    const response = await request('http://127.0.0.1:' + settings.statsPort + endpoint, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: settings.statsToken, ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }), signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) throw Error('VPN statistics unreachable');
    if (!body) return response.json();
  };

  async function sample() {
    const [totals, online] = await Promise.all([stats('/traffic'), stats('/online')]);
    const counts = new Map();
    const blocked = [];
    for (const [connectionId, count] of Object.entries(online)) {
      const id = subscriptionId(connectionId);
      const item = store.data.subscriptions[id];
      if (!item || count <= 0) continue;
      counts.set(id, (counts.get(id) ?? 0) + Number(count));
      if (engineId(item) !== connectionId) blocked.push(connectionId);
    }
    const events = pending.slice();
    const observations = [...observedSources.values()];
    const currentSources = new Map();
    for (const [id, addresses] of sessions) {
      const clients = [...addresses.values()].flat();
      if (clients.length === (counts.get(id) ?? 0)) {
        currentSources.set(id, new Set(clients));
        for (const sourceIp of currentSources.get(id)) observations.push({ id, sourceIp, at: Date.now() });
      }
    }
    const rates = await store.collect(engine, totals, events, observations);
    pending.splice(0, events.length);
    for (const observation of observations) {
      const key = observation.id + '/' + observation.sourceIp;
      if (observedSources.get(key) === observation) observedSources.delete(key);
    }
    live = Object.fromEntries(Object.keys(store.data.subscriptions).map(id => [
      id, { uploadBps: 0, downloadBps: 0, ...rates[id], online: counts.get(id) ?? 0,
        sources: currentSources.get(id) },
    ]));
    for (const item of Object.values(store.data.subscriptions)) {
      const connectionId = engineId(item);
      if (status(item) !== 'active' && online[connectionId] > 0) blocked.push(connectionId);
    }
    if (blocked.length) await stats('/kick', blocked);
    freshAt = Date.now();
  }

  function poll() {
    if (stopping) return;
    sampleJob = sample().catch(() => { live = null; }).finally(() => {
      sampleJob = null;
      if (!stopping && Date.now() - (freshAt || startedAt) > 20000) fail();
      if (!stopping) timer = setTimeout(poll, 1500);
    });
  }

  const server = createServer(async (req, res) => {
    try {
      const pathname = (req.url || '').split('?')[0];
      if (pathname === '/engine/auth' && req.method === 'POST') {
        const { auth } = await readJson(req);
        const item = freshAt > Date.now() - 6000 && store.auth(auth);
        json(res, 200, item ? { ok: true, id: engineId(item) } : { ok: false });
        return;
      }
      const download = /^\/sub\/([a-f0-9]{64})$/.exec(pathname);
      if (download && ['GET', 'HEAD'].includes(req.method)) {
        const item = store.link(download[1]);
        if (!item) throw new RequestError(404, '订阅链接不可用');
        const headers = { 'Content-Type': 'text/yaml; charset=utf-8', 'Cache-Control': 'no-store',
          'Content-Disposition': subscriptionDisposition(subscriptionName(item)),
          'Referrer-Policy': 'no-referrer' };
        headers['Subscription-Userinfo'] = [
          'upload=' + item.upload, 'download=' + item.download,
          ...(item.quotaBytes ? ['total=' + item.quotaBytes] : []),
          ...(item.expiresAt ? ['expire=' + Math.floor(item.expiresAt / 1000)] : []),
        ].join('; ');
        res.writeHead(200, headers);
        // JSON preserves names and credentials without YAML interpolation.
        res.end(req.method === 'HEAD' ? undefined : JSON.stringify(subscription(item, settings.node), null, 2));
        return;
      }
      if (!pathname.startsWith('/admin/')) throw new RequestError(404, '接口不存在');
      if (!authorized(req.headers.authorization, settings.adminToken)) throw new RequestError(401, '管理员认证失败');
      if (pathname === '/admin/subscriptions') {
        if (req.method === 'GET') {
          json(res, 200, { engineOnline: live !== null, subscriptions: Object.values(store.data.subscriptions).reverse()
            .map(item => display(item, live?.[item.id])) });
          return;
        }
        if (req.method === 'POST') {
          const item = await store.create(await readJson(req));
          json(res, 201, { subscription: display(item, live?.[item.id]) });
          return;
        }
        throw new RequestError(405, '请求方法不受支持');
      }
      const match = new RegExp('^/admin/subscriptions/(' + idPattern + ')(?:/(events|link))?$').exec(pathname);
      if (!match) throw new RequestError(404, '接口不存在');
      const [, id, resource] = match;
      const item = store.get(id);
      if (resource === 'events' && req.method === 'GET') {
        const sample = live?.[id];
        const sources = Object.entries(item.sources ?? {}).map(([ip, lastSeen]) => ({
          ip, lastSeen, online: sample?.online === 0 ? false : sample?.sources?.has(ip) ?? null,
        }));
        json(res, 200, { events: store.events(id), sources });
      } else if (resource === 'link' && req.method === 'GET') {
        if (status(item) !== 'active') throw new RequestError(409, '此订阅当前不可用');
        json(res, 200, { url: origin.origin + '/sub/' + item.link });
      } else if (!resource && req.method === 'PATCH') {
        const { item: next, configurationChanged, previousEngineId } = await store.change(id, await readJson(req));
        let disconnectPending = false;
        if (previousEngineId !== engineId(next)) {
          try {
            const online = await stats('/online');
            if (online[previousEngineId] > 0) await stats('/kick', [previousEngineId]);
          } catch { disconnectPending = true; }
        }
        json(res, 200, { subscription: display(next, live?.[id]), configurationChanged, disconnectPending });
      } else {
        throw new RequestError(405, '请求方法不受支持');
      }
    } catch (error) {
      if (!res.headersSent && !res.destroyed) json(res, error.status || 500, { error: error.status ? error.message : 'VPN 服务操作失败' });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(settings.port, '127.0.0.1', resolve);
  });

  const close = async () => {
    if (stopping) return;
    stopping = true;
    clearTimeout(timer);
    await sampleJob;
    if (child?.exitCode === null && !child.killed) {
      await sample().catch(() => {});
      child.kill();
    }
    await new Promise(resolve => server.close(resolve));
  };

  const fail = () => {
    if (!stopping) void close().then(() => { process.exitCode = 1; });
  };

  try {
    child = launch(settings.hysteria, ['server', '-c', settings.hysteriaConfig, '--log-level', 'debug', '--log-format', 'json', '--disable-update-check'], {
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    for (const stream of [child.stderr, child.stdout]) {
      createInterface({ input: stream }).on('line', line => {
        const event = parseEngineLog(line);
        if (!event) return;
        if (event.connected === undefined) {
          if (pending.length < 4000) pending.push(event);
          return;
        }
        const { id, sourceIp, address, connected } = event;
        if (!Object.hasOwn(store.data.subscriptions, id)) return;
        if (connected) {
          if (!sessions.has(id)) sessions.set(id, new Map());
          const addresses = sessions.get(id);
          if (!addresses.has(address)) addresses.set(address, []);
          addresses.get(address).push(sourceIp);
        } else {
          const addresses = sessions.get(id);
          const clients = addresses?.get(address);
          clients?.pop();
          if (!clients?.length) addresses?.delete(address);
          if (!addresses?.size) sessions.delete(id);
        }
        observedSources.set(id + '/' + sourceIp, event);
      });
    }
    child.once('error', fail);
    child.once('exit', fail);
    poll();
  } catch (error) {
    await close();
    throw error;
  }
  return { server, close };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const settings = JSON.parse(await readFile(process.argv[2], 'utf8'));
    const service = await createService(settings);
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { void service.close(); });
  } catch {
    console.error('无法启动 VPN 服务，请检查服务配置、文件权限和监听端口。');
    process.exitCode = 1;
  }
}
