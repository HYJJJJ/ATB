const https = require('node:https');
const tls = require('node:tls');
const { randomUUID } = require('node:crypto');
const WebSocket = require('ws');
const { certificateMatches } = require('../../../desktop/trust.cjs');

const COOKIE = '__Host-freecamera';
const paths = new Map([['/api/auth/session', 'GET'], ['/api/config', 'GET'], ['/api/auth/setup', 'POST'], ['/api/auth/login', 'POST'], ['/api/auth/logout', 'POST']]);
const allowed = { catalog: new Set(['device-remark']), viewer: new Set(['answer', 'candidate', 'restart', 'talkback-start', 'talkback-stop', 'detection-toggle', 'detection-frame']), provider: new Set(['detection-response', 'detection-provider-fault']) };
function createNativeCameraGateway({ services, session, valid }) {
  const sockets = new Map(), epochs = new Map(), requests = new Map();
  let closed = false;
  const epoch = owner => epochs.get(owner) || 0;
  function target() {
    const service = services().camera || services().local;
    if (!service) throw Error('摄像头服务尚未连接');
    const url = new URL(service.origin);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw Error('摄像头服务地址无效');
    return { origin: url.origin, ca: service.ca, remote: !!service.remote };
  }
  function check(owner, state) {
    const current = target();
    if (closed || !valid(owner) || state.epoch !== epoch(owner) || current.origin !== state.origin || current.ca !== state.ca) throw Error('摄像头连接已过期');
  }
  const tlsOptions = state => ({ ca: state.ca || undefined, rejectUnauthorized: true, checkServerIdentity: (host, cert) => tls.checkServerIdentity(host, cert) || (state.ca && certificateMatches(cert.raw, state.ca, host) ? undefined : Error('摄像头证书验证失败')) });
  async function cookieFor(owner, state) {
    const result = await session().cookies.get({ url: state.origin }); check(owner, state);
    return result.filter(item => item.name === COOKIE).map(item => `${COOKIE}=${item.value}`).join('; ');
  }
  function dispose(entry) { clearInterval(entry.heartbeat); entry.socket.terminate(); sockets.delete(entry.id); }
  function owned(owner, id) {
    const entry = sockets.get(id);
    if (!entry || entry.owner !== owner) throw Error('摄像头连接已过期');
    try { check(owner, entry); } catch (error) { dispose(entry); throw error; }
    return entry;
  }
  function push(entry, value) {
    entry.events.push({ seq: ++entry.cursor, ...value });
    while (entry.events.length > 192 || Buffer.byteLength(JSON.stringify(entry.events)) > 512 * 1024) entry.events.shift();
  }
  async function http(owner, state, body) {
    const method = paths.get(body.path);
    if (!method || (body.method && body.method !== method)) throw Error('不允许的摄像头请求');
    if (method === 'GET' && body.body !== undefined) throw Error('无效摄像头请求');
    const data = method === 'POST' ? JSON.stringify(body.body || {}) : undefined;
    if (data && Buffer.byteLength(data) > 8192) throw Error('摄像头请求过大');
    const cookie = await cookieFor(owner, state);
    const response = await new Promise((resolve, reject) => {
      const req = https.request(state.origin + body.path, { ...tlsOptions(state), method, headers: { Origin: state.origin, Cookie: cookie, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) }, timeout: 10000 }, res => {
        let text = ''; res.setEncoding('utf8');
        res.on('data', chunk => { text += chunk; if (Buffer.byteLength(text) > 128 * 1024) req.destroy(Error('摄像头响应过大')); });
        res.on('error', reject);
        res.on('end', () => { try { resolve({ status: res.statusCode, cookies: res.headers['set-cookie'] || [], value: JSON.parse(text) }); } catch { reject(Error('摄像头响应无效')); } });
      });
      requests.set(req, { owner });
      req.once('close', () => requests.delete(req)); req.on('error', reject); req.on('timeout', () => req.destroy(Error('摄像头请求超时'))); req.end(data);
    });
    check(owner, state);
    for (const raw of response.cookies) {
      const match = raw.match(/^__Host-freecamera=([^;]*);/);
      if (!match) continue;
      const maxAge = Number(raw.match(/Max-Age=(\d+)/i)?.[1]);
      await session().cookies.set({ url: state.origin, name: COOKIE, value: match[1], path: '/', secure: true, httpOnly: true, sameSite: 'strict', ...(Number.isFinite(maxAge) ? { expirationDate: maxAge ? Date.now() / 1000 + maxAge : 0 } : {}) });
      check(owner, state);
    }
    if (response.status < 200 || response.status >= 300) throw Error(response.value.error || '摄像头请求失败');
    return response.value;
  }
  async function request(owner, body = {}) {
    const state = { ...target(), epoch: epoch(owner) }; check(owner, state);
    if (Buffer.byteLength(JSON.stringify(body)) > 65536) throw Error('摄像头请求过大');
    if (body.action === 'state') return { origin: state.origin, remote: state.remote };
    if (body.action === 'setup-open') { const { shell } = require('electron'); if (!shell?.openExternal) throw Error('证书安装指引仅在桌面端可打开'); check(owner, state); await shell.openExternal(state.origin + '/setup'); check(owner, state); return { ok: true }; }
    if (body.action === 'setup-qr') {
      const data = await new Promise((resolve, reject) => {
        const req = https.get(state.origin + '/setup-qr.svg', { ...tlsOptions(state), timeout: 5000 }, res => { let value = ''; res.setEncoding('utf8'); res.on('data', chunk => { value += chunk; if (Buffer.byteLength(value) > 65536) req.destroy(Error('安装二维码过大')); }); res.on('error', reject); res.on('end', () => res.statusCode === 200 && value.includes('<svg') ? resolve(value) : reject(Error('安装二维码不可用'))); });
        requests.set(req, { owner }); req.once('close', () => requests.delete(req)); req.on('error', reject); req.on('timeout', () => req.destroy(Error('安装二维码读取超时')));
      }); check(owner, state); return { data: 'data:image/svg+xml;base64,' + Buffer.from(data).toString('base64') };
    }
    if (body.action === 'request') return http(owner, state, body);
    if (body.action === 'close') {
      if (body.id) dispose(owned(owner, body.id));
      else for (const entry of sockets.values()) if (entry.owner === owner) dispose(entry);
      return { ok: true };
    }
    if (body.action === 'open') {
      if (!allowed[body.slot]) throw Error('无效摄像头连接');
      const initial = body.slot === 'catalog' ? { type: 'catalog' } : body.slot === 'provider' ? { type: 'detection-provider-register', name: '本机检测端' } : body.code ? { type: 'join', code: body.code, detectionFrames: true } : { type: 'watch', deviceId: body.deviceId, detectionFrames: true };
      if (body.slot === 'viewer' && !(typeof initial.deviceId === 'string' && initial.deviceId.length <= 128 || typeof body.code === 'string' && /^\d{8}$/.test(body.code))) throw Error('无效摄像头编号');
      const cookie = await cookieFor(owner, state);
      for (const entry of sockets.values()) if (entry.owner === owner && entry.slot === body.slot) dispose(entry);
      const socket = new WebSocket(state.origin.replace(/^https:/, 'wss:') + '/signal', { ...tlsOptions(state), origin: state.origin, headers: { Cookie: cookie }, handshakeTimeout: 10000, maxPayload: 128 * 1024 });
      const entry = { ...state, owner, slot: body.slot, id: randomUUID(), socket, cursor: 0, events: [] }; sockets.set(entry.id, entry);
      socket.on('message', raw => { try { check(owner, entry); const message = JSON.parse(raw); if (message.type !== 'pong') push(entry, { message }); } catch { dispose(entry); } });
      socket.on('close', (code) => { clearInterval(entry.heartbeat); push(entry, { state: 'closed', code }); });
      socket.on('error', () => { push(entry, { state: 'error' }); });
      try {
        await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); socket.once('close', () => reject(Error('摄像头连接已关闭'))); });
        check(owner, entry); socket.send(JSON.stringify(initial));
        entry.heartbeat = setInterval(() => { try { check(owner, entry); if (socket.readyState === WebSocket.OPEN) socket.send('{"type":"ping"}'); } catch { dispose(entry); } }, 3000); entry.heartbeat.unref();
        return { id: entry.id };
      } catch (error) { dispose(entry); throw Error('摄像头连接失败'); }
    }
    if (body.action === 'poll') {
      const entry = owned(owner, body.id), after = Number(body.after) || 0;
      if (after < 0 || after > entry.cursor || (entry.events.length && after < entry.events[0].seq - 1)) throw Error('摄像头连接消息已过期，请重新连接');
      return { cursor: entry.cursor, events: entry.events.filter(event => event.seq > after) };
    }
    if (body.action === 'send') {
      const entry = owned(owner, body.id), message = body.message;
      if (!message || !allowed[entry.slot].has(message.type)) throw Error('不允许的摄像头消息');
      if (entry.socket.readyState !== WebSocket.OPEN) throw Error('摄像头连接已关闭');
      entry.socket.send(JSON.stringify(message)); return { ok: true };
    }
    throw Error('无效摄像头操作');
  }
  async function suspend(owner) {
    epochs.set(owner, epoch(owner) + 1);
    for (const entry of sockets.values()) if (entry.owner === owner) dispose(entry);
    for (const [req, state] of requests) if (state.owner === owner) req.destroy(Error('摄像头连接已过期'));
  }
  return { request, suspend, get size() { return sockets.size; }, async close() { closed = true; for (const entry of sockets.values()) dispose(entry); for (const req of requests.keys()) req.destroy(Error('摄像头连接已过期')); } };
}
module.exports = { createNativeCameraGateway };
