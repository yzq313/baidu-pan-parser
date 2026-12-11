/**
 * 卡密系统端到端测试
 * 运行: node test/card-flow.test.js  （需先启动服务）
 */
const BASE = process.env.BASE_URL || 'http://localhost:3000';

let pass = 0;
let fail = 0;
let adminToken = '';

// 管理端接口需先登录后台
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
    console.error('管理员登录失败，无法执行卡密测试:', data.message);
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

async function req(path, options = {}) {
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

console.log('--- 管理接口鉴权 ---');

{
  const res = await fetch(BASE + '/api/admin/cards/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ count: 1, type: 'permanent' }),
  });
  check('未登录生成卡密返回 401', res.status === 401, `got ${res.status}`);
}

console.log('--- 卡密生成 ---');

// 生成时长卡
let timeKey = '';
{
  const { status, data } = await req('/api/admin/cards/generate', {
    method: 'POST',
    body: { count: 2, type: 'time', days: 7, note: 'e2e-时长' },
  });
  check('生成时长卡返回 200', status === 200, `got ${status}`);
  check('生成数量正确', data?.data?.cards?.length === 2);
  check('卡密格式为 4 组 4 位', /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/.test(data?.data?.cards?.[0]?.key || ''));
  timeKey = data?.data?.cards?.[0]?.key;
}

// 生成次数卡
let countKey = '';
{
  const { data } = await req('/api/admin/cards/generate', {
    method: 'POST',
    body: { count: 1, type: 'count', total_uses: 2, point_value: 1 },
  });
  countKey = data?.data?.cards?.[0]?.key;
  check('生成次数卡成功', !!countKey);
}

// 参数校验
{
  const { status } = await req('/api/admin/cards/generate', {
    method: 'POST',
    body: { count: 1, type: 'time', days: 0 },
  });
  check('时长卡缺天数返回 400', status === 400, `got ${status}`);
}
{
  const { status } = await req('/api/admin/cards/generate', {
    method: 'POST',
    body: { count: 1, type: 'bogus' },
  });
  check('非法类型返回 400', status === 400, `got ${status}`);
}

console.log('\n--- 列表与隐私 ---');

{
  const { data } = await req('/api/admin/cards/list');
  const list = data?.data || [];
  check('列表非空', list.length > 0);
  check('列表不含明文卡密', !list.some((c) => /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/.test(c.cardMask || '')));
  check('列表含掩码', list.every((c) => typeof c.cardMask === 'string' && c.cardMask.includes('****')));
}

console.log('\n--- 激活与会话 ---');

let token = '';
{
  const { status, data } = await req('/api/card/activate', {
    method: 'POST',
    body: { card: timeKey },
  });
  check('激活卡密返回 200', status === 200, `got ${status}`);
  check('返回 token', typeof data?.data?.token === 'string' && data.data.token.length > 20);
  check('激活后状态为 active', data?.data?.card?.status === 'active');
  check('激活后有到期时间', !!data?.data?.card?.expiresAt);
  token = data?.data?.token;
}

{
  const { status } = await req('/api/card/activate', {
    method: 'POST',
    body: { card: 'AAAA-BBBB-CCCC-DDDD' },
  });
  check('不存在的卡密返回 404', status === 404, `got ${status}`);
}

{
  const { status } = await req('/api/card/activate', { method: 'POST', body: { card: '' } });
  check('空卡密返回 400', status === 400, `got ${status}`);
}

{
  const { status, data } = await req('/api/card/check', {
    method: 'POST',
    headers: { 'X-Card-Token': token },
  });
  check('会话校验通过', status === 200 && data?.ok === true, `got ${status}`);
}

{
  const { status } = await req('/api/card/check', {
    method: 'POST',
    headers: { 'X-Card-Token': 'invalid.token.value' },
  });
  check('伪造 token 返回 401', status === 401, `got ${status}`);
}

console.log('\n--- 后端强制校验 ---');

{
  const { status, data } = await req('/api/parse/list', {
    method: 'POST',
    body: { url: 'https://pan.baidu.com/s/1abc' },
  });
  check('无卡密解析返回 401', status === 401, `got ${status}`);
  check('响应标记 needCard', data?.needCard === true);
}

