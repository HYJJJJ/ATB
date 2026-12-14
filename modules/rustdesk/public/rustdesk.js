import { desktopAvailable, invokeRustDesk } from './desktop.js';
const $ = id => document.getElementById(id);
let configuration = null;
let localConfiguration = null;
let localRefresh = 0;
let noticeTimer;
const fields = [
  { input: 'id-server', key: 'idServer', label: 'ID 服务器' },
  { input: 'relay-server', key: 'relayServer', label: '中继服务器' },
  { input: 'public-key', key: 'publicKey', label: 'Key' },
];
function notice(message, error = false) { clearTimeout(noticeTimer); $('notice').textContent = message; $('notice').dataset.error = String(error); noticeTimer = setTimeout(() => { $('notice').textContent = ''; }, 7000); }
async function api(route) {
  const response = await fetch(`/api/rustdesk/${route}`, { credentials: 'same-origin', cache: 'no-store' });
  if (response.status === 401) { $('login-state').hidden = false; throw Error('请先登录 ATB 平台'); }
  if (!response.ok) throw Error('无法读取 RustDesk 服务信息');
  return response.json();
}
async function copy(value) {
  if (!value) return;
  const manual = $('manual-copy'), text = $('copy-text');
  let copied = false;
  try {
    await navigator.clipboard.writeText(value);
    copied = true;
  } catch {}
  if (!copied && desktopAvailable()) {
    try { copied = await invokeRustDesk('copyConfiguration', { text: value }) === true; }
    catch {}
  }
  if (!copied) {
    const active = document.activeElement;
    manual.hidden = false;
    text.value = value;
    text.focus();
    text.select();
    try {
      if (!document.execCommand('copy')) return;
    } catch { return; }
    active?.focus();
  }
  manual.hidden = true;
  text.value = '';
  notice('已复制到剪贴板');
}
function renderConfiguration(value) {
  configuration = value;
  renderConnectionFields();
  $('server-version').textContent = value.deployedVersion || '未记录';
  $('nat-warning').hidden = !value.ready || value.natMappingCompatible;
  $('nat-message').textContent = `官方客户端根据 ID 端口自动检测 ${value.clientNatTestPort ?? '未知'}，当前公开 NAT 检测映射为 ${value.natTestPort ?? '未配置'}。标准客户端不能单独设置该端口。`;
  $('refresh-status').disabled = false;
  $('setting-id-port').value = value.idPort ?? ''; $('setting-relay-port').value = value.relayPort ?? ''; $('setting-nat-port').value = value.natTestPort ?? ''; $('setting-key').value = value.publicKey;
}
function renderConnectionFields() {
  const usingLocal = !configuration?.ready && fields.some(({ key }) => localConfiguration?.[key]);
  const displayed = usingLocal ? localConfiguration : configuration;
  let count = 0;
  let changed = false;
  for (const { input, key } of fields) {
    const value = displayed?.[key] || '';
    changed ||= $(input).value !== value;
    $(input).value = value;
    document.querySelector(`[data-copy="${input}"]`).disabled = !value;
    if (value) count++;
  }
  const complete = count === fields.length;
  $('config-badge').textContent = usingLocal ? '本机 RustDesk 配置' : configuration?.ready ? '共享配置' : '待平台配置';
  $('config-badge').dataset.ready = String(complete);
  $('copy-all').disabled = count === 0;
  $('copy-all').textContent = count && !complete ? '复制已配置字段' : '复制全部字段';
  $('import-help').hidden = !complete;
  $('export-config').hidden = !configuration?.ready;
  const source = $('config-source');
  source.hidden = Boolean(configuration?.ready);
  source.textContent = usingLocal
    ? '这些字段来自当前 Windows 用户的 RustDesk，供复制使用。右侧检查使用 ATB 平台共享配置。'
    : '平台共享配置尚未填齐。请在下方管理端口和公钥，并在 ATB 平台设置中填写服务器地址。';
  if (changed) {
    $('manual-copy').hidden = true;
    $('copy-text').value = '';
  }
}
async function refreshStatus() {
  $('refresh-status').disabled = true;
  try {
    const value = await api('status');
    $('health-state').textContent = ({ reachable: 'TCP 端口可达', unreachable: '部分端口未连通', unconfigured: '等待平台配置' })[value.state] || '状态未知';
    $('status-dot').dataset.state = value.state;
    $('health-time').textContent = `服务器侧检查 · ${new Date(value.checkedAt).toLocaleTimeString()}`;
    $('health-note').textContent = value.note;
    $('health-checks').replaceChildren(...value.checks.map(check => { const item = document.createElement('li'); const label = document.createElement('span'); const state = document.createElement('strong'); label.textContent = `${({ id: 'ID 服务', relay: '中继服务', 'nat-test': 'NAT 检测' })[check.service]} · ${check.port ?? '未配置'}/TCP`; state.textContent = check.reachable ? '可达' : '未连通'; state.dataset.reachable = String(check.reachable); item.append(label, state); return item; }));
  } catch (error) { $('health-state').textContent = '检查未完成'; notice(error.message, true); }
  finally { $('refresh-status').disabled = false; }
}
for (const button of document.querySelectorAll('[data-copy]')) button.addEventListener('click', () => copy($(button.dataset.copy).value));
$('copy-all').addEventListener('click', () => {
  const host = $('id-server').value;
  const relay = $('relay-server').value;
  const key = $('public-key').value;
  if (host && relay && key) {
    // RustDesk's ServerConfig.decode accepts a JSON object with these field names.
    void copy(JSON.stringify({ host, relay, api: '', key }));
    return;
  }
  void copy(fields.filter(({ input }) => $(input).value)
    .map(({ input, label }) => `${label}: ${$(input).value}`).join('\n'));
});
$('refresh-status').addEventListener('click', refreshStatus);
$('settings-form').addEventListener('submit', async event => {
  event.preventDefault(); $('save-settings').disabled = true; $('settings-result').textContent = '';
  try {
    const response = await fetch('/api/rustdesk/config', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idPort: Number($('setting-id-port').value), relayPort: Number($('setting-relay-port').value), natPort: Number($('setting-nat-port').value), publicKey: $('setting-key').value.trim() }) });
    const value = await response.json(); if (!response.ok) throw Error(value.error || '保存失败');
    renderConfiguration(value); $('settings-result').textContent = '连接配置已保存，请同步更新两端官方客户端。'; await refreshStatus();
  } catch (error) { $('settings-result').textContent = error.message; notice(error.message, true); }
  finally { $('save-settings').disabled = false; }
});
async function launch(action, options, button) {
  button.disabled = true;
  const label = button.textContent; button.textContent = '正在启动…';
  notice('正在准备 RustDesk 客户端…');
  try {
    const result = await invokeRustDesk(action, options);
    if (!result?.launched) throw Error(result?.error || '无法启动 RustDesk');
    if (!result.reopened) renderClient(result);
    const message = result.reopened ? '已打开 RustDesk 窗口' : '已启动 RustDesk';
    notice(result.incomingEnabled ? `${message}，接收远控已开启` : message);
    void refreshLocalConfiguration();
  }
  catch (error) { notice(error.message, true); if (action === 'open') void refreshLocalConfiguration(); }
  finally { button.disabled = false; button.textContent = label; }
}
$('open-client').addEventListener('click', () => launch('open', {}, $('open-client')));
$('connect-form').addEventListener('submit', event => { event.preventDefault(); const id = $('remote-id').value; if (!/^[0-9 ]{6,30}$/.test(id) || !/^[0-9]{6,20}$/.test(id.replaceAll(' ', ''))) { notice('请输入 6 至 20 位数字的 RustDesk ID', true); return; } void launch('connect', { id }, $('connect-client')); });
function renderClient(result) {
  $('native-state').textContent = result.installed ? (result.portable ? `ATB RustDesk${result.version ? ` ${result.version}` : ''} · 便携客户端` : '已找到 Windows RustDesk 客户端 · 打开时自动启动本机服务') : result.canPrepare ? '首次打开会自动准备 ATB RustDesk 客户端，无需另行安装' : '当前系统无法直接启动 Windows 客户端';
  $('open-client').disabled = !(result.installed || result.canPrepare);
  $('connect-client').disabled = !(result.installed || result.canPrepare);
}
async function initDesktop() {
  if (!desktopAvailable()) { $('native-state').textContent = '浏览器模式 · 请使用备用下载并手动打开 ATB RustDesk 客户端'; return; }
  document.documentElement.classList.add('desktop');
  try { renderClient(await invokeRustDesk('status')); }
  catch (error) { $('native-state').textContent = error.message; }
}
async function refreshLocalConfiguration() {
  if (!configuration || !desktopAvailable()) return;
  const refresh = ++localRefresh;
  try {
    const value = await invokeRustDesk('localConfiguration');
    if (refresh !== localRefresh) return;
    localConfiguration = value;
    $('incoming-state').hidden = !value?.incomingStopped;
    renderConnectionFields();
  } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refreshLocalConfiguration();
});
window.addEventListener('focus', refreshLocalConfiguration);
void initDesktop();
void api('config').then(value => {
  renderConfiguration(value);
  void refreshLocalConfiguration();
  return refreshStatus();
}).catch(error => { $('config-badge').textContent = '暂不可用'; notice(error.message, true); });
