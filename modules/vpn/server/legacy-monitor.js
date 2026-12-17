import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export function createLegacyMonitor(dataDir, list, read) {
  const dir = path.join(dataDir, 'vpn', 'legacy-devices');
  let running;
  let timer;
  let latest = new Map();

  async function sample(entry) {
    const file = path.join(dir, entry.key + '.json');
    const [snapshot, stored] = await Promise.all([
      read(entry.url),
      readFile(file, 'utf8').then(JSON.parse, error => {
        if (error.code === 'ENOENT') return [];
        throw error;
      }).catch(() => null),
    ]);
    const known = new Map((Array.isArray(stored) ? stored : []).map(device => [device.key, device]));
    for (const device of latest.get(entry.key)?.devices ?? []) {
      if (device.key === 'unknown') continue;
      const { key, local, name, addresses, lastSeen } = device;
      if (!known.has(key) || lastSeen > known.get(key).lastSeen) {
        known.set(key, { key, local, name, addresses, lastSeen });
      }
    }
    const devices = new Map([...known].map(([key, device]) => [key, {
      ...device, online: snapshot.state === 'unavailable' ? null : false,
      count: 0, connections: [], counters: [],
    }]));
    const records = new Map(known);
    for (const device of snapshot.devices ?? []) {
      const { key, local, name, addresses } = device;
      devices.set(key, { ...device, online: true, lastSeen: snapshot.at });
      if (key !== 'unknown') records.set(key, { key, local, name, addresses, lastSeen: snapshot.at });
    }
    if (records.size && (snapshot.devices ?? []).some(device => device.key !== 'unknown')) {
      const temporary = file + '.' + randomUUID() + '.tmp';
      try {
        await mkdir(dir, { recursive: true });
        await writeFile(temporary, JSON.stringify([...records.values()]), { mode: 0o600, flag: 'wx' });
        await rename(temporary, file);
      } catch {
        // History storage must not hide a confirmed live connection.
      } finally { await rm(temporary, { force: true }).catch(() => {}); }
    }
    return { ...snapshot, devices: [...devices.values()] };
  }

  function poll() {
    if (!running) {
      running = list().then(async entries => {
        const results = await Promise.all(entries.map(async entry => {
          try { return [entry.key, await sample(entry)]; }
          catch {
            const previous = latest.get(entry.key);
            return [entry.key, { state: 'unavailable', devices: (previous?.devices ?? []).map(device => ({
              key: device.key, local: device.local, name: device.name, addresses: device.addresses,
              lastSeen: device.lastSeen, online: null, count: 0, counters: [], connections: [],
            })) }];
          }
        }));
        latest = new Map(results);
        return latest;
      }).finally(() => { running = undefined; });
    }
    return running;
  }

  return {
    async get(key) { return (await poll()).get(key); },
    start() {
      if (timer) return;
      void poll().catch(() => {});
      timer = setInterval(() => { void poll().catch(() => {}); }, 4000);
      timer.unref();
    },
    async close() { clearInterval(timer); await running?.catch(() => {}); },
  };
}
