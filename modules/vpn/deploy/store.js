import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { RequestError } from '../server/http.js';

const random = bytes => randomBytes(bytes).toString('hex');
const day = 86400000;
const maxEvents = 2000;
const policyFields = ['name', 'expiresAt', 'quotaBytes', 'upMbps', 'downMbps', 'recordTargets'];

export const engineId = item => item.connectionVersion ? item.id + '-' + item.connectionVersion : item.id;
export const subscriptionId = id => typeof id === 'string' ? /^([a-f0-9]{24})(?:-[a-f0-9]{16})?$/.exec(id)?.[1] : undefined;
export const status = (item, now = Date.now()) => {
  if (item.state !== 'active') return item.state;
  if (item.expiresAt && item.expiresAt <= now) return 'expired';
  if (item.quotaBytes && item.upload + item.download >= item.quotaBytes) return 'exhausted';
  return 'active';
};

function validate(body, previous) {
  const { name, expiresAt = null, quotaBytes = null, upMbps = null, downMbps = null, recordTargets = true } = body;
  const validCap = number => number === null || (Number.isInteger(number) && number >= 1 && number <= 100000);
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 80
    || (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt < 1 || expiresAt > 8640000000000000))
    || (quotaBytes !== null && (!Number.isSafeInteger(quotaBytes) || quotaBytes < 1))
    || !validCap(upMbps) || !validCap(downMbps) || typeof recordTargets !== 'boolean') {
    throw new RequestError(400, '订阅名称、有效期、流量或速率参数无效');
  }
  const state = body.state ?? previous?.state ?? 'active';
  if (!['active', 'paused', 'revoked'].includes(state) || (!previous && state !== 'active')) throw new RequestError(400, '订阅状态无效');
  return { name: name.trim(), expiresAt, quotaBytes, upMbps, downMbps, recordTargets, state };
}

export class Store {
  #tail = Promise.resolve();

