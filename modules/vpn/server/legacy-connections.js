import { readFile } from 'node:fs/promises';
import { get } from 'node:http';
import { isIP } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';

const pathPrefix = '\\\\.\\pipe\\verge-mihomo-';
const readYaml = async file => yaml.load(await readFile(file, 'utf8'), { schema: yaml.JSON_SCHEMA });

function snapshot(socketPath) {
  return new Promise((resolve, reject) => {
    const req = get({ socketPath, path: '/connections', signal: AbortSignal.timeout(2500) }, res => {
      if (res.statusCode !== 200) {
        res.destroy();
        reject(new Error('Controller request failed'));
        return;
      }
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        raw += chunk;
        if (raw.length > 4 * 1024 * 1024) req.destroy(new Error('Controller response too large'));
      });
      res.on('error', reject);
      res.on('end', () => {
        try { resolve(JSON.parse(raw)); } catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
  });
}

export function collectLegacyConnections(snapshot, nodes, localAddresses, localName) {
  const devices = new Map();
  const connections = snapshot.connections ?? [];
  let count = 0;
  let upload = 0;
  let download = 0;
  for (const connection of connections) {
    // Mihomo reports the outbound node first, followed by enclosing proxy groups.
    const node = connection.chains?.[0];
    if (!nodes.has(node)) continue;
    const { sourceIP, host, destinationIP, destinationPort, network } = connection.metadata ?? {};
    const source = typeof sourceIP === 'string' && sourceIP.replace(/^::ffff:/, '');
    const ip = isIP(source || '') ? source : '';
    const local = localAddresses.has(ip);
    const key = local ? 'local' : ip || 'unknown';
    if (!devices.has(key)) devices.set(key, {
      key, local, name: local ? localName : null, addresses: [], count: 0, upload: 0, download: 0,
      counters: [], connections: [],
    });
    const device = devices.get(key);
    if (ip && !device.addresses.includes(ip)) device.addresses.push(ip);
    count++;
    device.count++;
    const sent = Number.isFinite(connection.upload) && connection.upload >= 0 ? connection.upload : 0;
    const received = Number.isFinite(connection.download) && connection.download >= 0 ? connection.download : 0;
    upload += sent;
    download += received;
    device.upload += sent;
    device.download += received;
    const start = Date.parse(connection.start);
    const id = String(connection.id ?? '').slice(0, 80);
    if (id) device.counters.push([id, Number.isFinite(start) ? start : null, sent, received]);
    if (device.connections.length >= 100) continue;
    device.connections.push({
      id,
      target: (String(host || destinationIP || '')).slice(0, 253),
      port: Number(destinationPort) || null,
      network: network === 'tcp' || network === 'udp' ? network : '',
      node,
      at: Number.isFinite(start) ? start : null,
      upload: sent,
      download: received,
    });
  }
  return { state: 'ready', at: Date.now(), count, upload, download, devices: [...devices.values()] };
}

export async function legacyConnections(url) {
  if (process.platform !== 'win32' || !process.env.APPDATA) return { state: 'unavailable' };
  const dir = path.join(process.env.APPDATA, 'io.github.clash-verge-rev.clash-verge-rev');
  try {
    const [profiles, runtime] = await Promise.all([
      readYaml(path.join(dir, 'profiles.yaml')),
      readYaml(path.join(dir, 'clash-verge.yaml')),
    ]);
    const profile = profiles?.items?.find(item => item.uid === profiles.current);
    if (profile?.url !== url) return { state: 'inactive' };
    if (typeof profile.file !== 'string' || path.basename(profile.file) !== profile.file || !profile.file.endsWith('.yaml')) {
      return { state: 'unavailable' };
    }
    const original = await readYaml(path.join(dir, 'profiles', profile.file));
    const running = new Map(runtime?.proxies?.map(proxy => [proxy.name, proxy]));
    const nodes = new Set(original?.proxies?.filter(proxy => {
      const active = running.get(proxy.name);
      return active && ['server', 'port', 'type', 'password', 'uuid'].every(key => active[key] === proxy[key]);
    }).map(proxy => proxy.name));
    const configured = runtime?.['external-controller-pipe'];
    const suffix = typeof configured === 'string' && configured.startsWith(pathPrefix)
      && /^(production|sidecar-release)-([a-f0-9]{64})$/.exec(configured.slice(pathPrefix.length));
    if (!nodes.size || !suffix) return { state: 'unavailable' };
    const production = pathPrefix + 'production-' + suffix[2];
    const data = await snapshot(production).catch(error => {
      if (error.code === 'ENOENT' && production !== configured) return snapshot(configured);
      throw error;
    });
    if (!data || !Object.hasOwn(data, 'connections') || (data.connections !== null && !Array.isArray(data.connections))) {
      return { state: 'unavailable' };
    }
    const addresses = new Set(Object.values(networkInterfaces()).flat().map(entry => entry.address));
    return collectLegacyConnections(data, nodes, addresses, hostname());
  } catch {
    return { state: 'unavailable' };
  }
}
