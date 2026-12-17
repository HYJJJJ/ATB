const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const embedded = window.parent !== window && query.get('embed') === 'dsh';
let nativeOrigin;
if (embedded) {
  $('back').hidden = true;
  document.documentElement.dataset.theme = query.get('theme') === 'dark' ? 'dark' : 'light';
  try {
    const value = query.get('nativeOrigin');
    const url = new URL(value);
    if (url.origin === value && url.protocol === 'https:' && url.hostname === '127.0.0.1') nativeOrigin = value;
  } catch {}
  window.addEventListener('message', event => {
    if (event.source === window.parent && event.origin === nativeOrigin && event.data?.type === 'atb-module-theme') {
      document.documentElement.dataset.theme = event.data.dark ? 'dark' : 'light';
    }
  });
}

const base = '/api/vpn/subscriptions';
const states = { active: '可用', paused: '已暂停', revoked: '已撤销', expired: '已到期', exhausted: '流量用完' };
const defaultNotice = '速度由支持该参数的客户端应用。';
const dialog = $('detail');
const form = $('create');
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const formatDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const date = value => value ? formatDate.format(value) : '不限期';
const amount = value => number.format(value / 1024 ** 3) + ' GiB';
const byteUnits = ['B', 'KiB', 'MiB', 'GiB'];
const usage = item => amount(item.upload + item.download) + ' / ' + (item.quotaBytes ? amount(item.quotaBytes) : '不限量');
const speed = value => value == null ? '—' : number.format(value * 8 / 1000000);
const itemKey = item => item.id ? 'atb:' + item.id : 'existing:' + item.key;
let mode = 'list';
let items = [];
let existing = [];
let selected;
let editId;
let editExpiry;
let changing = false;
let connected = false;
let refreshing;
let listRevision = 0;
let detailGeneration = 0;
let liveTimer;
let sourceRemarks = {};
let remarkEditor;
const remarkDialog = $('remarkDialog');
const remarkPath = item => item.id ? '/subscriptions/' + item.id + '/remarks' : '/existing/' + item.key + '/remarks';
try { if (localStorage.getItem('atb.vpn.view') === 'cards') mode = 'cards'; } catch {}