  static async open(file) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const data = await readFile(file, 'utf8').then(JSON.parse, error => {
      if (error.code !== 'ENOENT') throw error;
      return { subscriptions: {}, counters: {}, engine: null };
    });
    if (!data.subscriptions || !data.counters) throw new Error('VPN data format invalid');
    return new Store(file, data);
  }

  constructor(file, data) { this.file = file; this.data = data; }

  update(fn) {
    const operation = this.#tail.then(async () => {
      const next = structuredClone(this.data);
      const result = fn(next);
      if (result === false) return result;
      await writeFile(this.file + '.tmp', JSON.stringify(next), { mode: 0o600 });
      await rename(this.file + '.tmp', this.file);
      this.data = next;
      return result;
    });
    this.#tail = operation.catch(() => {});
    return operation;
  }

  get(id) {
    const item = this.data.subscriptions[id];
    if (!item || !Object.hasOwn(this.data.subscriptions, id)) throw new RequestError(404, '找不到订阅');
    return item;
  }

  create(body) {
    const policy = validate(body);
    return this.update(data => {
      const id = random(12);
      const item = { ...policy, id, createdAt: Date.now(), profile: 'racknerd', secret: random(32), link: random(32), upload: 0, download: 0, events: [] };
      data.subscriptions[id] = item;
      return item;
    });
  }

  change(id, body) {
    return this.update(data => {
      const item = data.subscriptions[id];
      if (!item) throw new RequestError(404, '找不到订阅');
      if (item.state === 'revoked') throw new RequestError(409, '订阅已撤销');
      const policy = validate({ ...item, ...body }, item);
      const configurationChanged = policyFields.some(field => policy[field] !== item[field]);
      const previousEngineId = engineId(item);
      if (configurationChanged || policy.state !== item.state) item.connectionVersion = random(8);
      Object.assign(item, policy);
      if (item.state === 'revoked') { item.secret = null; item.link = null; }
      else if (configurationChanged) item.secret = random(32);
      return { item, configurationChanged, previousEngineId };
    });
  }

  auth(secret) {
    if (typeof secret !== 'string' || !/^[a-f0-9]{64}$/.test(secret)) return;
    const candidate = Buffer.from(secret, 'hex');
    return Object.values(this.data.subscriptions).find(item => item.secret
      && timingSafeEqual(Buffer.from(item.secret, 'hex'), candidate) && status(item) === 'active');
  }

  link(value) {
    return Object.values(this.data.subscriptions).find(item => item.link === value && status(item) === 'active');
  }

  events(id) { return this.get(id).events.filter(event => event.at > Date.now() - 7 * day).slice(-200).reverse(); }

  collect(engine, totals, events, sources = []) {
    return this.update(data => {
      const now = Date.now();
      const elapsed = data.engine === engine ? now - (data.sampledAt || now) : 0;
      if (data.engine !== engine) { data.engine = engine; data.counters = {}; }
      const rates = {};
      for (const [connectionId, counters] of Object.entries(totals)) {
        const id = subscriptionId(connectionId);
        const item = id && Object.hasOwn(data.subscriptions, id) && data.subscriptions[id];
        if (!item || ![counters?.tx, counters?.rx].every(value => Number.isSafeInteger(value) && value >= 0)) continue;
        const previous = data.counters[connectionId] || { tx: 0, rx: 0 };
        const upload = counters.tx >= previous.tx ? counters.tx - previous.tx : counters.tx;
        const download = counters.rx >= previous.rx ? counters.rx - previous.rx : counters.rx;
        item.upload += upload;
        item.download += download;
        data.counters[connectionId] = counters;
        if (elapsed >= 500) {
          const rate = rates[id] ??= { uploadBps: 0, downloadBps: 0 };
          rate.uploadBps += Math.round(upload * 1000 / elapsed);
          rate.downloadBps += Math.round(download * 1000 / elapsed);
        }
      }
      data.sampledAt = now;
      for (const event of events) {
        const item = Object.hasOwn(data.subscriptions, event.id) && data.subscriptions[event.id];
        if (item?.recordTargets) item.events.push(event);
      }
      for (const item of Object.values(data.subscriptions)) {
        if (!item.sources) {
          item.sources = {};
          for (const { sourceIp, at } of item.events) rememberSource(item, sourceIp, at);
        }
        item.events = item.events.filter(event => event.at > now - 7 * day).slice(-maxEvents);
      }
      for (const { id, sourceIp, at } of [...sources, ...events]) {
        if (Object.hasOwn(data.subscriptions, id)) rememberSource(data.subscriptions[id], sourceIp, at);
      }
      return rates;
    });
  }
}

function rememberSource(item, ip, at) {
  if (isIP(ip) && Number.isFinite(at)) item.sources[ip] = Math.max(item.sources[ip] ?? 0, at);
}

function splitAddress(value) {
  if (typeof value !== 'string' || value.length > 260) return;
  const match = /^(?:\[([a-f0-9:.]+)\]|([a-z0-9_.-]+)):(\d{1,5})$/i.exec(value);
  if (!match) return;
  const host = match[1] || match[2];
  const port = Number(match[3]);
  if (port > 0 && port <= 65535) return { host, port };
}

export function parseEngineLog(line, now = Date.now()) {
  let data;
  try { data = JSON.parse(line); } catch { return; }
  const id = subscriptionId(data?.id);
  if (!id) return;
  const client = splitAddress(data.addr);
  if (!client || !isIP(client.host)) return;
  const loggedAt = typeof data.time === 'number' ? Math.round(data.time < 1e12 ? data.time * 1000 : data.time) : Date.parse(data.time);
  const at = Number.isFinite(loggedAt) && loggedAt > now - day && loggedAt <= now + 60000 ? loggedAt : now;
  if (data.msg === 'client connected' || data.msg === 'client disconnected') {
    return { id, at, sourceIp: client.host, address: data.addr, connected: data.msg === 'client connected' };
  }
  const protocol = data.msg === 'TCP request' ? 'TCP' : data.msg === 'UDP request' ? 'UDP' : null;
  const target = protocol && splitAddress(data.reqAddr);
  if (!target) return;
  return { id, at, protocol, sourceIp: client.host, target: target.host, port: target.port };
}