{
  const { status } = await req('/api/parse/link', {
    method: 'POST',
    body: { url: 'https://pan.baidu.com/s/1abc' },
  });
  check('无卡密生成直链返回 401', status === 401, `got ${status}`);
}

{
  const { status } = await req('/api/parse/list', {
    method: 'POST',
    headers: { 'X-Card-Token': token },
    body: { url: 'https://pan.baidu.com/s/1abc' },
  });
  check('带卡密解析通过鉴权（非 401）', status !== 401, `got ${status}`);
}

{
  const { status } = await req('/api/download?dlink=https://dlnc.baidupcs.com/x');
  check('无卡密下载代理返回 401', status === 401, `got ${status}`);
}

console.log('\n--- 额度消耗与耗尽 ---');

let countToken = '';
{
  const { data } = await req('/api/card/activate', {
    method: 'POST',
    body: { card: countKey },
  });
  countToken = data?.data?.token;
  check('次数卡激活成功', !!countToken);
}

{
  const { data } = await req('/api/card/consume', {
    method: 'POST',
    headers: { 'X-Card-Token': countToken },
  });
  check('第一次消耗 usedCount=1', data?.data?.usedCount === 1, JSON.stringify(data?.data));
}
{
  const { data } = await req('/api/card/consume', {
    method: 'POST',
    headers: { 'X-Card-Token': countToken },
  });
  check('第二次消耗 usedCount=2', data?.data?.usedCount === 2, JSON.stringify(data?.data));
}
{
  // 额度耗尽时 verifySession 会先拦截，返回 401（会话失效）
  const { status, data } = await req('/api/card/consume', {
    method: 'POST',
    headers: { 'X-Card-Token': countToken },
  });
  check('超次数消耗返回 401', status === 401, `got ${status}`);
  check('超次数提示耗尽', /耗尽/.test(data?.message || ''), data?.message);
}
{
  const { status } = await req('/api/card/check', {
    method: 'POST',
    headers: { 'X-Card-Token': countToken },
  });
  check('耗尽后会话失效返回 401', status === 401, `got ${status}`);
}

console.log('\n--- 禁用与吊销 ---');

{
  const { data } = await req('/api/admin/cards/list');
  const target = (data?.data || []).find((c) => c.status === 'active' && c.type === 'time');
  check('找到可禁用的时长卡', !!target);

  const { status } = await req(`/api/admin/cards/${target.id}/status`, {
    method: 'POST',
    body: { status: 'disabled' },
  });
  check('禁用卡密返回 200', status === 200, `got ${status}`);

  const { status: checkStatus } = await req('/api/card/check', {
    method: 'POST',
    headers: { 'X-Card-Token': token },
  });
  check('禁用后会话立即吊销', checkStatus === 401, `got ${checkStatus}`);

  const { status: parseStatus } = await req('/api/parse/list', {
    method: 'POST',
    headers: { 'X-Card-Token': token },
    body: { url: 'https://pan.baidu.com/s/1abc' },
  });
  check('禁用后解析被拒', parseStatus === 401, `got ${parseStatus}`);

  // 恢复启用
  await req(`/api/admin/cards/${target.id}/status`, { method: 'POST', body: { status: 'unused' } });
}

console.log('\n--- 删除 ---');

{
  const { data } = await req('/api/admin/cards/list');
  const target = (data?.data || [])[0];
  const { status } = await req(`/api/admin/cards/${target.id}`, { method: 'DELETE' });
  check('删除卡密返回 200', status === 200, `got ${status}`);

  const { status: delStatus } = await req(`/api/admin/cards/${target.id}`, { method: 'DELETE' });
  check('重复删除返回 404', delStatus === 404, `got ${delStatus}`);
}

console.log('\n--- 日志与统计 ---');

{
  const { data } = await req('/api/admin/cards/logs?limit=10');
  check('卡密日志返回数组', Array.isArray(data?.data));
  check('日志含激活记录', (data?.data || []).some((l) => l.action === 'activate'));
  check('日志含消耗记录', (data?.data || []).some((l) => l.action === 'consume'));
}

{
  const { data } = await req('/api/admin/cards/stats');
  check('统计含 total', typeof data?.data?.total === 'number');
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
