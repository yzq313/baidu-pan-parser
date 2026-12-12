/* ==========================================================================
   管理后台逻辑 — 账号 / 卡密 / 设置 / 日志 / 密码
   所有管理接口均带管理员会话（httpOnly Cookie，credentials: same-origin）
   ========================================================================== */
'use strict';

const state = {
  currentView: 'overview',
  accounts: [],
  cards: [],
  admin: null,
  probe: null,
  selectedCards: new Set(),
  recordPage: 0,
  recordLimit: 20,
};

/* ---------------- 工具（formatSize/formatDate/escapeHtml/toast/setBtnLoading/copyText 见 shared.js） ---------------- */

function formatRemaining(ms) {
  if (ms === null || ms === undefined) return '';
  if (ms <= 0) return '已到期';
  const days = Math.floor(ms / 86400000);
  const hours = Math.floor((ms % 86400000) / 3600000);
  const minutes = Math.floor((ms % 3600000) / 60000);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分钟`;
  return `${Math.max(1, minutes)} 分钟`;
}

/**
 * 管理 API 请求：携带 cookie；401 且 needAdmin 时回到登录页
 */
async function adminApi(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  let data;
  try { data = await res.json(); }
  catch { throw new Error(`服务端返回异常（HTTP ${res.status}）`); }

  if (res.status === 401 && data?.needAdmin) {
    showLogin();
    throw new Error(data.message || '登录已失效，请重新登录');
  }
  if (!res.ok || data.ok === false) {
    throw new Error(data.message || `请求失败（HTTP ${res.status}）`);
  }
  return data;
}

/* ---------------- 登录 / 会话 ---------------- */

function showLogin(msg) {
  $('loginScreen').style.display = '';
  $('adminApp').style.display = 'none';
  const err = $('loginError');
  if (msg) {
    err.style.display = '';
    $('loginErrorMsg').textContent = msg;
  } else {
    err.style.display = 'none';
  }
  setTimeout(() => $('loginUser').focus(), 60);
}

function showAdmin(adminInfo) {
  state.admin = adminInfo;
  $('loginScreen').style.display = 'none';
  $('adminApp').style.display = '';
  $('adminUserLabel').textContent = `管理员 · ${adminInfo.username}`;
  loadOverview();
}

async function submitLogin() {
  const username = $('loginUser').value.trim();
  const password = $('loginPass').value;
  if (!username || !password) return toast('请输入用户名和密码', 'error');

  const btn = $('loginBtn');
  setBtnLoading(btn, true, '登录中');
  try {
    const res = await adminApi('/api/admin/login', {
      method: 'POST',
      body: { username, password },
    });
    $('loginPass').value = '';
    showAdmin(res.data.admin);
    toast('登录成功', 'success');
  } catch (err) {
    showLogin(err.message);
  } finally {
    setBtnLoading(btn, false);
  }
}

async function restoreSession() {
  try {
    const res = await adminApi('/api/admin/me');
    showAdmin({ id: res.data.id, username: res.data.username });
  } catch {
    showLogin();
  }
}

async function doLogout() {
  try { await adminApi('/api/admin/logout', { method: 'POST' }); } catch { /* ignore */ }
  state.admin = null;
  showLogin();
  toast('已退出登录');
}

/* ---------------- 移动端“更多”菜单 ---------------- */
function closeMobileMoreMenu() {
  const menu = $('mobileMoreMenu');
  const backdrop = $('mobileMoreBackdrop');
  const button = $('mobileMoreBtn');
  if (!menu || !backdrop || !button) return;
  menu.hidden = true;
  backdrop.hidden = true;
  button.setAttribute('aria-expanded', 'false');
}

function toggleMobileMoreMenu(force) {
  const menu = $('mobileMoreMenu');
  const backdrop = $('mobileMoreBackdrop');
  const button = $('mobileMoreBtn');
  if (!menu || !backdrop || !button) return;
  const open = force ?? menu.hidden;
  menu.hidden = !open;
  backdrop.hidden = !open;
  button.setAttribute('aria-expanded', String(open));
}

/* ---------------- 视图切换 ---------------- */

const VIEW_TITLES = {
  overview: '总览',
  accounts: '百度账号',
  cards: '卡密管理',
  records: '解析记录',
  logs: '运行日志',
  about: '关于',
  settings: '网站设置',
  password: '修改密码',
};

function minimalCookie(input) {
  const raw = String(input || '').trim().replace(/^cookie\s*:\s*/i, '');
  if (/[\x00-\x1f\x7f]/.test(raw)) return '';
  const fields = new Map();
  for (const part of raw.split(';')) {
    const match = /^(BDUSS|STOKEN|BAIDUID)=([^;\s]+)$/.exec(part.trim());
    if (!match) continue;
    if (fields.has(match[1]) && fields.get(match[1]) !== match[2]) return '';
    fields.set(match[1],match[2]);
  }
  return Array.from(fields, ([k,v]) => k+'='+v).join('; ');
}
async function showAbout(check=false) {
  const btn=$('checkRelease'), out=$('releaseStatus');
  if(btn.disabled)return;
  btn.disabled=true;out.textContent=check?'正在检查…':'读取版本中…';
  try {
    const {data}=await adminApi('/api/admin/accounts/about'+(check?'?check=1':''));
    $('localVersion').textContent='v'+data.current;
    out.textContent=!check?'尚未检查':data.failed?'无法获取 GitHub 版本，请稍后重试':(data.order>0?'发现新版本':data.order<0?'本地版本较新':'已是最新正式版')+' · '+data.latest;
  } catch {out.textContent='检查失败，请重试';} finally {btn.disabled=false;}
}
function switchView(view) {
  if(view==='about') showAbout();
  state.currentView = view;
  $$('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.view === view));
  $$('.mobile-tab[data-view]').forEach((n) => {
    const active = n.dataset.view === view;
    n.classList.toggle('active', active);
    if (active) n.setAttribute('aria-current', 'page');
    else n.removeAttribute('aria-current');
  });
  closeMobileMoreMenu();
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
  const t = $('toolbarTitle');
  if (t) t.textContent = VIEW_TITLES[view] || '';
  if (view === 'overview') loadOverview();
  if (view === 'accounts') loadAccounts();
  if (view === 'cards') loadCards();
  if (view === 'records') loadRecords();
  if (view === 'transfers') loadTransfers();
  if (view === 'logs') loadLogs();
  if (view === 'settings') loadSettings();
}

/* ---------------- 总览 ---------------- */

async function loadOverview() {
  try {
    const res = await adminApi('/api/admin/overview');
    const d = res.data;
    $('ovAccountTotal').textContent = d.accounts.total;
    $('ovAccountOk').textContent = d.accounts.ok;
    $('ovCardTotal').textContent = d.cards.total;
    $('ovCardActive').textContent = d.cards.active;
    $('ovVolumeTotal').textContent = formatSize(d.volume?.totalBytes || 0);
    $('ovVolume24h').textContent = formatSize(d.volume?.bytes24h || 0);
    $('ovVolume24h').title = d.volume?.count24h ? `24 小时内成功解析 ${d.volume.count24h} 条` : '暂无解析';
    $('accountCount').textContent = d.accounts.total;
    $('cardCount').textContent = d.cards.total;

    // 转存统计
    const t = d.transfers || {};
    $('ovTransfersTotal').textContent = t.total || 0;
    $('ovTransfersCompleted').textContent = t.completed || 0;
    $('ovTransfersFailed').textContent = t.failed || 0;
    $('ovTransfersToday').textContent = t.today || 0;

    const kv = [
      ['默认账号', d.accounts.default || '未设置'],
      ['异常账号', d.accounts.error],
      ['未使用卡密', d.cards.unused],
      ['已禁用 / 过期', d.cards.disabled + d.cards.expired],
      ['VIP 转存总计', `${t.completed || 0}/${t.total || 0}`],
      ['今日转存', `${t.today || 0} 次`],
      ['服务器时间', formatDate(d.server.time)],
    ];
    $('ovStatus').innerHTML = kv.map(([k, v]) =>
      `<div class="kv-row"><span class="kv-key">${escapeHtml(k)}</span><span class="kv-val">${escapeHtml(String(v))}</span></div>`
    ).join('');

    const rows = d.recentLogs || [];
    $('ovLogsEmpty').style.display = rows.length ? 'none' : '';
    $('ovLogs').innerHTML = rows.map((r) => `
      <div class="log-row">
        <span class="log-time">${escapeHtml(r.created_at)}</span>
        <span class="${r.ok ? 'log-ok' : 'log-fail'}">${r.ok ? 'OK ' : 'ERR'}</span>
        <span class="log-msg">${escapeHtml(r.message || '')}${r.errno != null ? ` <span class="muted">(errno=${r.errno})</span>` : ''}</span>
      </div>`).join('');
  } catch (err) {
    toast(`总览加载失败：${err.message}`, 'error');
  }
}

/* ---------------- 账号管理 ---------------- */

async function loadAccounts() {
  try {
    const res = await adminApi('/api/admin/accounts');
    state.accounts = res.data || [];
    renderAccounts();
  } catch (err) {
    toast(`账号加载失败：${err.message}`, 'error');
  }
}

function renderAccounts() {
  const list = $('accountList');
  if (!state.accounts.length) {
    list.innerHTML = '';
    $('accountEmpty').style.display = '';
    return;
  }
  $('accountEmpty').style.display = 'none';

  list.innerHTML = state.accounts.map((a) => {
    const pct = a.quotaTotal ? Math.min(100, (a.quotaUsed / a.quotaTotal) * 100) : 0;
    const cls = pct > 90 ? 'high' : pct > 70 ? 'mid' : '';
    const title = a.username || a.name || '未识别账号';
    const initial = title.trim().charAt(0).toUpperCase() || 'B';
    const avatar = a.avatar
      ? `<img src="${escapeHtml(a.avatar)}" alt="" onerror="this.replaceWith(document.createTextNode('${escapeHtml(initial)}'))">`
      : escapeHtml(initial);
    const remark = a.name && a.name !== title ? `备注：${a.name}` : '';
    const uaBadge = a.uaType && a.uaType !== 'browser' ? `<span class="ua-badge ua-${a.uaType}" title="User-Agent 来源：${a.uaType === 'android' ? 'Android 客户端' : 'iOS 客户端'}">${a.uaType === 'android' ? 'Android' : 'iOS'}</span>` : '';
    const subtitle = [uaBadge, remark, a.uid || 'uid 未识别'].filter(Boolean).join(' · ');
    const st = { ok: ['ok', '正常'], error: ['err', '异常'], verify_required: ['err', '待人工验证'], unknown: ['idle', '未检测'] }[a.status] || ['idle', '未检测'];
    const vip = VIP_BADGE[a.vipType];
    const ROLE_LABEL = { all: ['通用', '通用：浏览文件 + 生成直链'], browse: ['仅浏览', '仅浏览：只获取文件列表，不生成直链'], download: ['仅下载', '仅下载：只生成直链（会员号推荐）'] };
    const roleInfo = ROLE_LABEL[a.role || 'all'];
    // 停用态：徽标"默认"改为"停用"，指示灯强制黄色
    const stateBadge = a.enabled
      ? (a.isDefault ? '<span class="default-badge">默认</span>' : '')
      : '<span class="disabled-badge">停用</span>';
    const roleBadge = (a.role && a.role !== 'all')
      ? `<span class="role-badge role-${a.role}" title="${escapeHtml(roleInfo[1])}">${roleInfo[0]}</span>`
      : '';
    const dotCls = a.enabled ? st[0] : 'warn';
    if (a.status === 'verify_required' && a.lastFailure?.created_at) {
      a = { ...a, statusMsg: (a.statusMsg || '下载待验证') + ' · 最近解析失败：' + a.lastFailure.created_at + (a.lastFailure.errno ? '（' + a.lastFailure.errno + '）' : '') };
    }
    const dotTitle = a.enabled ? (a.statusMsg || st[1]) : '账号已停用，不参与解析';
    const checkMessage = a.statusMsg && a.status !== 'ok' ? `<div class="account-check-message is-error" role="status">${escapeHtml(a.statusMsg)}</div>` : (a.status === 'ok' && a.statusMsg ? `<div class="account-check-message is-ok" role="status">${escapeHtml(a.statusMsg)}</div>` : '<div class="account-check-message" role="status" hidden></div>');
    return `
    <div class="account-card${a.enabled ? '' : ' is-disabled'}">
      <div class="account-head">
        <div class="avatar">${avatar}</div>
        <div style="min-width:0;flex:1">
          <div class="account-name"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(title)}</span>${stateBadge}${roleBadge}${vip ? `<span class="vip-badge ${vip[0]}">${vip[1]}</span>` : ''}</div>
          <div class="account-uid">${escapeHtml(subtitle)}</div>
        </div>
        <span class="status-dot ${dotCls}" title="${escapeHtml(dotTitle)}"></span>
      </div>
      ${a.vipType === 2 || a.svipExpiresOn ? `<div class="account-svip-expiry">超级会员到期日 <b>${escapeHtml(a.svipExpiresOn || '未记录')}</b>${a.svipExpiresOn ? '<span>手动记录</span>' : ''}</div>` : ''}
      <div class="account-svip-expiry" title="账号添加到本站的服务器本地时间">添加日期 <b>${escapeHtml(a.createdAt ? formatDate(a.createdAt) : '未记录')}</b></div>
      ${a.quotaTotal
        ? `<div><div class="quota-text"><span>已用 ${formatSize(a.quotaUsed)}</span><span>共 ${formatSize(a.quotaTotal)}</span></div><div class="quota-bar" style="margin-top:5px"><div class="quota-fill ${cls}" style="width:${pct.toFixed(1)}%"></div></div></div>`
        : '<div class="quota-text"><span>容量信息未知</span></div>'}
      <div class="account-traffic">
        <span title="该账号累计解析成功的文件总大小">累计解析 <b>${a.parseTotalBytes ? formatSize(a.parseTotalBytes) : '0'}</b></span>
        <span title="该账号今天（本地时间）解析成功的文件总大小">今日已解析 <b>${a.parseTodayBytes ? formatSize(a.parseTodayBytes) : '0'}</b></span>
      </div>
      <div class="account-cookie">${escapeHtml(a.cookieMask || '')}</div>
      ${checkMessage}
      <div class="account-actions">
        <select class="select select-sm" data-act="role" title="账号角色分工" style="max-width:110px">
          <option value="all" ${(a.role || 'all') === 'all' ? 'selected' : ''}>通用</option>
          <option value="browse" ${a.role === 'browse' ? 'selected' : ''}>仅浏览</option>
          <option value="download" ${a.role === 'download' ? 'selected' : ''}>仅下载</option>
        </select>
        ${a.isDefault ? '' : '<button class="btn btn-sm" data-act="default">设为默认</button>'}
        <button class="btn btn-sm" data-act="enabled">${a.enabled ? '停用' : '启用'}</button>
        <button class="btn btn-sm" data-act="check">检测</button>
        <button class="btn btn-sm" data-act="manage">账号管理</button>
        <button class="btn btn-sm btn-danger" data-act="del">删除</button>
      </div>
    </div>`;
  }).join('');

  list.querySelectorAll('.account-card').forEach((card, idx) => {
    const acc = state.accounts[idx];
    card.querySelectorAll('[data-act]').forEach((btn) => {
      if (btn.tagName === 'SELECT') {
        btn.addEventListener('change', () => handleAccountAction(acc, 'role', btn));
      } else {
        btn.addEventListener('click', () => handleAccountAction(acc, btn.dataset.act, btn));
      }
    });
  });
}

async function handleAccountAction(acc, act, btn) {
  if (act === 'role') {
    const role = btn.value;
    try {
      const res = await adminApi(`/api/admin/accounts/${acc.id}/role`, { method: 'POST', body: { role } });
      toast(res.message, 'success');
      await loadAccounts();
    } catch (err) {
      toast(err.message, 'error');
      btn.value = acc.role || 'all';
    }
    return;
  }
  if (act === 'del') {
    if (!confirm(`确定删除账号「${acc.username || acc.name}」？该操作不可恢复。`)) return;
    setBtnLoading(btn, true, '删除中');
    try {
      await adminApi(`/api/admin/accounts/${acc.id}`, { method: 'DELETE' });
      toast('账号已删除', 'success');
      await loadAccounts();
    } catch (err) { toast(err.message, 'error'); setBtnLoading(btn, false); }
    return;
  }
  if (act === 'default') {
    try {
      await adminApi(`/api/admin/accounts/${acc.id}/default`, { method: 'POST' });
      toast(`已将「${acc.username || acc.name}」设为默认账号`, 'success');
      await loadAccounts();
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (act === 'enabled') {
    try {
      const res = await adminApi(`/api/admin/accounts/${acc.id}/enabled`, { method: 'POST', body: { enabled: !acc.enabled } });
      toast(res.message, 'success');
      await loadAccounts();
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (act === 'check') {
    const card = btn.closest('.account-card');
    const messageEl = card?.querySelector('.account-check-message');
    setBtnLoading(btn, true, '检测中');
    try {
      const res = await adminApi(`/api/admin/accounts/${acc.id}/check`, { method: 'POST' });
      const updated = res.data || {};
      Object.assign(acc, updated);
      if (messageEl) {
        messageEl.hidden = false;
        messageEl.textContent = res.message;
        messageEl.className = `account-check-message ${res.ok ? 'is-ok' : 'is-error'}`;
      }
      const dot = card?.querySelector('.status-dot');
      if (dot) { dot.className = `status-dot ${acc.enabled ? (res.ok ? 'ok' : 'err') : 'warn'}`; dot.title = acc.enabled ? res.message : '账号已停用，不参与解析'; }
    } catch (err) {
      if (messageEl) { messageEl.hidden = false; messageEl.textContent = err.message; messageEl.className = 'account-check-message is-error'; }
    } finally {
      setBtnLoading(btn, false);
    }
    return;
  }
  if (act === 'manage') {
    openAccountManage(acc);
  }
}

/* ---------------- 账号弹窗（添加 / 编辑复用） ---------------- */

let editingAccountId = null;

function resetAccountModal() {
  $('accCookie').value = '';
  $('accName').value = '';
  $('accUaType').value = 'browser';
  $('accSvipExpiry').value = '';
  $('accSvipExpiryField').hidden = true;
}

/** 添加模式 */
function openAccountModal() {
  editingAccountId = null;
  resetAccountModal();
  $('accountModalTitle').textContent = '添加百度账号';
  $('accountModalSub').textContent = 'Cookie 仅保存在本地服务端并加密存储，不会上传到任何第三方。';
  $('accCookieLabel').textContent = '① 百度网盘 Cookie（需包含 BDUSS）';
  $('accCookie').placeholder = 'BDUSS=xxxxxxxx;STOKEN=yyyy;BAIDUID=zzzz;...';
  $('accSave').textContent = '保存并校验';
  $('accDefault').checked = state.accounts.length === 0;
  $('accountModal').classList.add('show');
  setTimeout(() => $('accCookie').focus(), 80);
}

/** 编辑模式：修改备注 / Cookie（可留空） */
function openAccountManage(acc) {
  editingAccountId = acc.id;
  resetAccountModal();
  $('accountModalTitle').textContent = `账号管理 · ${acc.username || acc.name || `#${acc.id}`}`;
  $('accountModalSub').textContent = 'Cookie 留空则保留现有，填入新 Cookie 会自动校验并刷新账号信息。';
  $('accCookieLabel').textContent = '① 百度网盘 Cookie（留空则保留现有）';
  $('accCookie').placeholder = '留空不修改；粘贴新 Cookie 自动校验';
  $('accName').value = acc.name === acc.username ? '' : (acc.name || '');
  $('accName').placeholder = '账号备注（可选）';
  $('accUaType').value = acc.uaType || 'browser';
  $('accSvipExpiry').value = acc.svipExpiresOn || '';
  $('accSvipExpiryField').hidden = false;
  $('accSave').textContent = '保存修改';
  $('accDefault').checked = !!acc.isDefault;
  $('accountModal').classList.add('show');
  setTimeout(() => $('accName').focus(), 80);
}

function closeAccountModal() {
  editingAccountId = null;
  $('accountModal').classList.remove('show');
}

/** 添加 / 编辑账号 */
async function saveAccount() {
  const rawCookie = $('accCookie').value.trim();
  const cookie = minimalCookie(rawCookie);
  if(rawCookie && !cookie) return toast('Cookie 格式错误或字段冲突','error');
  $('accCookie').value = cookie;
  const name = $('accName').value.trim();
  const isDefault = $('accDefault').checked;
  const uaType = $('accUaType').value;

  /* ---- 编辑模式：改备注 / 用户名 / Cookie（可选） ---- */
  if (editingAccountId) {
    if (!$('accSvipExpiry').reportValidity()) return;
    const body = { is_default: isDefault, ua_type: uaType, svip_expires_on: $('accSvipExpiry').value };
    if (name) body.name = name;
    if (cookie) body.cookie = cookie;
    if (cookie && !/BDUSS=/.test(cookie)) {
      return toast('Cookie 中未找到 BDUSS 字段，请确认复制了完整 Cookie', 'error');
    }
    const btn = $('accSave');
    setBtnLoading(btn, true, '保存中…');
    try {
      const res = await adminApi(`/api/admin/accounts/${editingAccountId}`, { method: 'PUT', body });
      toast(res.message || '账号已更新', 'success');
      closeAccountModal();
      await loadAccounts();
    } catch (err) { toast(err.message, 'error'); }
    finally { setBtnLoading(btn, false); }
    return;
  }

  /* ---- 添加模式 ---- */
  if (!cookie) return toast('请填写百度网盘 Cookie', 'error');
  if (!/BDUSS=/.test(cookie)) {
    return toast('Cookie 中未找到 BDUSS 字段，请确认复制了完整 Cookie', 'error');
  }

  const btn = $('accSave');
  setBtnLoading(btn, true, '校验中…');
  try {
    const res = await adminApi('/api/admin/accounts', {
      method: 'POST',
      body: { name, cookie, is_default: isDefault, ua_type: uaType },
    });
    toast(res.message || '账号添加成功', 'success');
    closeAccountModal();
    await loadAccounts();
  } catch (err) { toast(err.message, 'error'); }
  finally { setBtnLoading(btn, false); }
}

/* ---------------- 卡密管理 ---------------- */

async function loadCards() {
  try {
    const [listRes, statsRes] = await Promise.all([
      adminApi('/api/admin/cards/list'),
      adminApi('/api/admin/cards/stats'),
    ]);
    state.cards = listRes.data || [];
    const ids = new Set(state.cards.map((c) => c.id));
    state.selectedCards = new Set([...state.selectedCards].filter((id) => ids.has(id)));
    renderCards();
    const s = statsRes.data;
    $('cardStatTotal').textContent = s.total;
    $('cardStatUnused').textContent = s.unused;
    $('cardStatActive').textContent = s.active;
    $('cardStatDead').textContent = s.disabled + s.expired;
  } catch (err) { toast(`卡密加载失败：${err.message}`, 'error'); }
}

const CARD_STATUS_LABEL = { unused: '未使用', active: '已激活', disabled: '已禁用', expired: '已过期' };
const CARD_TYPE_LABEL = { time: '时长卡', count: '次数卡', permanent: '永久卡' };
const VIP_BADGE = {
  2: ['svip', '超级会员'],
  1: ['vip', '普通会员'],
  0: ['normal', '普通用户'],
};

function renderCards() {
  const list = $('cardList');
  if (!state.cards.length) {
    list.innerHTML = '';
    $('cardEmpty').style.display = '';
    $('cardBulkBar').style.display = 'none';
    state.selectedCards.clear();
    $('cardSelectAll').checked = false;
    $('cardSelectAll').indeterminate = false;
    return;
  }
  $('cardEmpty').style.display = 'none';
  $('cardBulkBar').style.display = '';
  list.innerHTML = state.cards.map((c) => {
    const meta = [CARD_TYPE_LABEL[c.type] || c.type];
    if (c.type === 'time' && c.days) meta.push(`${c.days} 天`);
    if (c.type === 'count') meta.push(`${c.usedCount || 0}/${c.totalUses} 次`);
    if (c.maxPoints > 0) meta.push(`点数 ${c.usedPoints || 0}/${c.maxPoints}`);
    if (c.maxFileSize > 0) meta.push(`单文件≤${formatSize(c.maxFileSize)}`);
    if (c.remainingMs !== null && c.remainingMs !== undefined && c.status !== 'unused') {
      meta.push(`剩余 ${c.remainingText || formatRemaining(c.remainingMs)}`);
    }
    if (c.bindDevice) meta.push('绑设备');
    if (c.expiresAt) meta.push(`到期 ${formatDate(c.expiresAt)}`);
    if (c.note) meta.push(c.note);
    return `
    <div class="card-row">
      <label class="card-select-label"><input type="checkbox" class="card-select" data-id="${c.id}" ${state.selectedCards.has(c.id) ? 'checked' : ''} aria-label="选择卡密 ${escapeHtml(c.cardMask)}"></label>
      <div class="file-icon other" style="width:28px;height:28px;font-size:10px">KEY</div>
      <div class="file-main">
        <div class="card-key">${escapeHtml(c.cardMask)}</div>
        <div class="file-meta">${escapeHtml(meta.join(' · '))}</div>
      </div>
      <span class="card-tag ${c.status}">${CARD_STATUS_LABEL[c.status] || c.status}</span>
      <div class="file-actions">
        ${c.status === 'disabled' ? `<button class="btn btn-sm" data-card-act="enable" data-id="${c.id}">启用</button>` : `<button class="btn btn-sm" data-card-act="disable" data-id="${c.id}">禁用</button>`}
        <button class="btn btn-sm btn-danger" data-card-act="del" data-id="${c.id}">删除</button>
      </div>
    </div>`;
  }).join('');

  list.querySelectorAll('.card-select').forEach((box) => {
    box.addEventListener('change', () => {
      const id = Number(box.dataset.id);
      if (box.checked) state.selectedCards.add(id);
      else state.selectedCards.delete(id);
      updateCardSelection();
    });
  });
  list.querySelectorAll('[data-card-act]').forEach((btn) => {
    btn.addEventListener('click', () => handleCardAction(btn.dataset.cardAct, Number(btn.dataset.id), btn));
  });
  updateCardSelection();
}

function updateCardSelection() {
  const total = state.cards.length;
  const selected = state.selectedCards.size;
  $('cardSelectedCount').textContent = `已选 ${selected} 张`;
  const all = $('cardSelectAll');
  all.checked = total > 0 && selected === total;
  all.indeterminate = selected > 0 && selected < total;
  const hasSelection = selected > 0;
  $('cardBulkCopy').disabled = !hasSelection;
  $('cardBulkEnable').disabled = !hasSelection;
  $('cardBulkDisable').disabled = !hasSelection;
  $('cardBulkDelete').disabled = !hasSelection;
}

async function bulkCardCopy() {
  const ids = [...state.selectedCards];
  if (!ids.length) return toast('请先勾选卡密', 'error');
  const btn = $('cardBulkCopy');
  setBtnLoading(btn, true, '取回中…');
  try {
    const res = await adminApi('/api/admin/cards/batch/copy', {
      method: 'POST',
      body: { ids },
    });
    if (!res.data?.text) return toast('所选卡密均为旧数据，明文不可恢复', 'error');
    copyText(res.data.text, res.message || `已复制 ${res.data.copied} 张卡密`);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    setBtnLoading(btn, false);
  }
}

async function bulkCardStatus(status) {
  const ids = [...state.selectedCards];
  if (!ids.length) return toast('请先勾选卡密', 'error');
  const isDisable = status === 'disabled';
  if (isDisable && !confirm(`确定禁用选中的 ${ids.length} 张卡密？相关会话会立即失效。`)) return;
  const btn = isDisable ? $('cardBulkDisable') : $('cardBulkEnable');
  setBtnLoading(btn, true, '处理中…');
  try {
    const res = await adminApi('/api/admin/cards/batch/status', {
      method: 'POST',
      body: { ids, status },
    });
    toast(res.message, 'success');
    state.selectedCards.clear();
    await loadCards();
  } catch (err) {
    toast(err.message, 'error');
    setBtnLoading(btn, false);
  }
}

async function bulkCardDelete() {
  const ids = [...state.selectedCards];
  if (!ids.length) return toast('请先勾选卡密', 'error');
  if (!confirm(`确定删除选中的 ${ids.length} 张卡密？删除后不可恢复。`)) return;
  const btn = $('cardBulkDelete');
  setBtnLoading(btn, true, '删除中…');
  try {
    const res = await adminApi('/api/admin/cards/batch/delete', {
      method: 'POST',
      body: { ids },
    });
    toast(res.message, 'success');
    state.selectedCards.clear();
    await loadCards();
  } catch (err) {
    toast(err.message, 'error');
    setBtnLoading(btn, false);
  }
}

async function handleCardAction(act, id, btn) {
  if (act === 'del') {
    if (!confirm('确定删除该卡密？删除后会话立即失效。')) return;
    setBtnLoading(btn, true, '删除中');
    try {
      await adminApi(`/api/admin/cards/${id}`, { method: 'DELETE' });
      toast('卡密已删除', 'success');
      await loadCards();
    } catch (err) { toast(err.message, 'error'); setBtnLoading(btn, false); }
    return;
  }
  const status = act === 'disable' ? 'disabled' : 'unused';
  setBtnLoading(btn, true, '处理中');
  try {
    await adminApi(`/api/admin/cards/${id}/status`, { method: 'POST', body: { status } });
    toast(act === 'disable' ? '卡密已禁用，会话已吊销' : '卡密已启用', 'success');
    await loadCards();
  } catch (err) { toast(err.message, 'error'); setBtnLoading(btn, false); }
}

async function generateCards() {
  const type = $('genType').value;
  const body = {
    count: Number($('genCount').value) || 1,
    type,
    days: Number($('genDays').value) || 0,
    total_uses: Number($('genUses').value) || 0,
    point_value: Number($('genPoints').value) || 1,
    max_points: Number($('genMaxPoints').value) || 0,
    max_file_size: Math.round((Number($('genMaxSize')?.value) || 0) * 1073741824),
    bind_device: $('genBind').checked,
    note: $('genNote').value.trim(),
  };
  const btn = $('genBtn');
  setBtnLoading(btn, true, '生成中…');
  try {
    const res = await adminApi('/api/admin/cards/generate', { method: 'POST', body });
    const keys = res.data.cards.map((c) => c.key);
    $('genResultCount').textContent = keys.length;
    $('genResultBox').textContent = keys.join('\n');
    $('genResultCard').style.display = '';
    $('genResultCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    toast(`已生成 ${keys.length} 张卡密，请及时保存`, 'success');
    await loadCards();
  } catch (err) { toast(err.message, 'error'); }
  finally { setBtnLoading(btn, false); }
}

/* ---------------- 解析记录 ---------------- */

async function loadRecords() {
  try {
    const { limit, recordPage } = state;
    const res = await adminApi(`/api/admin/records?limit=${limit}&offset=${recordPage * limit}`);
    const { rows, total } = res.data;
    const list = $('recordRows');
    $('recordCount').textContent = total;
    $('recordTotalBadge').textContent = total;
    $('recordEmpty').style.display = rows.length ? 'none' : '';
    list.innerHTML = rows.map((r, idx) => `
      <tr class="record-main${r.ok ? '' : ' is-fail'}${idx % 2 ? ' stripe' : ''}">
        <td><span class="record-status ${r.ok ? 'ok' : 'fail'}"><i></i>${r.ok ? '成功' : '失败'}</span></td>
        <td class="cell-mono"><button class="record-expand" title="展开详情" aria-label="展开详情">›</button>${r.id}</td>
        <td class="cell-mono" title="${escapeHtml(r.ip)}">${escapeHtml(r.ip || '-')}</td>
        <td class="cell-mono" title="${escapeHtml(r.fingerprint)}">${escapeHtml(r.fingerprint ? r.fingerprint.slice(0, 8) + '…' : '-')}</td>
        <td class="cell-file" title="${escapeHtml(r.file_name)}">${escapeHtml(r.file_name || '-')}</td>
        <td class="cell-num">${formatSize(r.file_size)}</td>
        <td title="${escapeHtml(r.card_mask)}"><span class="mask-tag${r.card_mask ? '' : ' free'}">${escapeHtml(r.card_mask || '免卡密')}</span></td>
        <td title="${escapeHtml(r.account_name)}">${escapeHtml(r.account_name || '-')}</td>
        <td class="cell-mono">${escapeHtml(formatDate(r.created_at))}</td>
      </tr>
      <tr class="record-detail" style="display:none">
        <td colspan="9">
          <div class="record-detail-grid">
            <span class="detail-label">状态</span><span>${r.ok ? '成功' : '失败'}${r.errno != null ? `（errno=${r.errno}）` : ''}</span>
            <span class="detail-label">说明</span><span>${escapeHtml(r.message || '-')}</span>
            <span class="detail-label">分享标识</span><span class="cell-mono">${escapeHtml(r.surl || '-')}</span>
          </div>
        </td>
      </tr>`).join('');

    const pages = Math.max(1, Math.ceil(total / limit));
    $('recordPager').style.display = total > limit ? '' : 'none';
    $('recordPagerInfo').textContent = `共 ${total} 条 · 第 ${recordPage + 1} / ${pages} 页`;
    $('recordPrevBtn').disabled = recordPage <= 0;
    $('recordNextBtn').disabled = recordPage >= pages - 1;
  } catch (err) {
    toast(`解析记录加载失败：${err.message}`, 'error');
  }
}

/* ---------------- 转存日志 ---------------- */

async function loadTransfers() {
  try {
    const res = await adminApi('/api/admin/transfer-logs?limit=50');
    const { rows, total, limit, offset } = res.data;
    const list = $('transfersList');
    $('transfersEmpty').style.display = rows.length ? 'none' : '';
    list.innerHTML = rows.map((r) => `
      <div class="log-row">
        <span class="log-time">${escapeHtml(r.created_at)}</span>
        <span class="${r.status === 'completed' ? 'log-ok' : 'log-fail'}">${r.status === 'completed' ? '完成' : '失败'}</span>
        <span class="log-msg">
          <b>${escapeHtml(r.account_name || `账号#${r.account_id}`)}</b>
          · ${escapeHtml(r.share_surl || '分享')}
          ${r.target_fs_id ? `<br><small class="muted">fs_id: ${escapeHtml(r.target_fs_id)}</small>` : ''}
          ${r.dlink ? `<br><small class="muted">直链: ${escapeHtml(r.dlink)}</small>` : ''}
          ${r.error_msg ? `<br><small class="muted error">${escapeHtml(r.error_msg)}</small>` : ''}
        </span>
      </div>`).join('');
    // 分页
    const totalPages = Math.ceil(total / limit);
    const pager = $('transfersPager');
    if (totalPages > 1) {
      pager.style.display = 'flex';
      $('transfersPagerInfo').textContent = `第 ${offset / limit + 1} / ${totalPages} 页，共 ${total} 条`;
      $('transfersPrevBtn').disabled = offset === 0;
      $('transfersPrevBtn').onclick = () => {
        if (offset >= limit) window.loadTransfersPage(offset - limit);
      };
      $('transfersNextBtn').disabled = offset + limit >= total;
      $('transfersNextBtn').onclick = () => {
        if (offset + limit < total) window.loadTransfersPage(offset + limit);
      };
    } else {
      pager.style.display = 'none';
    }
  } catch (err) { toast(`转存日志加载失败：${err.message}`, 'error'); }
}

// 供分页按钮调用
window.loadTransfersPage = loadTransfers;

/* ---------------- 日志 ---------------- */

async function loadLogs() {
  try {
    const res = await adminApi('/api/admin/logs?limit=50');
    const { parse, cards } = res.data;
    const list = $('logList');
    $('logEmpty').style.display = parse.length ? 'none' : '';
    list.innerHTML = parse.map((r) => `
      <div class="log-row">
        <span class="log-time">${escapeHtml(r.created_at)}</span>
        <span class="${r.ok ? 'log-ok' : 'log-fail'}">${r.ok ? 'OK ' : 'ERR'}</span>
        <span class="log-msg">${escapeHtml(r.message || '')}${r.errno != null ? ` <span class="muted">(errno=${r.errno})</span>` : ''}</span>
      </div>`).join('');
    $('cardLogList').innerHTML = (cards || []).map((r) => `
      <div class="log-row">
        <span class="log-time">${escapeHtml(r.created_at)}</span>
        <span class="log-msg"><b>${escapeHtml(r.action)}</b> · ${escapeHtml(r.message || '')}</span>
      </div>`).join('') || '<div style="padding:16px;text-align:center;color:var(--text-tertiary)">暂无卡密操作</div>';
  } catch (err) { toast(`日志加载失败：${err.message}`, 'error'); }
}

/* ---------------- 网站设置 ---------------- */

async function loadSettings() {
  try {
    const res = await adminApi('/api/admin/settings');
    const s = res.data;
    $('setSiteName').value = s.site_name || '';
    $('setSiteDesc').value = s.site_desc || '';
    $('setAnnouncement').value = s.announcement || '';
    $('setFooter').value = s.footer_text || '';
    $('setCardRequired').checked = ['1', 'true', 'yes', 'on'].includes(String(s.card_required).toLowerCase());
    // 节流设置
    $('setThrottleMs').value = s.throttle_ms ?? '5000';
    // 代理设置
    $('setProxyUrl').value = s.proxy_url || '';
    $('setProxyEnabled').checked = s.proxy_enabled === '1';
    $('proxyTestResult').style.display = 'none';
  } catch (err) { toast(`设置加载失败：${err.message}`, 'error'); }
}

async function saveSettings() {
  const body = {
    site_name: $('setSiteName').value.trim(),
    site_desc: $('setSiteDesc').value.trim(),
    announcement: $('setAnnouncement').value.trim(),
    footer_text: $('setFooter').value.trim(),
    card_required: $('setCardRequired').checked ? '1' : '0',
    throttle_ms: $('setThrottleMs').value.trim(),
    // 代理设置
    proxy_url: $('setProxyUrl').value.trim(),
    proxy_enabled: $('setProxyEnabled').checked ? '1' : '0',
  };
  const btn = $('saveSettingsBtn');
  setBtnLoading(btn, true, '保存中');
  try {
    await adminApi('/api/admin/settings', { method: 'PUT', body });
    toast('设置已保存，用户端刷新后生效', 'success');
    await loadSettings();
  } catch (err) { toast(err.message, 'error'); }
  finally { setBtnLoading(btn, false); }
}

/** 保存代理设置（调用 /settings 接口） */
async function saveThrottleSettings() {
  const val = Number($('setThrottleMs').value.trim());
  if (Number.isNaN(val) || val < 0) { toast('请输入 0 或正整数（毫秒）', 'error'); return; }
  const body = { throttle_ms: String(val) };
  const btn = $('saveThrottleBtn');
  setBtnLoading(btn, true, '保存中');
  try {
    await adminApi('/api/admin/settings', { method: 'PUT', body });
    toast(`节流间隔已更新为 ${val}ms，对后续解析请求立即生效`, 'success');
    await loadSettings();
  } catch (err) { toast(err.message, 'error'); }
  finally { setBtnLoading(btn, false); }
}

async function saveProxySettings() {
  const body = {
    proxy_url: $('setProxyUrl').value.trim(),
    proxy_enabled: $('setProxyEnabled').checked ? '1' : '0',
  };
  const btn = $('saveProxyBtn');
  setBtnLoading(btn, true, '保存中');
  try {
    await adminApi('/api/admin/settings', { method: 'PUT', body });
    toast('代理设置已保存（对后续解析立即生效）', 'success');
    await loadSettings();
  } catch (err) { toast(err.message, 'error'); }
  finally { setBtnLoading(btn, false); }
}

/* ---------------- 修改密码 ---------------- */

async function changePassword() {
  const oldPassword = $('oldPass').value;
  const newPassword = $('newPass').value;
  const confirm = $('newPass2').value;
  if (!oldPassword || !newPassword) return toast('请填写完整', 'error');
  if (newPassword.length < 8) return toast('新密码至少 8 位', 'error');
  if (newPassword !== confirm) return toast('两次输入的新密码不一致', 'error');

  const btn = $('changePassBtn');
  setBtnLoading(btn, true, '提交中');
  try {
    const res = await adminApi('/api/admin/password', { method: 'POST', body: { old_password: oldPassword, new_password: newPassword } });
    $('oldPass').value = $('newPass').value = $('newPass2').value = '';
    toast(res.message, 'success');
    setTimeout(() => showLogin(), 800);
  } catch (err) { toast(err.message, 'error'); }
  finally { setBtnLoading(btn, false); }
}

/* ---------------- 事件绑定 ---------------- */

function bindEvents() {
  $('loginBtn').addEventListener('click', submitLogin);
  $('loginPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitLogin(); });
  $('logoutBtn').addEventListener('click', doLogout);

  $$('.nav-item').forEach((n) => n.addEventListener('click', () => switchView(n.dataset.view)));
  $$('.mobile-tab[data-view]').forEach((n) => n.addEventListener('click', () => switchView(n.dataset.view)));
  $('mobileMoreBtn')?.addEventListener('click', () => toggleMobileMoreMenu());
  $('mobileMoreBackdrop')?.addEventListener('click', closeMobileMoreMenu);
  $$('.mobile-more-item[data-view]').forEach((n) => n.addEventListener('click', () => switchView(n.dataset.view)));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMobileMoreMenu(); });

  $('refreshBtn').addEventListener('click', () => { switchView(state.currentView); toast('已刷新'); });

  $('addAccountBtn').addEventListener('click', openAccountModal);
  $('checkAllBtn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (!state.accounts.length) return toast('还没有账号可检测', 'error');
    setBtnLoading(btn, true, '检测中…');
    try {
      const res = await adminApi('/api/admin/accounts/check-all', { method: 'POST' });
      for (const result of res.data?.results || []) {
        const account = state.accounts.find((a) => a.id === result.id);
        if (!account) continue;
        account.status = result.ok ? 'ok' : 'error';
        account.statusMsg = result.message;
      }
      await loadAccounts();
    } catch (err) { toast(err.message, 'error'); }
    finally { setBtnLoading(btn, false); }
  });
  $('enableAllBtn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    setBtnLoading(btn, true, '处理中…');
    try {
      const res = await adminApi('/api/admin/accounts/enable-all', { method: 'POST' });
      toast(res.message, 'success');
      await loadAccounts();
    } catch (err) { toast(err.message, 'error'); }
    finally { setBtnLoading(btn, false); }
  });
  // Cookie 变动后清空用户名输入
  $('checkRelease').addEventListener('click',()=>showAbout(true));
  $('accCookie').addEventListener('paste', e => {
    const input=e.currentTarget;
    setTimeout(()=>{const next=minimalCookie(input.value); if(next && /(?:^|; )BDUSS=/.test(next)) input.value=next;},0);
  });
  $('accCookie').addEventListener('input', () => {
    $('accUsername').value = '';
  });
  $('accCancel').addEventListener('click', closeAccountModal);
  $('accSave').addEventListener('click', saveAccount);
  $('accountModal').addEventListener('click', (e) => { if (e.target === $('accountModal')) closeAccountModal(); });



  $('genType').addEventListener('change', () => {
    const t = $('genType').value;
    $('wrapDays').style.display = t === 'time' ? '' : 'none';
    $('wrapUses').style.display = t === 'count' ? '' : 'none';
    $('wrapPoints').style.display = t === 'count' ? '' : 'none';
    $('wrapMaxPoints').style.display = t === 'count' ? '' : 'none';
  });
  $('genBtn').addEventListener('click', generateCards);
  $('refreshCardsBtn').addEventListener('click', loadCards);
  $('cardSelectAll').addEventListener('change', (e) => {
    if (e.target.checked) state.cards.forEach((c) => state.selectedCards.add(c.id));
    else state.selectedCards.clear();
    $$('.card-select').forEach((box) => { box.checked = e.target.checked; });
    updateCardSelection();
  });
  $('cardBulkCopy').addEventListener('click', bulkCardCopy);
  $('cardBulkEnable').addEventListener('click', () => bulkCardStatus('unused'));
  $('cardBulkDisable').addEventListener('click', () => bulkCardStatus('disabled'));
  $('cardBulkDelete').addEventListener('click', bulkCardDelete);
  $('closeGenBtn').addEventListener('click', () => { $('genResultCard').style.display = 'none'; });
  $('copyGenBtn').addEventListener('click', () => {
    const text = $('genResultBox').textContent.trim();
    if (!text) return toast('没有可复制的卡密', 'error');
    copyText(text, `已复制 ${text.split('\n').length} 张卡密`);
  });

  $('refreshRecordsBtn').addEventListener('click', loadRecords);
  $('recordRows').addEventListener('click', (e) => {
    const btn = e.target.closest('.record-expand');
    if (!btn) return;
    const detail = btn.closest('tr').nextElementSibling;
    const open = detail.style.display !== 'none';
    detail.style.display = open ? 'none' : '';
    btn.classList.toggle('open', !open);
  });
  $('recordPrevBtn').addEventListener('click', () => {
    if (state.recordPage > 0) { state.recordPage--; loadRecords(); }
  });
  $('recordNextBtn').addEventListener('click', () => {
    state.recordPage++;
    loadRecords();
  });
  $('refreshLogsBtn').addEventListener('click', loadLogs);
  $('refreshTransfersBtn').addEventListener('click', loadTransfers);
  $('saveSettingsBtn').addEventListener('click', saveSettings);
  $('saveThrottleBtn').addEventListener('click', saveThrottleSettings);
  $('saveProxyBtn').addEventListener('click', saveProxySettings);
  $('proxyTestBtn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const url = $('setProxyUrl').value.trim();
    const box = $('proxyTestResult');
    if (!url) { toast('请先填写代理地址', 'error'); return; }
    box.style.display = '';
    box.className = 'probe-result';
    box.textContent = '正在测试，请稍候…';
    setBtnLoading(btn, true, '测试中…');
    try {
      const res = await adminApi('/api/admin/proxy/test', { method: 'POST', body: { proxy_url: url } });
      const d = res.data || {};
      const isCn = d.is_cn;
      box.className = `probe-result ${isCn ? 'ok' : 'fail'}`;
      const parts = [];
      if (d.exit_ip) parts.push(`出口 IP：<b>${escapeHtml(d.exit_ip)}</b>`);
      parts.push(`归属地：${escapeHtml(d.country || '未知')}${d.region ? ' · ' + escapeHtml(d.region) : ''}${d.city ? ' · ' + escapeHtml(d.city) : ''}`);
      if (d.isp) parts.push(`运营商：${escapeHtml(d.isp)}`);
      parts.push(`延迟：${d.latency_ms} ms`);
      parts.push(isCn ? '<span style="color:var(--green)">✓ 国内 IP</span>' : '<span style="color:var(--red)">✗ 非国内 IP</span>');
      box.innerHTML = parts.join(' · ');
    } catch (err) {
      box.className = 'probe-result fail';
      box.textContent = `测试失败：${err.message}`;
    } finally {
      setBtnLoading(btn, false);
    }
  });
  $('changePassBtn').addEventListener('click', changePassword);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAccountModal();
  });
}

(async function init() {
  bindEvents();
  await restoreSession();
})();
