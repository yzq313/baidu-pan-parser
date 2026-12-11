/**
 * API 契约与前端工具函数测试
 * 运行: node test/api-contract.test.js
 */
const BASE = process.env.BASE_URL || 'http://localhost:3000';

let pass = 0;
let fail = 0;
let adminToken = '';

// 管理接口需要先登录后台
{
  const res = await fetch(BASE + '/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: process.env.BP_ADMIN_USER || 'admin',
      password: process.env.BP_ADMIN_PASSWORD || 'admin123',
    }),
  });
  const data = await res.json();
  if (!data.ok) {
    console.error('管理员登录失败，无法执行契约测试:', data.message);
    process.exit(1);
  }
  adminToken = data.data.token;
}

function check(name, cond, extra = '') {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name} ${extra}`);
  }
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (path.startsWith('/api/admin') && adminToken) headers['X-Admin-Token'] = adminToken;
  const res = await fetch(BASE + path, {
    ...options,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* ignore */
  }
  return { status: res.status, data };
}

console.log('--- 接口契约 ---');

// 管理后台鉴权（未登录一律 401，使用裸请求不带 token）
{
  for (const p of ['/api/admin/me', '/api/admin/accounts', '/api/admin/cards/list', '/api/admin/settings']) {
    const res = await fetch(BASE + p);
    let data = null;
    try { data = await res.json(); } catch { /* ignore */ }
    check(`未登录访问 ${p} 返回 401`, res.status === 401, `got ${res.status}`);
    check(`${p} 标记 needAdmin`, data?.needAdmin === true);
  }
}

// 公开站点设置
{
  const { status, data } = await api('/api/site');
  check('GET /api/site 返回 200', status === 200);
  check('站点设置含 site_name', typeof data?.data?.site_name === 'string');
  check('站点设置含 card_required', ['0', '1'].includes(data?.data?.card_required));
}

// health
{
  const { status, data } = await api('/api/health');
  check('GET /api/health 返回 200', status === 200);
  check('health 返回 ok=true', data?.ok === true);
  check('health 含 version', typeof data?.version === 'string');
}

// accounts 列表
{
  const { status, data } = await api('/api/admin/accounts');
  check('GET /api/admin/accounts 返回 200', status === 200);
  check('accounts 返回数组', Array.isArray(data?.data));
  check('accounts 字段含 username', (data?.data || []).every((a) => typeof a.username === 'string'));
  check('accounts 含解析流量统计（累计/今日）',
    (data?.data || []).every((a) => Number.isFinite(a.parseTotalBytes) && Number.isFinite(a.parseTodayBytes)));

  // 启用 / 停用单账号
  const { createAccount: mkAcc, deleteAccount: rmAcc, listAccounts: lsAcc } = await import('../server/db.js');
  const tmp = mkAcc({ name: `__t_enabled_${Date.now()}`, cookie: 'BDUSS=test' });
  const en = await api(`/api/admin/accounts/${tmp.id}/enabled`, { method: 'POST', body: { enabled: false } });
  check('停用账号返回成功', en.status === 200 && en.data?.data?.enabled === false);
  check('停用已落库', lsAcc().find((a) => a.id === tmp.id)?.enabled === false);
  const reEn = await api(`/api/admin/accounts/${tmp.id}/enabled`, { method: 'POST', body: { enabled: true } });
  check('重新启用成功', reEn.data?.data?.enabled === true);
  rmAcc(tmp.id);

  // enable-all 与 check-all 接口契约
  const enableAll = await api('/api/admin/accounts/enable-all', { method: 'POST' });
  check('enable-all 返回成功', enableAll.status === 200 && Number.isFinite(enableAll.data?.data?.changed));
  const unauth = await fetch(BASE + '/api/admin/accounts/check-all', { method: 'POST' });
  check('check-all 未登录返回 401', unauth.status === 401, `got ${unauth.status}`);
}

// logs
{
  const { status, data } = await api('/api/admin/accounts/logs/recent?limit=5');
  check('GET /api/admin/accounts/logs/recent 返回 200', status === 200);
  check('logs 返回数组', Array.isArray(data?.data));
}

// 参数校验（备注名为可选项，Cookie 为必填）
{
  const { status, data } = await api('/api/admin/accounts', {
    method: 'POST',
    body: {},
  });
  check('添加账号缺少 Cookie 返回 400', status === 400, `got ${status}`);
  check('添加账号缺少 Cookie 提示正确', /Cookie/.test(data?.message || ''));
}

// 百度账号自动识别预览接口
{
  const { status, data } = await api('/api/admin/accounts/preview', { method: 'POST', body: {} });
  check('识别接口缺少 Cookie 返回 400', status === 400, `got ${status}`);
  check('识别接口缺少 Cookie 提示正确', /Cookie/.test(data?.message || ''));
}

{
  const { status, data } = await api('/api/admin/accounts/preview', {
    method: 'POST',
    body: { cookie: 'STOKEN=abc' },
  });
  check('识别接口缺少 BDUSS 返回 400', status === 400, `got ${status}`);
  check('识别接口缺少 BDUSS 提示正确', /BDUSS/.test(data?.message || ''));
}

{
  const { status, data } = await api('/api/admin/accounts', {
    method: 'POST',
    body: { name: 'x', cookie: 'STOKEN=abc' },
  });
  check('缺少 BDUSS 返回 400', status === 400, `got ${status}`);
  check('缺少 BDUSS 提示正确', /BDUSS/.test(data?.message || ''));
}

// 解析接口（无卡密 -> 401）
{
  const { status, data } = await api('/api/parse/list', {
    method: 'POST',
    body: { url: 'https://pan.baidu.com/s/1abc' },
  });
  check('无卡密解析返回 401', status === 401, `got ${status}`);
  check('响应标记 needCard', data?.needCard === true);
  check('提示要求卡密', /卡密/.test(data?.message || ''));
}

{
  const { status } = await api('/api/parse/link', {
    method: 'POST',
    body: { url: 'https://pan.baidu.com/s/1abc' },
  });
  check('无卡密生成直链返回 401', status === 401, `got ${status}`);
}

// 下载代理（无卡密 -> 401）
{
  const { status } = await api('/api/download');
  check('无卡密下载代理返回 401', status === 401, `got ${status}`);
}

// 带卡密后：解析通过鉴权，进入业务逻辑（无账号 -> 400）
{
  const gen = await api('/api/admin/cards/generate', {
    method: 'POST',
    body: { count: 1, type: 'permanent' },
  });
  const key = gen.data.data.cards[0].key;
  const act = await api('/api/card/activate', {
    method: 'POST',
    body: { card: key },
  });
  const token = act.data.data.token;

  const { status, data } = await api('/api/parse/list', {
    method: 'POST',
    headers: { 'X-Card-Token': token },
    body: { url: 'https://pan.baidu.com/s/1abc' },
  });
  check('带卡密解析通过鉴权（非 401）', status !== 401, `got ${status}`);
  const accountRows = (await api('/api/admin/accounts')).data?.data || [];
  if (accountRows.length === 0) {
    check('无账号时提示指向账号管理', /账号/.test(data?.message || ''), data?.message);
  } else {
    check('有账号时进入解析业务逻辑', data?.ok === true || status === 400, `got ${status}`);
  }

  const { status: dlStatus } = await api('/api/download?dlink=https://evil.example.com/x', {
    headers: { 'X-Card-Token': token },
  });
  check('带卡密时非法 dlink 返回 400', dlStatus === 400, `got ${dlStatus}`);
}

// 卡密批量操作
{
  const gen = await api('/api/admin/cards/generate', {
    method: 'POST',
    body: { count: 3, type: 'permanent', note: 'batch-test' },
  });
  const ids = gen.data?.data?.cards?.map((c) => c.id) || [];
  check('批量测试生成 3 张卡密', ids.length === 3, `got ${ids.length}`);

  const disabled = await api('/api/admin/cards/batch/status', {
    method: 'POST',
    body: { ids, status: 'disabled' },
  });
  check('批量禁用返回成功', disabled.status === 200 && disabled.data?.data?.changed === 3);
  let rows = (await api('/api/admin/cards/list')).data?.data || [];
  check('批量禁用已落库', ids.every((id) => rows.find((c) => c.id === id)?.status === 'disabled'));

  const enabled = await api('/api/admin/cards/batch/status', {
    method: 'POST',
    body: { ids, status: 'unused' },
  });
  check('批量启用返回成功', enabled.status === 200 && enabled.data?.data?.changed === 3);
  rows = (await api('/api/admin/cards/list')).data?.data || [];
  check('批量启用已落库', ids.every((id) => rows.find((c) => c.id === id)?.status === 'unused'));

  const deleted = await api('/api/admin/cards/batch/delete', {
    method: 'POST',
    body: { ids },
  });
  check('批量删除返回成功', deleted.status === 200 && deleted.data?.data?.deleted === 3);
  rows = (await api('/api/admin/cards/list')).data?.data || [];
  check('批量删除已落库', ids.every((id) => !rows.find((c) => c.id === id)));
}

// 批量接口参数校验
{
  const empty = await api('/api/admin/cards/batch/status', {
    method: 'POST',
    body: { ids: [], status: 'disabled' },
  });
  check('批量操作空 id 返回 400', empty.status === 400, `got ${empty.status}`);

  const badStatus = await api('/api/admin/cards/batch/status', {
    method: 'POST',
    body: { ids: [1], status: 'bogus' },
  });
  check('批量操作非法状态返回 400', badStatus.status === 400, `got ${badStatus.status}`);

  const unauth = await fetch(BASE + '/api/admin/cards/batch/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids: [1] }),
  });
  check('批量删除未登录返回 401', unauth.status === 401, `got ${unauth.status}`);
}

// 卡密批量复制（加密明文）
{
  const gen = await api('/api/admin/cards/generate', {
    method: 'POST',
    body: { count: 2, type: 'permanent', note: 'copy-test' },
  });
  const cards = gen.data?.data?.cards || [];
  const ids = cards.map((c) => c.id);
  check('复制测试生成 2 张卡密', ids.length === 2, `got ${ids.length}`);

  const copied = await api('/api/admin/cards/batch/copy', {
    method: 'POST',
    body: { ids },
  });
  check('批量复制返回成功', copied.status === 200 && copied.data?.data?.copied === 2, JSON.stringify(copied.data));
  check('批量复制返回完整明文', cards.every((c) => (copied.data?.data?.text || '').includes(c.key)));
  check('批量复制无跳过', copied.data?.data?.skipped === 0);

  // 模拟旧库：明文不可恢复的卡密应跳过而非返回掩码
  const { db } = await import('../server/db.js');
  db.prepare('UPDATE cards SET card_plain_enc = ? WHERE id = ?').run('', ids[0]);
  const partial = await api('/api/admin/cards/batch/copy', {
    method: 'POST',
    body: { ids },
  });
  check('旧卡密明文缺失时跳过', partial.data?.data?.copied === 1 && partial.data?.data?.skipped === 1);
  const text = partial.data?.data?.text || '';
  check('跳过后仅保留可恢复明文', !text.includes(cards[0].key) && text.includes(cards[1].key));

  await api('/api/admin/cards/batch/delete', { method: 'POST', body: { ids } });

  const empty = await api('/api/admin/cards/batch/copy', {
    method: 'POST',
    body: { ids: [] },
  });
  check('批量复制空 id 返回 400', empty.status === 400, `got ${empty.status}`);

  const unauth = await fetch(BASE + '/api/admin/cards/batch/copy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids: [1] }),
  });
  check('批量复制未登录返回 401', unauth.status === 401, `got ${unauth.status}`);
}

// 解析记录（完整上下文）
{
  const { addLog } = await import('../server/db.js');
  const marker = `rec-test-${Date.now()}`;
  addLog({
    surl: '',
    account_id: null,
    ok: true,
    message: '测试解析记录',
    ip: '1.2.3.4',
    fingerprint: 'abcdef1234567890',
    file_name: marker,
    file_size: 6735462,
    card_mask: '7846-****-****-TEST',
    account_name: '超天酱33',
  });

  const { status, data } = await api('/api/admin/records?limit=5&offset=0');
  check('GET /api/admin/records 返回 200', status === 200, `got ${status}`);
  check('records 返回 rows 数组', Array.isArray(data?.data?.rows));
  check('records 返回 total 数字', Number.isFinite(data?.data?.total));

  const row = data?.data?.rows?.find((r) => r.file_name === marker);
  check('解析记录含 IP 与指纹', row?.ip === '1.2.3.4' && row?.fingerprint === 'abcdef1234567890', JSON.stringify(row));
  check('解析记录含文件大小 / 卡密 / 账号名',
    row?.file_size === 6735462 && row?.card_mask === '7846-****-****-TEST' && row?.account_name === '超天酱33');

  const limited = await api('/api/admin/records?limit=1');
  check('records 分页 limit 生效', limited.data?.data?.rows?.length === 1);

  const unauth = await fetch(BASE + '/api/admin/records');
  check('解析记录未登录返回 401', unauth.status === 401, `got ${unauth.status}`);
}

// 静态资源
for (const p of ['/', '/app.js', '/styles.css']) {
  const res = await fetch(BASE + p);
  check(`静态资源 ${p} 返回 200`, res.status === 200, `got ${res.status}`);
}

// SPA 兜底
{
  const res = await fetch(BASE + '/accounts');
  check('SPA 兜底路由返回 200', res.status === 200, `got ${res.status}`);
}

// 百度用户名持久化（验证旧库迁移后的 username 列可读写）
{
  const { createAccount, deleteAccount, getAccount, listAccounts } = await import('../server/db.js');
  const name = `__test_username_${Date.now()}`;
  const row = createAccount({ name, cookie: 'BDUSS=test', username: 'test_baidu_user' });
  check('createAccount 返回 username', row.username === 'test_baidu_user');
  check('getAccount 持久化 username', getAccount(row.id)?.username === 'test_baidu_user');
  check('listAccounts 暴露 username', listAccounts().some((a) => a.id === row.id && a.username === 'test_baidu_user'));
  deleteAccount(row.id);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
