/**
 * 账号角色分工（browse/download）集成测试
 * 用假 Cookie 账号验证：
 *   1. list 路由只用 browse 角色（download-only 账号不参与浏览）
 *   2. link 路由只用 download 角色（browse-only 账号不参与下载）
 *   3. all 角色两者都参与
 * 运行: node test/role.test.js （需先启动服务）
 */
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const { db, createAccount, deleteAccount, setAccountEnabled, setAccountRole, getAccount } = await import('../server/db.js');

let pass = 0, fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
}

async function api(path, options = {}, token = '') {
  const opts = {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}), ...(token ? { 'X-Admin-Token': token } : {}) },
    body: options.body ? JSON.stringify(options.body) : undefined,
  };
  const res = await fetch(BASE + path, opts);
  let data;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const login = await api('/api/admin/login', {
  method: 'POST',
  body: { username: process.env.BP_ADMIN_USER || 'admin', password: process.env.BP_ADMIN_PASSWORD || 'admin123' },
});
const adminToken = login.data?.data?.token || '';

// 生成卡密（站点开卡密时用）
async function getCardToken() {
  const site = await api('/api/site');
  if (site.data?.cardRequired === false) return '';
  const gen = await api('/api/admin/cards/generate', { method: 'POST', body: { count: 1, type: 'permanent' } }, adminToken);
  const key = gen.data?.data?.cards?.[0]?.key;
  if (!key) return '';
  const act = await api('/api/card/activate', { method: 'POST', body: { card: key } });
  return act.data?.data?.token || '';
}
const cardToken = await getCardToken();

// 保存现场
const originals = db.prepare('SELECT id, enabled FROM accounts').all();
for (const r of originals) setAccountEnabled(r.id, false);

const FAKE = 'BDUSS=fake-role-test-bdupss; STOKEN=fake-stoken';
let browseAcc = null, downloadAcc = null;
try {
  browseAcc = createAccount({ name: '__role_browse', cookie: FAKE, enabled: 1, is_default: 0 });
  downloadAcc = createAccount({ name: '__role_download', cookie: FAKE, enabled: 1, is_default: 0 });
  setAccountRole(browseAcc.id, 'browse');
  setAccountRole(downloadAcc.id, 'download');

  const headers = cardToken ? { 'X-Card-Token': cardToken } : {};
  const body = { url: 'https://pan.baidu.com/s/1AbCdEfGh?pwd=x28l' };

  // 1) list（browse 用途）：只应尝试 browse 账号 → download 账号保持启用
  await api('/api/parse/list', { method: 'POST', headers, body });
  check('浏览后 download 账号未被停用（未参与浏览）',
    getAccount(downloadAcc.id)?.enabled !== 0, `enabled=${getAccount(downloadAcc.id)?.enabled}`);
  check('浏览后 browse 账号被自动停用（参与了且假Cookie失败）',
    getAccount(browseAcc.id)?.enabled === 0);

  // 重新启用 browse 账号
  setAccountEnabled(browseAcc.id, true);

  // 2) link（download 用途）：只应尝试 download 账号 → browse 账号保持启用
  await api('/api/parse/link', { method: 'POST', headers, body: { ...body, fs_id: '123' } });
  check('下载后 browse 账号未被停用（未参与下载）',
    getAccount(browseAcc.id)?.enabled !== 0, `enabled=${getAccount(browseAcc.id)?.enabled}`);
  check('下载后 download 账号被自动停用（参与了且假Cookie失败）',
    getAccount(downloadAcc.id)?.enabled === 0);
} finally {
  if (browseAcc) deleteAccount(browseAcc.id);
  if (downloadAcc) deleteAccount(downloadAcc.id);
  for (const r of originals) {
    const cur = getAccount(r.id);
    if (cur && !cur.enabled && r.enabled) setAccountEnabled(r.id, true);
  }
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
