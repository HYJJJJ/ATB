const path = require('node:path');
const { isIP } = require('node:net');
const { open } = require('node:fs/promises');

function serverAddress(value) {
  if (!value || value.length > 259) return '';
  if (isIP(value)) return value;
  const match = /^(\[[\da-f:.]+\]|[a-z0-9][a-z0-9.-]*)(?::(\d{1,5}))?$/i.exec(value);
  if (!match) return '';
  const [, host, port] = match;
  if (port && (Number(port) < 1 || Number(port) > 65535)) return '';
  if (host.startsWith('[') ? isIP(host.slice(1, -1)) !== 6
    : !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return '';
  return value;
}

function parseLocalConfiguration(text) {
  const options = new Map();
  let inOptions = false;
  for (const line of text.split(/\r?\n/)) {
    const content = line.trim();
    if (content.startsWith('[')) inOptions = /^\[options\](?:\s*#.*)?$/.test(content);
    if (!inOptions) continue;
    const entry = /^(custom-rendezvous-server|relay-server|key|stop-service)\s*=\s*(['"])(.*?)\2\s*(?:#.*)?$/.exec(content);
    if (entry) options.set(entry[1], entry[3].trim());
  }
  const key = options.get('key') || '';
  return {
    idServer: serverAddress(options.get('custom-rendezvous-server')),
    relayServer: serverAddress(options.get('relay-server')),
    publicKey: /^[A-Za-z0-9+/]{43}=$/.test(key) ? key : '',
    incomingStopped: options.get('stop-service') === 'Y',
  };
}

async function readLocalConfiguration(appData = process.env.APPDATA) {
  if (!appData || !path.win32.isAbsolute(appData)) return null;
  let file;
  try {
    file = await open(path.join(appData, 'RustDesk', 'config', 'RustDesk2.toml'), 'r');
    const buffer = Buffer.alloc(64 * 1024 + 1);
    const { bytesRead } = await file.read(buffer);
    if (bytesRead === buffer.length) return null;
    return parseLocalConfiguration(buffer.toString('utf8', 0, bytesRead));
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'EBUSY'].includes(error.code)) return null;
    throw error;
  } finally {
    await file?.close();
  }
}

module.exports = { readLocalConfiguration, parseLocalConfiguration };
