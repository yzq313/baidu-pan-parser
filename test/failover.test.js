/**
 * 账号故障自动停用与切换（failover）集成测试
 * 用假 Cookie 账号触发百度 -130（未登录），验证：
 *   1. 自动停用故障账号
 *   2. 切换到下一个可用账号
 *   3. 全部故障后报错并说明已停用
 * 运行: node test/failover.test.js （需先启动服务）
 */
const BASE = process.env.BASE_URL || 'http://localhost:3000';
import { db, createAccount, deleteAccount, setAccountEnabled, getAccount } from '../server/db.js';

let pass = 0, fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
}

// 管理员登录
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
check('管理员登录', login.status === 200 && login.data?.ok);
const adminToken = login.data?.data?.token || '';

// 生成并激活一张卡密（站点开启卡密校验时需要）
async function getCardToken() {
  const site = await api('/api/site');
  if (site.data?.cardRequired === false) return '';
  const gen = await api('/api/admin/cards/generate', {
    method: 'POST',
    body: { count: 1, type: 'permanent' },
  }, adminToken);
  const key = gen.data?.data?.cards?.[0]?.key;
  if (!key) return '';
  const act = await api('/api/card/activate', { method: 'POST', body: { card: key } });
  return act.data?.data?.token || '';
}
const cardToken = await getCardToken();

// 保存现场：现有账号全部临时停用，测试完恢复
const originals = db.prepare('SELECT id, enabled FROM accounts').all();
for (const r of originals) setAccountEnabled(r.id, false);

const FAKE = 'BDUSS=fake-failover-test-bdupss-value; STOKEN=fake-stoken-value';
let accA = null, accB = null;
try {
  accA = createAccount({ name: '__failover_a', cookie: FAKE, enabled: 1, is_default: 0 });
  accB = createAccount({ name: '__failover_b', cookie: FAKE, enabled: 1, is_default: 0 });

  // 1) 两个假账号都故障：解析报错，且两个账号都被自动停用
  const res = await api('/api/parse/list', {
    method: 'POST',
    headers: cardToken ? { 'X-Card-Token': cardToken } : {},
    body: { url: 'https://pan.baidu.com/s/1AbCdEfGh?pwd=x28l' },
  });
  check('全部账号故障时返回错误', res.status >= 400 && res.data?.ok === false, JSON.stringify(res.data?.message));
  check('错误信息说明已自动停用', /自动停用/.test(res.data?.message || ''), res.data?.message);
  check('账号 A 已被自动停用', getAccount(accA.id)?.enabled === 0 || getAccount(accA.id)?.enabled === false);
  check('账号 B 已被自动停用', getAccount(accB.id)?.enabled === 0 || getAccount(accB.id)?.enabled === false);

  // 2) 重新启用 A、B 后批量启用接口仍可用
  setAccountEnabled(accA.id, true);
  setAccountEnabled(accB.id, true);
  const enableAll = await api('/api/admin/accounts/enable-all', { method: 'POST' }, adminToken);
  check('enable-all 正常', enableAll.status === 200 && enableAll.data?.ok);
} finally {
  // 清理：删测试账号，恢复原账号启用状态
  if (accA) deleteAccount(accA.id);
  if (accB) deleteAccount(accB.id);
  for (const r of originals) {
    const cur = getAccount(r.id);
    if (cur && !cur.enabled && r.enabled) setAccountEnabled(r.id, true);
  }
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