async function api(endpoint = '', method = 'GET', body, root = base) {
  if (embedded && !nativeOrigin) throw Error('工作区会话已变化，请重新打开模块。');
  const response = await fetch(root + endpoint, {
    method, signal: AbortSignal.timeout(10000),
    headers: {
      ...(nativeOrigin && { 'X-ATB-Native-Origin': nativeOrigin }),
      ...(body && { 'Content-Type': 'application/json' }),
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'VPN 服务请求失败');
  return result;
}

function element(tag, content = '', className) {
  const node = document.createElement(tag);
  node.textContent = content;
  if (className) node.className = className;
  return node;
}

function message(id, content = '') {
  $(id).textContent = content;
  $(id).hidden = !content;
}

function syncControls() {
  $('save').disabled = changing || !connected;
  for (const id of ['edit', 'pause', 'revoke']) $(id).disabled = changing;
}

function describe(item) {
  return item.id ? 'Clash Verge / Mihomo' : '已有订阅';
}

function status(item) {
  return item.id ? states[item.status] : '原有订阅';
}

function renderEntries() {
  const rows = [...existing, ...items];
  $('count').textContent = rows.length;
  for (const control of document.querySelectorAll('[data-mode]')) {
    control.setAttribute('aria-pressed', String(control.dataset.mode === mode));
  }
  const list = $('entries');
  list.className = mode === 'list' ? 'panel list' : 'cards';
  const previousFocus = list.contains(document.activeElement) && document.activeElement.dataset.entry;
  const elements = [];
  if (!rows.length) elements.push(element('p', '暂无已发布订阅', 'empty'));
  if (rows.length && mode === 'list') {
    const header = element('div', '', 'items-row list-head');
    for (const [label, css] of [['订阅名称'], ['状态'], ['在线连接'], ['流量用量', 'usage'], ['到期时间', 'expires'], ['']]) {
      header.append(element('span', label, css));
    }
    elements.push(header);
  }
  for (const item of rows) {
    const row = element('button', '', mode === 'list' ? 'items-row list-entry' : 'panel card');
    row.type = 'button';
    row.dataset.entry = itemKey(item);
    row.addEventListener('click', () => openDetail(item));
    const name = element('span', '', 'entry-name');
    const title = element('span');
    title.append(element('b', item.name), element('small', describe(item)));
    const icon = element('span', '↗', 'glyph');
    icon.setAttribute('aria-hidden', 'true');
    name.append(icon, title);
    const badge = element('span', status(item), 'pill ' + (item.status === 'active' ? '' : 'gray'));
    const connections = item.online == null ? '—' : String(item.online);
    const total = item.id ? usage(item) : '—';
    const expiry = item.id ? date(item.expiresAt) : '—';
    if (mode === 'list') {
      const cell = element('span');
      cell.append(badge);
      row.append(name, cell, element('span', connections, 'numbers'), element('span', total, 'usage numbers'),
        element('span', expiry, 'expires cell-dim'), element('span', '›', 'arrow'));
    } else {
      const top = element('span', '', 'card-top');
      top.append(name, badge);
      const data = element('span', '', 'card-data');
      for (const [label, value] of [['在线连接', connections], ['流量用量', total]]) {
        const field = element('span');
        field.append(element('small', label), element('span', value));
        data.append(field);
      }
      const foot = element('span', '', 'card-foot');
      foot.append(element('span', item.id ? expiry : ''), element('span', '查看详情 ›'));
      row.append(top, data, foot);
    }
    elements.push(row);
  }
  list.replaceChildren(...elements);
  if (previousFocus) elements.find(node => node.dataset.entry === previousFocus)?.focus({ preventScroll: true });
}

function summarizeDetail(item) {
  $('detailState').textContent = status(item);
  $('detailState').className = 'pill ' + (item.status === 'active' ? '' : 'gray');
  $('detailExpiry').textContent = item.id ? date(item.expiresAt) : '原服务管理';
  $('usageLabel').textContent = item.id ? '流量用量' : '当前连接用量';
  $('detailUsage').textContent = item.id ? usage(item) : '—';
  const up = speed(item.uploadBps);
  const down = speed(item.downloadBps);
  $('detailRate').textContent = up === '—' && down === '—' ? '—' : up + ' / ' + down + ' Mbps';
  $('deviceCount').textContent = item.online == null ? '在线数暂不可用' : item.online + ' 条在线连接';
  $('edit').hidden = $('revoke').hidden = item.state === 'revoked';
  $('pause').hidden = !(item.status === 'active' || item.state === 'paused');
  $('pause').textContent = item.state === 'paused' ? '恢复订阅' : '暂停订阅';
  $('links').hidden = Boolean(item.id && item.status !== 'active');
  if ($('links').hidden) $('detailLink').value = '';
}

function sourceRow(key, title, address, count, history, canRename = true) {
  const row = element('section', '', 'device-row');
  row.dataset.source = key;
  const toggle = element('button', '', 'device-toggle');
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', 'false');
  const slide = element('div', '', 'device-slide');
  slide.id = 'vpn-source-' + key;
  toggle.setAttribute('aria-controls', slide.id);
  slide.inert = true;
  const clip = element('div', '', 'device-clip');
  const scroll = element('div', '', 'device-scroll');
  scroll.tabIndex = 0;
  scroll.setAttribute('role', 'region');
  scroll.setAttribute('aria-label', title + ' · ' + address);
  const name = element('span', '', 'device-name');
  const label = element('span');
  const displayName = sourceRemarks[key] || title;
  label.append(element('b', displayName), element('small', address));
  label.title = displayName + ' · ' + address;
  name.append(label, element('span', '', 'device-presence'));
  const tail = element('span', '', 'device-end');
  const chevron = element('span', '⌄', 'chev');
  chevron.setAttribute('aria-hidden', 'true');
  tail.append(element('span', count, 'source-count'), chevron);
  const metrics = element('span', '', 'device-stats');
  metrics.append(element('span', '', 'device-upload'), element('span', '', 'device-download'), element('span', '', 'device-usage'));
  toggle.append(name, metrics, tail);
  scroll.append(history);
  clip.append(scroll);
  slide.append(clip);
  toggle.addEventListener('click', () => {
    const opening = toggle.getAttribute('aria-expanded') === 'false';
    toggle.setAttribute('aria-expanded', String(opening));
    slide.inert = !opening;
  });
  const heading = element('div', '', 'device-row-head');
  heading.append(toggle);
  if (canRename) {
    const button = element('button', '修改备注', 'btn device-rename');
    button.type = 'button';
    button.addEventListener('click', () => {
      remarkEditor = { key, title, item: selected, generation: detailGeneration };
      $('remarkSource').textContent = title + ' · ' + label.querySelector('small').textContent;
      $('remarkInput').value = sourceRemarks[key] || '';
      message('remarkError');
      remarkDialog.showModal();
    });
    heading.append(button);
  }
  row.append(heading, slide);
  setSourceStats(row);
  return row;
}

function setSourceStats(row, uploadRate, downloadRate, bytes) {
  const rateText = value => value == null ? '—' : speed(value) + ' Mbps';
  row.querySelector('.device-upload').textContent = '↑ ' + rateText(uploadRate);
  row.querySelector('.device-download').textContent = '↓ ' + rateText(downloadRate);
  row.querySelector('.device-usage').textContent = '已用 ' + (bytes == null ? '—' : transferred(bytes));
}

function setSourcePresence(row, online) {
  const badge = row.querySelector('.device-presence');
  const label = online === true ? '在线' : online === false ? '离线' : '状态未知';
  if (badge.textContent !== label) badge.textContent = label;
  badge.classList.toggle('is-online', online === true);
}

function updateSourceRow(container, rows, key, title, address, count, history, online) {
  let row = rows.get(key);
  if (!row) {
    row = sourceRow(key, title, address, count, history, key !== 'unknown');
    container.append(row);
  } else {
    const label = row.querySelector('.device-name > span');
    label.querySelector('small').textContent = address;
    label.title = label.querySelector('b').textContent + ' · ' + address;
    const scroll = row.querySelector('.device-scroll');
    scroll.setAttribute('aria-label', label.title);
    scroll.replaceChildren(history);
    row.querySelector('.source-count').textContent = count;
    rows.delete(key);
  }
  setSourcePresence(row, online);
  return row;
}

function sourceRows(container) {
  const rows = new Map([...container.querySelectorAll('.device-row')].map(row => [row.dataset.source, row]));
  if (!rows.size) container.replaceChildren();
  return rows;
}

const seenText = at => at ? '最近在线 ' + date(at) : '暂无连接详情。';

function renderSources({ events = [], sources: known = [] }, allOffline) {
  const sources = new Map();
  for (const event of events) {
    if (!sources.has(event.sourceIp)) sources.set(event.sourceIp, []);
    sources.get(event.sourceIp).push(event);
  }
  const statuses = new Map(known.map(source => [source.ip, source]));
  for (const ip of sources.keys()) {
    if (!statuses.has(ip)) statuses.set(ip, { ip, lastSeen: sources.get(ip)[0]?.at });
  }
  const container = $('devices');
  const remaining = sourceRows(container);
  for (const [ip, source] of statuses) {
    const visits = sources.get(ip) ?? [];
    const history = element('ul', '', 'visits');
    for (const visit of visits) {
      const target = visit.target.includes(':') ? '[' + visit.target + ']' : visit.target;
      const li = element('li');
      li.append(element('span', target + ':' + visit.port + ' · ' + visit.protocol), element('time', date(visit.at)));
      history.append(li);
    }
    updateSourceRow(container, remaining, ip, '来源 IP', ip, visits.length + ' 条记录',
      visits.length ? history : element('p', seenText(source.lastSeen), 'help device-empty'),
      source.online ?? (allOffline ? false : null));
  }
  for (const row of remaining.values()) row.remove();
  if (!statuses.size) container.replaceChildren(element('p', '暂无已记录的连接来源。', 'help'));
}

function transferred(value) {
  const unit = value < 1024 ? 0 : Math.min(byteUnits.length - 1, Math.floor(Math.log2(value) / 10));
  return number.format(value / 1024 ** unit) + ' ' + byteUnits[unit];
}

function connectionRates(device, previous, at) {
  if (!previous || at <= previous.at) return {};
  const before = new Map(previous.counters.map(([id, , upload, download]) => [id, [upload, download]]));
  let upload = 0;
  let download = 0;
  for (const [id, start, sent, received] of device.counters) {
    const last = before.get(id);
    if (last || start >= previous.at) {
      upload += Math.max(0, sent - (last?.[0] ?? 0));
      download += Math.max(0, received - (last?.[1] ?? 0));
    }
  }
  const seconds = (at - previous.at) / 1000;
  return { upload: upload / seconds, download: download / seconds };
}

const counters = device => device.counters ?? device.connections.map(c => [c.id, c.at, c.upload, c.download]);

function renderLegacy(snapshot, previous) {
  const { state, devices = [] } = snapshot;
  $('deviceCount').textContent = state === 'ready' ? snapshot.count + ' 条活动连接' : '本机统计暂不可用';
  $('detailUsage').textContent = state === 'ready' ? transferred(snapshot.upload + snapshot.download) : '—';
  $('detailRate').title = '根据两次采样中可见的连接估算';
  const before = new Map(previous?.devices.map(device => [device.key, counters(device)]));
  let uploadRate = 0;
  let downloadRate = 0;
  $('detailRate').textContent = '—';
  const container = $('devices');
  if (!devices.length) {
    const empty = {
      inactive: '本机 Clash Verge 当前未使用这份订阅。',
      unavailable: '暂时无法从本机 Clash Verge 读取这份订阅的连接。',
      ready: '本机当前没有经这份订阅节点转发的活动连接。',
    };
    const text = empty[state] || empty.unavailable;
    if (container.textContent !== text) container.replaceChildren(element('p', text, 'help'));
    return;
  }
  const remaining = sourceRows(container);
  for (const device of devices) {
    const history = element('ul', '', 'visits');
    for (const connection of device.connections) {
      const { target, port, network, at, node, upload, download } = connection;
      const destination = target.includes(':') ? '[' + target + ']' : target;
      const item = element('li');
      const description = element('span', (destination || '目标未知') + (port ? ':' + port : '') + (network ? ' · ' + network.toUpperCase() : ''));
      description.append(element('small', node + ' · ↑ ' + transferred(upload) + ' · ↓ ' + transferred(download)));
      item.append(description);
      if (at != null) item.append(element('time', date(at)));
      history.append(item);
    }
    const title = device.local ? device.name + '（本机）' : '来源 IP';
    const address = device.addresses.join(' · ') || 'IP 未知';
    const count = device.count + ' 条连接';
    const online = device.online ?? (state === 'ready' ? device.count > 0 : null);
    const row = updateSourceRow(container, remaining, device.key, title, address, count,
      device.connections.length ? history : element('p', seenText(device.lastSeen), 'help device-empty'), online);
    const rates = online === false ? { upload: 0, download: 0 } : online ? connectionRates({ counters: counters(device) }, previous && {
      at: previous.at, counters: before.get(device.key) ?? [],
    }, snapshot.at) : {};
    const used = device.upload == null ? device.connections.reduce((sum, c) => sum + c.upload + c.download, 0)
      : device.upload + device.download;
    setSourceStats(row, rates.upload, rates.download, online ? used : null);
    uploadRate += rates.upload ?? 0;
    downloadRate += rates.download ?? 0;
  }
  for (const row of remaining.values()) row.remove();
  if (state === 'ready' && previous && snapshot.at > previous.at) {
    $('detailRate').textContent = speed(uploadRate) + ' / ' + speed(downloadRate) + ' Mbps';
  }
}

async function openDetail(item, notice = '', updateNotice = '') {
  clearTimeout(liveTimer);
  const generation = ++detailGeneration;
  selected = item;
  sourceRemarks = {};
  $('detailName').textContent = item.name;
  $('detailType').textContent = describe(item);
  $('detailLink').value = item.url || '';
  $('copy').disabled = !item.url;
  $('copy').textContent = '复制链接';
  message('detailError', notice);
  message('detailNotice', updateNotice);
  $('dialogActions').hidden = !item.id;
  $('detailRate').title = '';
  summarizeDetail(item);
  $('deviceHeading').textContent = item.id ? '连接来源与访问记录' : '本机代理设备';
  $('deviceHint').textContent = item.id ? '同一来源 IP 可能对应多台设备。用量和网速按订阅统计。'
    : '在线表示本机 Clash Verge 当前观测到活动代理连接。按设备保留观测历史，网速和用量来自活动连接。';
  $('devices').replaceChildren(element('p', '正在读取连接数据…', 'help'));
  if (!dialog.open) dialog.showModal();
  const current = () => dialog.open && generation === detailGeneration;
  const saved = await api(remarkPath(item), 'GET', undefined, '/api/vpn')
    .then(result => result.remarks ?? {}).catch(() => ({}));
  if (!current()) return;
  sourceRemarks = saved;
  if (!item.id) {
    let previous;
    let lastDevices = [];
    const poll = async () => {
      const data = await api('/existing/' + item.key + '/connections', 'GET', undefined, '/api/vpn')
        .catch(() => ({ state: 'unavailable', devices: lastDevices.map(device => ({
          ...device, online: null, count: 0, counters: [], connections: [],
        })) }));
      if (!current()) return;
      renderLegacy(data, previous);
      lastDevices = data.devices ?? lastDevices;
      previous = data.state === 'ready' ? data : undefined;
      liveTimer = setTimeout(poll, 4000);
    };
    void poll();
    return;
  }
  if (item.status === 'active') {
    api('/' + item.id + '/link').then(result => {
      if (current() && selected.status === 'active') {
        $('detailLink').value = result.url;
        $('copy').disabled = false;
      }
    }).catch(error => { if (current()) message('detailError', error.message); });
  }
  let lastResult;
  const poll = async () => {
    try {
      const result = await api('/' + item.id + '/events');
      if (!current()) return;
      lastResult = result;
      renderSources(result, result.sources == null && connected && selected.online === 0);
    } catch (error) {
      if (!current()) return;
      if (lastResult) renderSources({ ...lastResult, sources: lastResult.sources?.map(source => ({
        ...source, online: null,
      })) }, false);
      else $('devices').replaceChildren(element('p', error.message, 'error'));
    }
    liveTimer = setTimeout(poll, 4000);
  };
  void poll();
}

$('cancelRemark').addEventListener('click', () => remarkDialog.close());
remarkDialog.addEventListener('cancel', event => {
  if ($('saveRemark').disabled) event.preventDefault();
});
$('remarkForm').addEventListener('submit', async event => {
  event.preventDefault();
  const editor = remarkEditor;
  const save = $('saveRemark');
  if (save.disabled || !editor) return;
  const input = $('remarkInput');
  save.disabled = $('cancelRemark').disabled = input.disabled = true;
  message('remarkError');
  try {
    const { remark } = await api(remarkPath(editor.item), 'PATCH', { source: editor.key, remark: input.value }, '/api/vpn');
    if (editor.generation === detailGeneration) {
      sourceRemarks[editor.key] = remark;
      const row = [...$('devices').querySelectorAll('.device-row')].find(row => row.dataset.source === editor.key);
      if (row) {
        const name = remark || editor.title;
        const label = row.querySelector('.device-name > span');
        label.querySelector('b').textContent = name;
        label.title = name + ' · ' + label.querySelector('small').textContent;
        row.querySelector('.device-scroll').setAttribute('aria-label', label.title);
      }
    }
    remarkDialog.close();
  } catch (error) {
    message('remarkError', error.message === '接口不存在'
      ? '当前 ATB 后端缺少备注接口。请从托盘退出桌面应用或停止独立服务，再重新启动。'
      : error.message);
  } finally {
    save.disabled = $('cancelRemark').disabled = input.disabled = false;
  }
});

async function refresh() {
  if (refreshing) return refreshing;
  const revision = listRevision;
  refreshing = (async () => {
    try {
      const result = await api();
      if (revision !== listRevision) return;
      items = result.subscriptions.filter(item => item.state !== 'revoked');
      connected = true;
      $('status').textContent = result.engineOnline ? 'VPN 节点在线' : 'VPN 节点统计暂不可用';
      renderEntries();
      const updated = selected?.id && items.find(item => item.id === selected.id);
      if (dialog.open && selected?.id) {
        if (!updated) {
          if (remarkDialog.open) remarkDialog.close();
          dialog.close();
        } else {
          const changedAvailability = (updated.status === 'active') !== (selected.status === 'active');
          if (changedAvailability) void openDetail(updated);
          else { selected = updated; summarizeDetail(updated); }
        }
      }
      if (editId && !items.some(item => item.id === editId)) resetForm();
    } catch (error) {
      connected = false;
      $('status').textContent = error.message;
    } finally {
      syncControls();
      refreshing = null;
    }
  })();
  return refreshing;
}

async function loadExisting() {
  try {
    const result = await api('/existing', 'GET', undefined, '/api/vpn');
    existing = result.subscriptions;
    renderEntries();
    message('error');
  } catch (error) { message('error', error.message); }
}

function updatePeriod() {
  const custom = $('period').value === 'custom';
  $('dateField').hidden = !custom;
  $('date').required = custom;
}

function resetForm(notice = defaultNotice) {
  form.reset();
  editId = undefined;
  editExpiry = undefined;
  $('builderTitle').textContent = '新建订阅链接';
  $('save').textContent = '创建订阅链接';
  $('cancelEdit').hidden = true;
  $('notice').className = 'help';
  $('notice').textContent = notice;
  updatePeriod();
}

$('edit').addEventListener('click', () => {
  const item = selected;
  dialog.close();
  editId = item.id;
  $('builderTitle').textContent = '编辑订阅设置';
  $('save').textContent = '保存订阅设置';
  $('cancelEdit').hidden = false;
  $('notice').className = 'help';
  $('notice').textContent = '保存变更后，使用旧配置的客户端须在原订阅地址更新后才能继续连接。';
  $('name').value = item.name;
  $('period').value = item.expiresAt ? 'custom' : '';
  const expiry = new Date(item.expiresAt);
  $('date').value = item.expiresAt ? new Date(item.expiresAt - expiry.getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
  editExpiry = { value: $('date').value, timestamp: item.expiresAt };
  $('quota').value = item.quotaBytes ? item.quotaBytes / 1024 ** 3 : '';
  $('upload').value = item.upMbps ?? '';
  $('download').value = item.downMbps ?? '';
  $('record').checked = item.recordTargets;
  updatePeriod();
  $('name').focus();
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (changing || !connected) return;
  const name = $('name').value.trim();
  if (!name) { $('notice').textContent = '请输入订阅名称。'; $('name').focus(); return; }
  changing = true;
  syncControls();
  const id = editId;
  const period = $('period').value;
  const dateValue = $('date').value;
  const customExpiry = editExpiry?.value === dateValue ? editExpiry.timestamp : new Date(dateValue).getTime();
  const expiresAt = period === 'custom' ? customExpiry : period ? Date.now() + Number(period) * 86400000 : null;
  try {
    const result = await api(id ? '/' + id : '', id ? 'PATCH' : 'POST', {
      name, expiresAt, quotaBytes: $('quota').value ? Math.round(Number($('quota').value) * 1024 ** 3) : null,
      upMbps: $('upload').value ? Number($('upload').value) : null,
      downMbps: $('download').value ? Number($('download').value) : null,
      recordTargets: $('record').checked,
    });
    const updateNotice = result.configurationChanged ? '设置已保存。请让用户在 Clash 中更新原订阅链接，恢复代理连接。' : '';
    resetForm(updateNotice || (id ? '订阅设置已保存。' : '订阅已创建，表单已恢复默认设置。'));
    $('notice').className = 'help success';
    await refresh();
    void openDetail(result.subscription, result.disconnectPending ? '正在使旧连接失效，请稍后刷新。' : '', updateNotice);
  } catch (error) {
    $('notice').className = 'help error';
    $('notice').textContent = error.message;
  } finally { changing = false; syncControls(); }
});

async function change(state) {
  if (changing || !selected?.id) return;
  changing = true;
  syncControls();
  const item = selected;
  try {
    const result = await api('/' + item.id, 'PATCH', { state });
    if (result.subscription.state === 'revoked') {
      listRevision++;
      if (dialog.open && selected?.id === item.id) dialog.close();
      items = items.filter(entry => entry.id !== item.id);
      if (editId === item.id) resetForm();
      renderEntries();
      return;
    }
    await refresh();
    if (dialog.open && selected?.id === item.id) {
      void openDetail(result.subscription, result.disconnectPending ? '已保存状态。节点尚未确认断开，会自动重试。' : '');
    }
  } catch (error) { message('detailError', error.message); }
  finally { changing = false; syncControls(); }
}

$('copy').addEventListener('click', async () => {
  const input = $('detailLink');
  input.select();
  try { await navigator.clipboard.writeText(input.value); $('copy').textContent = '已复制'; }
  catch { $('copy').textContent = document.execCommand('copy') ? '已复制' : '请手动复制'; }
});
$('close').addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => {
  if (dialog.open) return;
  clearTimeout(liveTimer);
  detailGeneration++;
  selected = undefined;
  $('detailLink').value = '';
  $('devices').replaceChildren();
});
$('pause').addEventListener('click', () => void change(selected.state === 'paused' ? 'active' : 'paused'));
$('revoke').addEventListener('click', () => {
  $('confirmRevoke').returnValue = '';
  $('confirmRevoke').showModal();
});
$('confirmRevoke').addEventListener('close', () => {
  if ($('confirmRevoke').returnValue === 'revoke') void change('revoked');
});
$('cancelEdit').addEventListener('click', () => resetForm());
$('period').addEventListener('change', updatePeriod);
$('refresh').addEventListener('click', () => { void loadExisting(); void refresh(); });
for (const control of document.querySelectorAll('[data-mode]')) {
  control.addEventListener('click', () => {
    mode = control.dataset.mode;
    try { localStorage.setItem('atb.vpn.view', mode); } catch {}
    renderEntries();
  });
}
resetForm();
renderEntries();
void loadExisting();
void refresh();
setInterval(() => { if (!document.hidden && !changing) void refresh(); }, 4000);
