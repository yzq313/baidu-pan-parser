/**
 * 账号管理路由
 */
import express from 'express';
import {
  accountParseVolume,
  addLog,
  createAccount,
  deleteAccount,
  getAccount,
  getAccountCookie,
  listAccounts,
  publicAccount,
  recentLogs,
  setAccountEnabled,
  setAccountRole,
  setAccountStatus,
  setDefaultAccount,
  updateAccount,
} from '../db.js';
import { checkAccount } from '../baidu/account.js';

const router = express.Router();

function loginPatch(current, check) {
  const login = check.ok ? '登录检测通过' : '登录检测未通过';
  if (current?.status === 'verify_required') {
    const reason = (current.statusMsg || '下载待验证').split(' | 登录检测')[0];
    return { status: 'verify_required', status_msg: reason + ' | ' + login };
  }
  return { status: check.ok ? 'ok' : 'error', status_msg: login + '：' + check.message + '（未测试下载）' };
}
function normalizeCookie(raw) {
  raw = minimalCookie(raw);
  if (/[\x00-\x1f\x7f]/.test(raw) || !/(?:^|;)\s*BDUSS=[^;\s]+(?:\s*;|\s*$)/.test(raw)) return '';
  return String(raw || '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
    .join('; ');
}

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
function compareVersion(a,b) {
  const parse = v => { if (!/^v?\d+\.\d+\.\d+$/i.test(v)) throw Error('version'); return v.replace(/^v/i,'').split('.').map(Number); };
  const x=parse(a), y=parse(b);
  return x[0]-y[0] || x[1]-y[1] || x[2]-y[2];
}
async function aboutInfo(req,res) {
  const data={ current: baseVersion };
  if (req.query.check === '1') {
    try {
      const r=await fetch(releaseEndpoint,{signal:AbortSignal.timeout(8000),redirect:'error'});
      if(!r.ok) throw Error('release');
      const tag=(await r.json()).tag_name;
      data.order=Math.sign(compareVersion(tag,baseVersion));
      data.latest=tag;
    } catch { data.failed=true; }
  }
  res.set('Cache-Control','no-store').json({ok:true,data});
}
import { readFileSync as readManifest } from 'node:fs';
const baseVersion=JSON.parse(readManifest(new URL('../../package.json',import.meta.url),'utf8')).version;
const releaseEndpoint='https://api.github.com/repos/yzq313/baidu-pan-parser/releases/latest';
router.get('/about', aboutInfo);
/** GET /api/admin/accounts */
router.get('/', (req, res) => {
  const volume = accountParseVolume();
  const data = listAccounts().map((a) => ({
    ...a,
    parseTotalBytes: volume.get(a.id)?.totalBytes || 0,
    parseTodayBytes: volume.get(a.id)?.todayBytes || 0,
  }));
  res.json({ ok: true, data });
});

/** POST /api/admin/accounts/check-all  批量检测全部账号（串行，避免并发触发百度风控） */
router.post('/check-all', async (req, res) => {
  try {
    const accounts = listAccounts();
    const results = [];
    for (const acc of accounts) {
      if (acc.status === 'verify_required') continue; // 仅允许管理员验证后单独检测。
      const cookie = getAccountCookie(acc.id);
      const check = cookie ? await checkAccount(cookie) : { ok: false, message: 'Cookie 无法解密，请重新添加', data: null };
      const result = loginPatch(getAccount(acc.id), check);
      setAccountStatus(acc.id, result.status, result.status_msg);
      if (check.data) {
        updateAccount(acc.id, {
          username: check.data.username || acc.username || '',
          bdstoken: check.data.bdstoken || acc.bdstoken,
          uid: check.data.uid || acc.uid,
          avatar: check.data.avatar || acc.avatar,
          quota_total: check.data.quotaTotal || acc.quotaTotal || 0,
          quota_used: check.data.quotaUsed || acc.quotaUsed || 0,
          vip_type: check.data.vipType ?? -1,
        });
      }
      results.push({ id: acc.id, name: acc.username || acc.name, ok: check.ok, message: check.message });
    }
    const okCount = results.filter((r) => r.ok).length;
    res.json({
      ok: true,
      message: `批量检测完成：${okCount} 个有效，${results.length - okCount} 个异常`,
      data: { total: results.length, valid: okCount, results },
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: err.message });
  }
});

/** POST /api/admin/accounts/enable-all  全部启用 */
router.post('/enable-all', (req, res) => {
  try {
    const accounts = listAccounts();
    let changed = 0;
    for (const acc of accounts) {
      if (!acc.enabled && acc.status !== 'verify_required') {
        setAccountEnabled(acc.id, true);
        changed++;
      }
    }
    res.json({
      ok: true,
      message: changed ? `已启用 ${changed} 个账号` : '没有可批量启用的账号；待验证账号请先在百度官方页面处理',
      data: { total: accounts.length, changed },
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: err.message });
  }
});

/** POST /api/admin/accounts/:id/enabled  启用 / 停用单个账号 */
router.post('/:id/enabled', (req, res) => {
  const id = Number(req.params.id);
  if (!getAccount(id)) return res.status(404).json({ ok: false, message: '账号不存在' });
  const enabled = !!req.body?.enabled;
  const account = setAccountEnabled(id, enabled);
  res.json({ ok: true, message: enabled ? '账号已启用' : '账号已停用', data: account });
});

/** POST /api/admin/accounts/:id/role  设置账号角色：all 通用 / browse 仅浏览 / download 仅下载 */
router.post('/:id/role', (req, res) => {
  const id = Number(req.params.id);
  if (!getAccount(id)) return res.status(404).json({ ok: false, message: '账号不存在' });
  const role = String(req.body?.role || '');
  const account = setAccountRole(id, role);
  if (!account) return res.status(400).json({ ok: false, message: '无效的角色，可选：all / browse / download' });
  const labels = { all: '通用（浏览+下载）', browse: '仅浏览', download: '仅下载' };
  res.json({ ok: true, message: `角色已设为：${labels[role]}`, data: account });
});

/** POST /api/admin/accounts/preview  识别 Cookie 对应的百度账号（不落库） */
router.post('/preview', async (req, res) => {
  try {
    const normalized = normalizeCookie(req.body?.cookie);
    if (!normalized) {
      return res.status(400).json({ ok: false, message: 'Cookie 格式错误，请输入包含非空 BDUSS 的单行内容' });
    }
    if (!/BDUSS=/.test(normalized)) {
      return res.status(400).json({ ok: false, message: 'Cookie 中未找到 BDUSS 字段，请确认复制了完整 Cookie' });
    }

    const check = await checkAccount(normalized);
    const info = check.data || {};
    // 校验失败也返回识别结果，方便前端提示用户重新复制 Cookie
    res.json({
      ok: true,
      data: {
        username: info.username || '',
        uid: info.uid || '',
        avatar: info.avatar || '',
        vipType: info.vipType || 0,
        quotaTotal: info.quotaTotal || 0,
        quotaUsed: info.quotaUsed || 0,
        valid: !!check.ok,
        message: check.message || '',
      },
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: err.message });
  }
});

/** POST /api/admin/accounts  添加账号 */
router.post('/', async (req, res) => {
  try {
    const { name, cookie, username, is_default, ua_type } = req.body || {};
    const normalized = normalizeCookie(cookie);
    if (!normalized) {
      return res.status(400).json({ ok: false, message: 'Cookie 格式错误，请输入包含非空 BDUSS 的单行内容' });
    }
    if (!/BDUSS=/.test(normalized)) {
      return res.status(400).json({ ok: false, message: 'Cookie 中未找到 BDUSS 字段，请确认复制了完整 Cookie' });
    }

    // 校验有效性并通过百度接口自动获取用户名
    const check = await checkAccount(normalized);
    const info = check.data || {};
    const autoUsername = String(username || '').trim() || info.username || '';
    const finalName = String(name || '').trim() || autoUsername || info.uid || '百度账号';
    const account = createAccount({
      name: finalName,
      cookie: normalized,
      username: autoUsername,
      bdstoken: info.bdstoken || '',
      uid: info.uid || '',
      avatar: info.avatar || '',
      quota_total: info.quotaTotal || 0,
      quota_used: info.quotaUsed || 0,
      ...loginPatch(null, check),
      is_default: is_default ? 1 : 0,
      ua_type: ua_type || 'browser',
      vip_type: check.ok ? (info.vipType ?? -1) : -1,
    });

    if (!check.ok) {
      return res.status(400).json({
        ok: false,
        message: `账号已保存，但 Cookie 校验未通过：${check.message}`,
        data: account,
      });
    }
    res.json({ ok: true, message: `账号添加成功（${check.message}）`, data: account });
  } catch (err) {
    res.status(500).json({ ok: false, message: err.message });
  }
});

/** PUT /api/admin/accounts/:id */
router.put('/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = getAccount(id);
    if (!existing) return res.status(404).json({ ok: false, message: '账号不存在' });

    const patch = {};
    if (req.body?.svip_expires_on !== undefined) {
      const date = req.body.svip_expires_on;
      if (typeof date !== 'string' || (date !== '' && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date || date < '1900-01-01'))) {
        return res.status(400).json({ ok: false, message: '请输入有效的会员到期日期，或清空日期' });
      }
      patch.svip_expires_on = date;
    }
    if (req.body?.name !== undefined && String(req.body.name).trim()) patch.name = String(req.body.name).trim();
    if (req.body?.username !== undefined && String(req.body.username).trim()) patch.username = String(req.body.username).trim();
    if (req.body?.ua_type !== undefined && String(req.body.ua_type).trim()) {
      const uaType = String(req.body.ua_type).trim();
      if (['browser', 'android', 'ios'].includes(uaType)) {
        patch.ua_type = uaType;
      }
    }
    if (req.body?.cookie !== undefined && String(req.body.cookie).trim()) {
      const normalized = normalizeCookie(req.body.cookie);
      if (!normalized) return res.status(400).json({ ok: false, message: 'Cookie 格式错误，请输入包含非空 BDUSS 的单行内容' });
      const check = await checkAccount(normalized);
      patch.cookie = normalized;
      const renewed = check.ok && normalized !== normalizeCookie(getAccountCookie(id));
      Object.assign(patch, loginPatch(renewed ? null : getAccount(id), check));
      if (check.data) {
        patch.username = check.data.username || patch.username || existing.username || '';
        patch.bdstoken = check.data.bdstoken || existing.bdstoken;
        patch.uid = check.data.uid || existing.uid;
        patch.avatar = check.data.avatar || existing.avatar;
        patch.quota_total = check.data.quotaTotal || existing.quota_total;
        patch.quota_used = check.data.quotaUsed || existing.quota_used;
        patch.vip_type = check.data.vipType ?? -1;
      }
    }
    let account = updateAccount(id, patch);
    if (req.body?.is_default) {
      account = setDefaultAccount(id);
    }
    res.json({ ok: true, message: '账号已更新', data: account });
  } catch (err) {
    res.status(500).json({ ok: false, message: err.message });
  }
});

