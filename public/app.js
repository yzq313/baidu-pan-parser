/* ==========================================================================
   用户端逻辑 — 仅：卡密解锁 + 链接解析
   账号管理 / 卡密管理 / 网站设置 全部在 /admin 管理后台
   ========================================================================== */
'use strict';

const state = {
  files: [],
  links: {}, // fsId -> dlink
  currentView: 'parser',
  card: {
    token: localStorage.getItem('bp_card_token') || '',
    info: null,
    valid: false,
  },
  site: null, // /api/site 返回的公开设置
  autoPwd: '', // 上次由链接自动填入的提取码，用于判断用户是否手动改过
  shareCtx: null, // 分享上下文 { shareid, uk, seckey }，用于进入子目录
  currentDir: '', // 当前浏览的分享内目录路径，'' 为根目录
};

/* ---------------- 工具函数（formatSize/formatDate/escapeHtml/toast/setBtnLoading/copyText 见 shared.js） ---------------- */

/** 从分享链接中自动识别 ?pwd= 提取码 */
function extractPwdFromUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  let pwd = '';
  try {
    const u = new URL(text.includes('://') ? text : `https://pan.baidu.com/${text.startsWith('/') ? '' : '/'}${text}`);
    pwd = u.searchParams.get('pwd') || '';
  } catch {
    const m = text.match(/[?&]pwd=([^&#\s]+)/i);
    if (m) pwd = m[1];
  }
  try { pwd = decodeURIComponent(pwd); } catch { /* 保留原始值 */ }
  return (String(pwd).match(/[A-Za-z0-9]{1,8}/) || [''])[0];
}

/** 链接变化时同步提取码；用户手动改过则不再覆盖 */
function syncPwdFromUrl() {
  const input = $('sharePwd');
  if (!input) return;
  const pwd = extractPwdFromUrl($('shareUrl')?.value || '');
  if (pwd) {
    if (!input.value || input.value === state.autoPwd) {
      input.value = pwd;
      state.autoPwd = pwd;
    }
  } else if (input.value === state.autoPwd) {
    input.value = '';
    state.autoPwd = '';
  }
}

/** 链接输入后自动清理：识别到 pwd 时仅保留到提取码为止，去掉 #hash 等尾部内容 */
function cleanShareUrlInput() {
  const input = $('shareUrl');
  if (!input) return;
  const raw = String(input.value || '');
  const m = raw.match(/[?&]pwd=([^&#\s]+)/i);
  if (!m) return;
  const cleaned = raw.slice(0, m.index + m[0].length);
  if (cleaned !== raw) input.value = cleaned;
}

/** VIP 链接变化时同步提取码；用户手动改过则不再覆盖 */
function syncVipPwdFromUrl() {
  const input = $('vipSharePwd');
  if (!input) return;
  const pwd = extractPwdFromUrl($('vipShareUrl')?.value || '');
  if (pwd) {
    if (!input.value || input.value === state.vipAutoPwd) {
      input.value = pwd;
      state.vipAutoPwd = pwd;
    }
  } else if (input.value === state.vipAutoPwd) {
    input.value = '';
    state.vipAutoPwd = '';
  }
}

/** VIP 链接输入后自动清理：识别到 pwd 时仅保留到提取码为止，去掉 #hash 等尾部内容 */
function cleanVipShareUrlInput() {
  const input = $('vipShareUrl');
  if (!input) return;
  const raw = String(input.value || '');
  const m = raw.match(/[?&]pwd=([^&#\s]+)/i);
  if (!m) return;
  const cleaned = raw.slice(0, m.index + m[0].length);
  if (cleaned !== raw) input.value = cleaned;
}

function fileKind(name, isDir) {
  if (isDir) return 'dir';
  const ext = (String(name).split('.').pop() || '').toLowerCase();
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2'].includes(ext)) return 'zip';
  if (['doc', 'docx', 'pdf', 'txt', 'md', 'xls', 'xlsx', 'ppt', 'pptx', 'csv'].includes(ext)) return 'doc';
  if (['mp4', 'mkv', 'avi', 'mov', 'flv', 'wmv', 'webm', 'm4v'].includes(ext)) return 'video';
  if (['mp3', 'flac', 'wav', 'aac', 'ogg', 'm4a'].includes(ext)) return 'audio';
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'heic'].includes(ext)) return 'image';
  return 'other';
}
const KIND_LABEL = { zip: 'ZIP', doc: 'DOC', video: 'VID', audio: 'AUD', image: 'IMG', dir: 'DIR', other: 'FILE' };

/**
 * 统一 API 请求：自动附加卡密 token；401 needCard 时清除状态并弹卡密框
 */
async function api(path, options = {}) {
  const opts = {
    headers: { 'Content-Type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  };
  if (state.card.token) opts.headers = { ...opts.headers, 'X-Card-Token': state.card.token };

  const res = await fetch(path, opts);
  let data;
  try { data = await res.json(); }
  catch { throw new Error(`服务端返回异常（HTTP ${res.status}）`); }

  if (res.status === 401 && data?.needCard) {
    handleCardInvalid(data.message || '卡密无效，请重新输入');
    throw new Error(data.message || '卡密验证失败');
  }
  if (!res.ok || data.ok === false) {
    throw new Error(data.message || `请求失败（HTTP ${res.status}）`);
  }
  return data;
}

function handleCardInvalid(message) {
  state.card.token = '';
  state.card.info = null;
  state.card.valid = false;
  localStorage.removeItem('bp_card_token');
  renderGate();
  openCardModal(message);
}

/* ---------------- 站点设置 ---------------- */

async function loadSite() {
  try {
    const res = await api('/api/site');
    state.site = res.data;
    const name = res.data.site_name || '网盘解析站';
    document.title = `${name} · 链接解析`;
    $('siteNameSide').textContent = name;
    $('siteTitleMain').textContent = name;
    $('siteDescMain').textContent = res.data.site_desc || '';

    const ann = $('announcement');
    if (res.data.announcement && res.data.announcement.trim()) {
      $('announcementText').textContent = res.data.announcement;
      ann.style.display = '';
    } else {
      ann.style.display = 'none';
    }
    $('siteFooter').textContent = res.data.footer_text || '';

    // 后台关闭了卡密要求时，隐藏卡密横幅并把状态标记为免卡密
    if (res.data.card_required === '0' || res.data.card_required === false) {
      $('gateCard').style.display = 'none';
      state.card.valid = true;
      $('cardDot').className = 'status-dot ok';
      $('cardStatus').textContent = '免卡密模式';
    } else {
      $('gateCard').style.display = '';
    }
  } catch { /* 站点信息加载失败不影响主流程 */ }
}

/* ---------------- 卡密解锁 ---------------- */

function renderGate() {
  if (state.site && (state.site.card_required === '0' || state.site.card_required === false)) return;
  const card = $('gateCard');
  const info = state.card.info;
  const valid = state.card.valid;

  card.classList.toggle('valid', valid);
  card.classList.toggle('invalid', !valid && state.card.token === '' && info === null);

  if (valid && info) {
    const typeLabel = { time: '时长卡', count: '次数卡', permanent: '永久卡' }[info.type] || '卡密';
    $('gateTitle').textContent = `卡密已验证 · ${typeLabel} ${info.cardMask}`;
    $('gateDesc').textContent = info.maxFileSize > 0
      ? `解析已解锁，单文件上限 ${formatSize(info.maxFileSize)}，每次生成直链扣减一次额度。`
      : '解析功能已解锁，每次生成直链会扣减一次额度。';
    const parts = [];
    if (info.type === 'time' && info.expiresAt) {
      parts.push(`剩余 <b>${escapeHtml(info.remainingText || formatDate(info.expiresAt))}</b>`);
      parts.push(`到期 ${formatDate(info.expiresAt)}`);
    } else if (info.type === 'count') {
      parts.push(`剩余 <b>${Math.max(0, (info.totalUses || 0) - (info.usedCount || 0))}</b> / ${info.totalUses} 次`);
    } else {
      parts.push('<b>永久有效</b>');
    }
    if (info.maxPoints > 0) parts.push(`点数 <b>${info.usedPoints || 0}</b> / ${info.maxPoints}`);
    if (info.maxFileSize > 0) parts.push(`单文件 ≤ <b>${formatSize(info.maxFileSize)}</b>`);
    $('gateMeta').innerHTML = parts.join('<br>');
    $('gateBtn').textContent = '更换卡密';
  } else if (info) {
    $('gateTitle').textContent = '卡密不可用';
    $('gateDesc').textContent = '当前卡密已失效，请重新输入。';
    $('gateMeta').innerHTML = '';
    $('gateBtn').textContent = '重新输入';
  } else {
    $('gateTitle').textContent = '尚未验证卡密';
    $('gateDesc').textContent = '解析功能需要有效的卡密，请先输入卡密完成验证。';
    $('gateMeta').innerHTML = '';
    $('gateBtn').textContent = '输入卡密';
  }

  const dot = $('cardDot');
  const label = $('cardStatus');
  if (valid) { dot.className = 'status-dot ok'; label.textContent = `卡密有效 · ${info.cardMask}`; }
  else if (info) { dot.className = 'status-dot err'; label.textContent = '卡密已失效'; }
  else { dot.className = 'status-dot idle'; label.textContent = '未验证卡密'; }
}

function openCardModal(tipMessage) {
  $('cardInput').value = '';
  const tip = $('cardModalTip');
  if (tipMessage) {
    tip.className = 'alert alert-error';
    tip.querySelector('span').textContent = tipMessage;
  } else {
    tip.className = 'alert alert-info';
    tip.querySelector('span').textContent = '不区分大小写，可直接粘贴带连字符的完整卡密。';
  }
  $('cardModal').classList.add('show');
  setTimeout(() => $('cardInput').focus(), 80);
}
function closeCardModal() { $('cardModal').classList.remove('show'); }

async function submitCard() {
  const raw = $('cardInput').value.trim();
  if (!raw) return toast('请输入卡密', 'error');
  const btn = $('cardSubmit');
  setBtnLoading(btn, true, '验证中');
  try {
    const res = await api('/api/card/activate', { method: 'POST', body: { card: raw } });
    state.card.token = res.data.token;
    state.card.info = res.data.card;
    state.card.valid = true;
    localStorage.setItem('bp_card_token', res.data.token);
    closeCardModal();
    renderGate();
    toast('卡密验证成功，功能已解锁', 'success');
  } catch (err) { toast(err.message, 'error'); }
  finally { setBtnLoading(btn, false); }
}

async function restoreCardSession() {
  if (!state.card.token) { renderGate(); return; }
  try {
    const res = await api('/api/card/check', { method: 'POST', body: {} });
    state.card.info = res.data.card;
    state.card.valid = true;
  } catch {
    state.card.token = '';
    state.card.info = null;
    state.card.valid = false;
    localStorage.removeItem('bp_card_token');
  }
  renderGate();
}

function cardReady() {
  if (state.site && (state.site.card_required === '0' || state.site.card_required === false)) return true;
  if (!state.card.valid) {
    toast('请先输入卡密并完成验证', 'error');
    openCardModal();
    return false;
  }
  return true;
}

/* ---------------- 视图切换 ---------------- */

const VIEW_TITLES = { parser: '链接解析', guide: '使用指南' };
function switchView(view) {
  state.currentView = view;
  $$('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.view === view));
  $$('.mobile-tab').forEach((n) => n.classList.toggle('active', n.dataset.view === view));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
  const t = $('toolbarTitle');
  if (t) t.textContent = VIEW_TITLES[view] || '';
}

/* ---------------- 解析 ---------------- */

/**
 * 解析分享。opts.dir 为空时解析根目录并重置浏览状态；
 * 传入 dir 时进入子目录，自动附带首次根目录解析得到的 shareid/uk/seckey。
 */
async function doParse(opts = {}) {
  const dir = opts.dir || '';
  const url = $('shareUrl').value.trim();
  const password = $('sharePwd').value.trim();
  if (!url) return toast('请输入分享链接', 'error');
  if (!cardReady()) return;

  // 重新点「开始解析」视为回到根目录
  if (!dir) { state.shareCtx = null; state.currentDir = ''; }

  const body = { url, password, ...(dir ? { dir, ...(state.shareCtx || {}) } : {}) };
  const btn = $('parseBtn');
  setBtnLoading(btn, true, dir ? '加载中…' : '解析中…');
  if (!dir) setStep(1);
  try {
    const res = await api('/api/parse/list', { method: 'POST', body });
    state.files = res.data.files || [];
    state.links = {};
    if (res.data.shareid && !state.shareCtx) {
      state.shareCtx = { shareid: res.data.shareid, uk: res.data.uk, seckey: res.data.seckey || '' };
    }
    state.currentDir = dir;
    renderFiles(res.data);
    setStep(2);
    if (!dir) {
      if (state.files.length) {
        toast(`解析成功，共 ${state.files.length} 个文件`, 'success');
      } else {
        toast('分享中没有可解析的文件，请检查链接与提取码', 'error');
      }
    }
  } catch (err) {
    toast(err.message, 'error');
    if (!dir) setStep(1);
  } finally { setBtnLoading(btn, false); }
}

/**
 * VIP 解析：转存分享 + 不限速直链
 * 保持与普通解析相同的链接/提取码识别逻辑
 */
async function doVipParse() {
  const url = $('vipShareUrl').value.trim();
  const password = $('vipSharePwd').value.trim();
  if (!url) return toast('请输入分享链接', 'error');
  if (!cardReady()) return;

  const btn = $('vipParseBtn');
  setBtnLoading(btn, true, 'VIP 解析中…');
  setStep(1);
  
  try {
    const res = await api('/api/parse/vip', { method: 'POST', body: { url, password } });
    
    if (res.data && res.data.length) {
      // 显示文件列表（与普通解析保持一致）
      state.files = res.data.map((f) => ({ 
        fs_id: f.fsId, 
        server_filename: f.name, 
        size: f.size 
      }));
      state.links = {};
      state.vipMode = true;  // 标记当前是 VIP 模式
      
      // 存储所有已生成的直链
      res.data.forEach(f => { 
        if (f.dlink) state.links[f.fsId] = f.dlink; 
      });
      
      renderFiles({ files: state.files, vip: true });
      setStep(2);
      
      const successCount = res.data.filter(f => f.ok).length;
      toast(`VIP 解析成功，${successCount} 个不限速直链已生成`, 'success');
    } else {
      toast('VIP 解析成功，但未返回有效直链', 'warning');
      setStep(1);
    }
  } catch (err) {
    toast(err.message, 'error');
    setStep(1);
  } finally { setBtnLoading(btn, false); }
}

function setStep(n) {
  [1, 2, 3].forEach((i) => {
    const el = $(`step${i}`);
    el.classList.toggle('current', i === n);
    el.classList.toggle('done', i < n);
  });
}

/** 渲染目录面包屑：根目录 / 一级 / 二级 …，点击任意层级跳转 */
function renderBreadcrumb() {
  const box = $('dirBreadcrumb');
  const dir = state.currentDir;
  if (!dir) { box.style.display = 'none'; box.innerHTML = ''; return; }
  const parts = String(dir).split('/').filter(Boolean);
  const crumbs = ['<span class="crumb" data-crumb="">根目录</span>'];
  let acc = '';
  parts.forEach((p, i) => {
    acc += '/' + p;
    if (i === parts.length - 1) {
      crumbs.push(`<span class="crumb-sep">/</span><span class="crumb current">${escapeHtml(p)}</span>`);
    } else {
      crumbs.push(`<span class="crumb-sep">/</span><span class="crumb" data-crumb="${escapeHtml(acc)}">${escapeHtml(p)}</span>`);
    }
  });
  box.innerHTML = crumbs.join('');
  box.style.display = '';
  box.querySelectorAll('[data-crumb]').forEach((el) => {
    el.addEventListener('click', () => doParse({ dir: el.dataset.crumb }));
  });
}

function renderFiles(data) {
  const card = $('fileCard');
  const list = $('fileList');
  $('fileCount').textContent = state.files.length;
  renderBreadcrumb();
  if (!state.files.length) {
    list.innerHTML = '<div style="padding:28px;text-align:center;color:var(--text-tertiary);font-size:12.5px;line-height:1.7">该目录为空<br><span style="font-size:11.5px">可返回上一级查看其他文件，或确认链接有效、提取码正确</span></div>';
    card.style.display = '';
    return;
  }
  list.innerHTML = state.files.map((f) => {
    const kind = fileKind(f.name, f.isDir);
    return `
    <div class="file-item${f.isDir ? ' is-dir' : ''}"${f.isDir ? ` data-dir="${escapeHtml(f.path || '')}" title="点击打开文件夹"` : ''}>
      <div class="file-icon ${kind}">${KIND_LABEL[kind]}</div>
      <div class="file-main">
        <div class="file-name" title="${escapeHtml(f.path || f.name)}">${escapeHtml(f.name)}</div>
        <div class="file-meta">${f.isDir ? '文件夹' : formatSize(f.size)} · fs_id ${escapeHtml(f.fsId)}</div>
      </div>
      <div class="file-actions">
        ${f.isDir ? '<span class="dir-open">打开 ›</span>' : `<button class="btn btn-sm btn-primary" data-fsid="${escapeHtml(f.fsId)}">生成直链</button>`}
      </div>
    </div>`;
  }).join('');
  card.style.display = '';
  list.querySelectorAll('.file-item.is-dir').forEach((row) => {
    row.addEventListener('click', () => {
      if (row.dataset.dir) doParse({ dir: row.dataset.dir });
    });
  });
  list.querySelectorAll('[data-fsid]').forEach((btn) => {
    btn.addEventListener('click', () => createLink(btn.dataset.fsid, btn));
  });
}

async function createLink(fsId, btn) {
  // VIP 模式下使用 VIP 输入框的链接和提取码
  const isVip = state.vipMode === true;
  const url = isVip ? $('vipShareUrl').value.trim() : $('shareUrl').value.trim();
  const password = isVip ? $('vipSharePwd').value.trim() : $('sharePwd').value.trim();
  if (!cardReady()) return;

  // VIP 解析已经生成了直链，直接返回
  if (isVip && state.links[fsId]) {
    const file = state.files.find(f => f.fs_id === fsId);
    if (file) {
      showLink(file.server_filename, state.links[fsId], file.size);
      toast('不限速直链已生成（VIP）', 'success');
    }
    return;
  }

  setBtnLoading(btn, true, '生成中');
  setStep(3);
  try {
    const body = { url, password, fs_id: fsId, ...(state.currentDir ? { dir: state.currentDir, ...(state.shareCtx || {}) } : {}) };
    const res = await api('/api/parse/link', { method: 'POST', body });
    const { dlink, file } = res.data;
    state.links[fsId] = dlink;
    showLink(file.name, dlink, res.data.size);
    if (res.data.usage) updateGateUsage(res.data.usage);
    toast('直链生成成功', 'success');
  } catch (err) { toast(err.message, 'error'); setStep(2); }
  finally { setBtnLoading(btn, false); }
}

function updateGateUsage(usage) {
  if (!usage || !state.card?.info) return;
  state.card.info.usedCount = usage.usedCount;
  state.card.info.usedPoints = usage.usedPoints;
  state.card.info.totalUses = usage.totalUses;
  state.card.info.maxPoints = usage.maxPoints;
  if (usage.remainingMs !== undefined) {
    state.card.info.remainingMs = usage.remainingMs;
    state.card.info.remainingText = usage.remainingText || '';
  }
  renderGate();
}

function showLink(name, dlink, size) {
  $('linkCard').style.display = '';
  $('linkName').value = name || 'baidu-file';
  $('linkUrl').value = dlink;
  $('cmdBox').innerHTML = [
    '# 直接下载（服务器代理，自动补 Referer）',
    `curl -L -o "${name || 'file'}" "${window.location.origin}/api/download?dlink=${encodeURIComponent(dlink)}&filename=${encodeURIComponent(name || 'file')}"`,
    '',
    '# aria2c 多线程',
    `aria2c -x 16 -s 16 -c -o "${name || 'file'}" "${dlink}"`,
    '',
    '# wget',
    `wget --referer="https://pan.baidu.com/" -O "${name || 'file'}" "${dlink}"`,
  ].join('\n');
  $('linkCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function batchCreateLinks() {
  const url = $('shareUrl').value.trim();
  const password = $('sharePwd').value.trim();
  const targets = state.files.filter((f) => !f.isDir);
  if (!targets.length) return toast('没有可生成直链的文件', 'error');
  if (!cardReady()) return;

  const btn = $('batchBtn');
  setBtnLoading(btn, true, `0/${targets.length}`);
  try {
    const body = {
      url,
      password,
      fs_ids: targets.map((f) => f.fsId),
      ...(state.currentDir ? { dir: state.currentDir, ...(state.shareCtx || {}) } : {}),
    };
    const res = await api('/api/parse/batch', { method: 'POST', body });
    const results = res.data || [];
    let ok = 0, firstShown = false;
    for (const r of results) {
      if (r.ok) {
        state.links[r.fsId] = r.dlink;
        ok++;
        if (!firstShown) { showLink(r.name, r.dlink, r.size); firstShown = true; }
      } else {
        toast(`${r.name || `fs_id=${r.fsId}`}: ${r.message}`, 'error');
      }
    }
    toast(`批量完成，成功 ${ok}/${results.length}`, ok ? 'success' : 'error');
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    setBtnLoading(btn, false);
    $('batchBtn').disabled = !state.files.some((f) => !f.isDir);
  }
}

/* ---------------- 健康检查 ---------------- */

async function checkHealth() {
  try {
    const res = await api('/api/health');
    $('serverDot').className = 'status-dot ok';
    $('serverStatus').textContent = `服务运行中 · ${res.accounts} 个账号`;
  } catch {
    $('serverDot').className = 'status-dot err';
    $('serverStatus').textContent = '服务连接失败';
  }
}

/* ---------------- 事件绑定 ---------------- */

function bindEvents() {
  $$('.nav-item').forEach((n) => n.addEventListener('click', () => switchView(n.dataset.view)));
  $$('.mobile-tab').forEach((n) => n.addEventListener('click', () => switchView(n.dataset.view)));
  $('parseBtn').addEventListener('click', doParse);
  $('vipParseBtn').addEventListener('click', doVipParse);
  $('batchBtn').addEventListener('click', batchCreateLinks);
  $('shareUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') doParse(); });
  $('shareUrl').addEventListener('input', () => {
    syncPwdFromUrl();
    cleanShareUrlInput();
  });
  $('sharePwd').addEventListener('input', () => { state.autoPwd = ''; });

  // VIP 输入框监听
  $('vipShareUrl').addEventListener('input', () => {
    syncVipPwdFromUrl();
    cleanVipShareUrlInput();
  });
  $('vipSharePwd').addEventListener('input', () => { state.vipAutoPwd = ''; });
  $('copyLinkBtn').addEventListener('click', () => copyText($('linkUrl').value));
  $('downloadBtn').addEventListener('click', () => {
    const dlink = $('linkUrl').value;
    if (!dlink) return toast('请先生成直链', 'error');
    const name = $('linkName').value || 'file';
    window.open(`/api/download?dlink=${encodeURIComponent(dlink)}&filename=${encodeURIComponent(name)}`, '_blank');
  });
  $('copyAllBtn').addEventListener('click', () => {
    const links = Object.values(state.links);
    if (!links.length) return toast('还没有生成任何直链', 'error');
    copyText(links.join('\n'), `已复制 ${links.length} 条直链`);
  });

  $('gateBtn').addEventListener('click', () => openCardModal());
  $('cardSubmit').addEventListener('click', submitCard);
  $('cardCancel').addEventListener('click', closeCardModal);
  $('cardModal').addEventListener('click', (e) => { if (e.target === $('cardModal')) closeCardModal(); });
  $('cardInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitCard(); });
  $('cardStatusBox').addEventListener('click', () => {
    if (state.site && (state.site.card_required === '0' || state.site.card_required === false)) return toast('当前为免卡密模式');
    openCardModal();
  });

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCardModal(); });
  $('refreshBtn').addEventListener('click', () => {
    checkHealth();
    loadSite();
    restoreCardSession();
    toast('已刷新');
  });
}

/* ---------------- 初始化 ---------------- */

(async function init() {
  bindEvents();
  syncPwdFromUrl();
  syncVipPwdFromUrl();
  await loadSite();
  renderGate();
  await checkHealth();
  await restoreCardSession();
  setStep(1);

  const cardFree = state.site && (state.site.card_required === '0' || state.site.card_required === false);
  if (!cardFree && !state.card.valid) setTimeout(() => openCardModal(), 400);
})();
