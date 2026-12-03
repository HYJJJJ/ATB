// Internal background helper; no user interface or additional module launcher.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { mkdir, open, rm, readFile } from 'node:fs/promises';
import { SharedSettings } from '../../../server/shared-settings.js';
import { CredentialVault } from '../../../server/credential-vault.js';
import { ServerCatalog } from '../../../server/server-catalog.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const data = process.env.ATB_DATA_DIR || path.join(root, 'data');
const directory = path.join(data, 'platform', 'runtime', 'rustdesk-priority');
await mkdir(directory, { recursive: true });
const lock = path.join(directory, 'watcher.pid');
try {
  const previous = Number(await readFile(lock, 'utf8'));
  if (previous > 0) { try { process.kill(previous, 0); process.exit(0); } catch {} }
} catch {}
const fd = await open(lock, 'w'); await fd.writeFile(String(process.pid)); await fd.close();
let child;
try {
  const shared = await SharedSettings.load(data), catalog = new ServerCatalog(shared, new CredentialVault(data));
  const record = catalog.find('primary'), credential = await catalog.credentials('primary');
  if (!record.hostKey || !credential.password) throw Error('platform-server-credentials-required');
  const server = shared.get('server'), idPort = server.rustdesk.idPort;
  child = spawn('python.exe', [fileURLToPath(new URL('./priority-client.py', import.meta.url))], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify({ host: record.host, port: record.port, username: record.username, password: credential.password,
    hostKey: record.hostKey, idHost: record.host, idPort, runtime: path.join(directory, 'python'), statusFile: path.join(directory, 'status.json') }));
  delete credential.password;
  await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve); });
} catch { process.exitCode = 1; }
finally { child?.kill(); await rm(lock, { force: true }); }