/** POST /api/admin/accounts/:id/check  重新检测 */
router.post('/:id/check', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const row = getAccount(id);
    if (!row) return res.status(404).json({ ok: false, message: '账号不存在' });

    const cookie = getAccountCookie(id);
    const check = await checkAccount(cookie);
    const account = updateAccount(id, {
      ...loginPatch(getAccount(id), check),
      ...(check.data
        ? {
            username: check.data.username || row.username || '',
            bdstoken: check.data.bdstoken,
            uid: check.data.uid,
            avatar: check.data.avatar,
            quota_total: check.data.quotaTotal,
            quota_used: check.data.quotaUsed,
            vip_type: check.data.vipType ?? -1,
          }
        : {}),
    });
    res.json({
      ok: check.ok,
      message: account.statusMsg,
      data: account,
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: err.message });
  }
});

/** POST /api/admin/accounts/:id/default */
router.post('/:id/default', (req, res) => {
  const id = Number(req.params.id);
  if (!getAccount(id)) return res.status(404).json({ ok: false, message: '账号不存在' });
  const account = setDefaultAccount(id);
  res.json({ ok: true, message: '已设为默认账号', data: account });
});

/** DELETE /api/admin/accounts/:id */
router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  const ok = deleteAccount(id);
  if (!ok) return res.status(404).json({ ok: false, message: '账号不存在' });
  res.json({ ok: true, message: '账号已删除' });
});

/** GET /api/admin/accounts/logs/recent */
router.get('/logs/recent', (req, res) => {
  res.json({ ok: true, data: recentLogs(Number(req.query.limit) || 30) });
});

export default router;
