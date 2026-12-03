// The trusted ATB shell owns service cookies/desktop transport. The DSH panel
// receives only this camera-specific protocol, never a general desktop bridge.
export function createNativeCameraHost({ desktop, check = () => true }) {
  const sockets = new Map(), recordings = new Set(), snapshots = new Map(), compute = new Set();
  let closed = false;
  const assert = () => { if (closed || !check()) throw Error('摄像头连接已过期'); };
  const native = desktop?.hasModule?.('freecamera');
  async function invoke(action, body) { assert(); const result = await desktop.invokeModule('freecamera', action, body); assert(); return result; }
  function bytes(data) {
    if (typeof data !== 'string' || data.length > 44000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw Error('无效媒体分块');
    const decoded = Uint8Array.from(atob(data), value => value.charCodeAt(0));
    if (decoded.byteLength > 32768) throw Error('媒体分块过大');
    return decoded;
  }
  async function request(body = {}) {
    assert();
    if (body.action === 'connection-settings') { if (!native) throw Error('连接设置仅在桌面端可用'); const result = await desktop.openConnectionSettings(); assert(); return result; }
    if (body.action === 'notification-permission') {
      if (native) return { granted: true };
      if (!('Notification' in globalThis)) return { granted: false };
      return { granted: (Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission) === 'granted' };
    }
    if (body.action === 'notify') {
      if (typeof body.title !== 'string' || body.title.length > 200 || typeof body.body !== 'string' || body.body.length > 1000) throw Error('无效系统通知');
      if (native) { await desktop.notify({ title: body.title, body: body.body }); assert(); }
      else if ('Notification' in globalThis && Notification.permission === 'granted') new Notification(body.title, { body: body.body });
      return { ok: true };
    }
    if (body.action === 'compute-open') {
      if (!native) return { available: false };
      const result = await desktop.invokeModule('freecamera', 'compute-open');
      if (closed || !check()) { if (result.leaseId) await desktop.invokeModule('freecamera', 'compute-close', { leaseId: result.leaseId }).catch(() => {}); throw Error('摄像头连接已过期'); }
      if (result.leaseId) compute.add(result.leaseId); return result;
    }
    if (['compute-close', 'compute-heartbeat', 'compute-configure', 'compute-frame'].includes(body.action)) {
      if (!native || !compute.has(body.leaseId)) throw Error('检测租约已过期');
      if (body.action === 'compute-close') compute.delete(body.leaseId);
      if (body.action === 'compute-configure' && typeof body.enabled !== 'boolean') throw Error('无效检测设置');
      if (body.action === 'compute-frame' && (typeof body.jpeg !== 'string' || body.jpeg.length > 1024 * 1024 || !/^[A-Za-z0-9+/]*={0,2}$/.test(body.jpeg))) throw Error('无效检测画面');
      const channels = { 'compute-close': 'compute-close', 'compute-heartbeat': 'compute-heartbeat', 'compute-configure': 'detection-configure', 'compute-frame': 'detection-frame' };
      return invoke(channels[body.action], { leaseId: body.leaseId, ...(body.action === 'compute-configure' ? { enabled: body.enabled } : {}), ...(body.action === 'compute-frame' ? { jpeg: body.jpeg } : {}) });
    }
    if (body.action === 'snapshot-begin') {
      if (!native || snapshots.size) throw Error('截图保存尚未就绪');
      const id = crypto.randomUUID(); snapshots.set(id, { chunks: [], size: 0 }); return { id };
    }
    if (body.action === 'snapshot-write') {
      const entry = snapshots.get(body.id); if (!entry) throw Error('截图已过期');
      const data = bytes(body.data); entry.size += data.byteLength;
      if (entry.size > 32 * 1024 * 1024) { snapshots.delete(body.id); throw Error('截图过大'); }
      entry.chunks.push(data); return { ok: true };
    }
    if (body.action === 'snapshot-end') {
      const entry = snapshots.get(body.id); if (!entry) throw Error('截图已过期'); snapshots.delete(body.id);
      const data = new Uint8Array(entry.size); let offset = 0; for (const chunk of entry.chunks) { data.set(chunk, offset); offset += chunk.length; }
      const result = await invoke('snapshot', { data }); return { canceled: !!result.canceled };
    }
    if (body.action === 'recording-begin') {
      if (!native || recordings.size) throw Error('录像保存尚未就绪');
      const result = await desktop.invokeModule('freecamera', 'recording-begin', { mimeType: body.mimeType });
      if (closed || !check()) { if (result.id) await desktop.invokeModule('freecamera', 'recording-end', { id: result.id }).catch(() => {}); throw Error('摄像头连接已过期'); }
      if (result.id) recordings.add(result.id); return { id: result.id, canceled: !!result.canceled };
    }
    if (body.action === 'recording-write' || body.action === 'recording-end') {
      if (!recordings.has(body.id)) throw Error('录像已过期');
      if (body.action === 'recording-end') recordings.delete(body.id);
      await invoke(body.action, { id: body.id, ...(body.action === 'recording-write' ? { data: bytes(body.data) } : {}) }); return { ok: true };
    }
    if (native) {
      const result = await invoke('native-camera', body);
      return body.action === 'state' ? { ...result, desktopMedia: true } : result;
    }
    // Ordinary browser mode uses its own authenticated ATB origin. Desktop mode
    // above always uses the configured camera service, including its pinned CA.
    if (body.action === 'state') return { origin: location.origin, remote: false, desktopMedia: false };
    if (body.action === 'request') {
      const methods = { '/api/config': 'GET', '/api/auth/session': 'GET', '/api/auth/setup': 'POST', '/api/auth/login': 'POST', '/api/auth/logout': 'POST' }, method = methods[body.path];
      if (!method || body.method && body.method !== method) throw Error('不允许的摄像头请求');
      const response = await fetch(body.path, { credentials: 'same-origin', method, headers: { 'Content-Type': 'application/json' }, ...(method === 'POST' ? { body: JSON.stringify(body.body || {}) } : {}), signal: AbortSignal.timeout(10000) });
      const result = await response.json(); assert(); if (!response.ok) throw Error(result.error || '摄像头请求失败'); return result;
    }
    if (body.action === 'setup-qr') { const response = await fetch('/setup-qr.svg', { signal: AbortSignal.timeout(5000) }); const svg = await response.text(); assert(); if (!response.ok || svg.length > 65536 || !svg.includes('<svg')) throw Error('安装二维码不可用'); return { data: 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg))) }; }
    if (body.action === 'setup-open') { const value = window.open(location.origin + '/setup', '_blank', 'noopener'); return { ok: !!value }; }
    if (body.action === 'close') { for (const [id, entry] of sockets) if (!body.id || id === body.id) { clearInterval(entry.heartbeat); entry.socket.close(); sockets.delete(id); } return { ok: true }; }
    if (body.action === 'open') {
      if (!['catalog', 'viewer'].includes(body.slot)) throw Error('无效摄像头连接');
      for (const [id, entry] of sockets) if (entry.slot === body.slot) { clearInterval(entry.heartbeat); entry.socket.close(); sockets.delete(id); }
      const socket = new WebSocket(location.origin.replace(/^https:/, 'wss:') + '/signal'), id = crypto.randomUUID();
      const entry = { socket, slot: body.slot, events: [], cursor: 0 }; sockets.set(id, entry);
      const push = value => { entry.events.push({ seq: ++entry.cursor, ...value }); if (entry.events.length > 192) entry.events.shift(); };
      socket.addEventListener('message', event => { if (closed || !check()) return; try { const message = JSON.parse(event.data); if (message.type !== 'pong') push({ message }); } catch {} });
      socket.addEventListener('close', event => { clearInterval(entry.heartbeat); push({ state: 'closed', code: event.code }); });
      socket.addEventListener('error', () => push({ state: 'error' }));
      await new Promise((resolve, reject) => { const timer = setTimeout(() => { socket.close(); reject(Error('摄像头连接超时')); }, 10000); socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true }); socket.addEventListener('error', () => { clearTimeout(timer); reject(Error('摄像头连接失败')); }, { once: true }); });
      assert(); socket.send(JSON.stringify(body.slot === 'catalog' ? { type: 'catalog' } : body.code ? { type: 'join', code: body.code, detectionFrames: true } : { type: 'watch', deviceId: body.deviceId, detectionFrames: true }));
      entry.heartbeat = setInterval(() => { if (socket.readyState === WebSocket.OPEN) socket.send('{"type":"ping"}'); }, 3000); return { id };
    }
    const entry = sockets.get(body.id); if (!entry) throw Error('摄像头连接已过期');
    if (body.action === 'poll') {
      const after = Number(body.after) || 0;
      if (after < 0 || after > entry.cursor || entry.events.length && after < entry.events[0].seq - 1) throw Error('摄像头消息已过期');
      return { cursor: entry.cursor, events: entry.events.filter(event => event.seq > after) };
    }
    if (body.action === 'send') {
      const types = entry.slot === 'catalog' ? ['device-remark'] : ['answer', 'candidate', 'restart', 'talkback-start', 'talkback-stop', 'detection-toggle', 'detection-frame'];
      if (!types.includes(body.message?.type) || entry.socket.readyState !== WebSocket.OPEN) throw Error('不允许的摄像头消息');
      entry.socket.send(JSON.stringify(body.message)); return { ok: true };
    }
    throw Error('无效摄像头操作');
  }
  return { request, close() {
    if (closed) return; closed = true;
    for (const entry of sockets.values()) { clearInterval(entry.heartbeat); entry.socket.close(); } sockets.clear(); snapshots.clear();
    if (native) { void desktop.invokeModule('freecamera', 'native-camera', { action: 'close' }).catch(() => {}); for (const id of recordings) void desktop.invokeModule('freecamera', 'recording-end', { id }).catch(() => {}); for (const leaseId of compute) void desktop.invokeModule('freecamera', 'compute-close', { leaseId }).catch(() => {}); } recordings.clear(); compute.clear();
  } };
}
