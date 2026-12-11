/**
 * 前端交互流程模拟测试
 * 模拟浏览器：生成卡密 -> 激活 -> 携带 token 请求 -> 前端拦截逻辑
 * 运行: node test/frontend-sim.test.js  （需先启动服务）
 */
const BASE = process.env.BASE_URL || 'http://localhost:3000';

let pass = 0;
let fail = 0;
let adminToken = '';

// 管理端生成卡密需要管理员登录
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
    console.error('管理员登录失败，无法执行前端模拟测试:', data.message);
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

/** 模拟前端 api() 包装器：自动附加 token，401 时触发 handleCardInvalid */
async function frontendApi(path, options = {}, token = '') {
  const opts = {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    body: options.body ? JSON.stringify(options.body) : undefined,
  };
  if (token) opts.headers['X-Card-Token'] = token;
  if (path.startsWith('/api/admin') && adminToken) opts.headers['X-Admin-Token'] = adminToken;

  const res = await fetch(BASE + path, opts);
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* ignore */
  }

  // 前端 401 处理逻辑
  if (res.status === 401 && data?.needCard) {
    return { status: res.status, data, cardInvalidated: true };
  }
  return { status: res.status, data, cardInvalidated: false };
}

console.log('--- 模拟前端完整流程 ---');

// 1. 管理员生成卡密
let cardKey = '';
{
  const res = await frontendApi('/api/admin/cards/generate', {
    method: 'POST',
    body: { count: 1, type: 'time', days: 30, bind_device: true, note: '前端模拟' },
  });
  check('生成卡密成功', res.status === 200, `got ${res.status}`);
  cardKey = res.data?.data?.cards?.[0]?.key || '';
  check('拿到卡密明文', /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/.test(cardKey), cardKey);
}

// 2. 用户输入卡密（前端带格式：自动大写 + 去空格）
{
  const userInput = cardKey.toLowerCase().replace(/-/g, ' ');
  const res = await frontendApi('/api/card/activate', {
    method: 'POST',
    body: { card: userInput },
  });
  check('小写+空格格式的卡密可激活', res.status === 200, `got ${res.status}`);
  check('激活返回 token', typeof res.data?.data?.token === 'string');
  global.__token = res.data?.data?.token;
  global.__card = res.data?.data?.card;
}

const token = global.__token;
const card = global.__card;

// 3. 前端渲染横幅所需字段
{
  check('卡密信息含 cardMask', typeof card?.cardMask === 'string' && card.cardMask.includes('****'));
  check('卡密信息含 type', ['time', 'count', 'permanent'].includes(card?.type));
  check('卡密信息含 expiresAt', !!card?.expiresAt);
  check('绑定设备标记为 true', card?.bindDevice === true);
}

// 4. 无 token 访问受保护接口 -> 前端应被拦截
{
  const res = await frontendApi('/api/parse/list', {
    method: 'POST',
    body: { url: 'https://pan.baidu.com/s/1abc' },
  });
  check('无 token 被拒 401', res.status === 401, `got ${res.status}`);
  check('前端收到 needCard 标记', res.data?.needCard === true);
  check('触发卡密失效处理', res.cardInvalidated === true);
}

// 5. 带 token 访问 -> 通过鉴权
{
  const res = await frontendApi('/api/parse/list', {
    method: 'POST',
    body: { url: 'https://pan.baidu.com/s/1abc' },
  }, token);
  check('带 token 不再 401', res.status !== 401, `got ${res.status}`);
  const accounts = (await frontendApi('/api/admin/accounts')).data?.data || [];
  if (accounts.length === 0) {
    check('进入业务逻辑（提示无账号）', /账号/.test(res.data?.message || ''), res.data?.message);
  } else {
    check('进入业务逻辑（返回解析结果）', res.data?.ok === true || res.status === 400, `got ${res.status}`);
  }
}

// 6. Bearer 方式也支持
{
  const res = await frontendApi('/api/parse/list', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: { url: 'https://pan.baidu.com/s/1abc' },
  });
  check('Authorization: Bearer 方式可用', res.status !== 401, `got ${res.status}`);
}

// 7. body 传 token 也支持
{
  const res = await frontendApi('/api/parse/list', {
    method: 'POST',
    body: { url: 'https://pan.baidu.com/s/1abc', card_token: token },
  });
  check('body 传 card_token 可用', res.status !== 401, `got ${res.status}`);
}

// 8. 查询参数传 token 也支持
{
  const res = await frontendApi(`/api/parse/list?card_token=${encodeURIComponent(token)}`, {
    method: 'POST',
    body: { url: 'https://pan.baidu.com/s/1abc' },
  });
  check('query 传 card_token 可用', res.status !== 401, `got ${res.status}`);
}

// 9. 会话恢复（刷新页面场景）
{
  const res = await frontendApi('/api/card/check', { method: 'POST' }, token);
  check('刷新后可恢复会话', res.status === 200 && res.data?.ok === true, `got ${res.status}`);
}

// 10. 设备绑定：不同 UA 激活应被拒
{
  const res = await frontendApi('/api/card/activate', {
    method: 'POST',
    headers: { 'User-Agent': 'DifferentBrowser/1.0' },
    body: { card: cardKey },
  });
  check('换设备激活被拒 403', res.status === 403, `got ${res.status}`);
  check('提示设备绑定', /设备/.test(res.data?.message || ''), res.data?.message);
}

// 11. 禁用卡密后 token 立即失效
{
  const list = await frontendApi('/api/admin/cards/list');
  const target = (list.data?.data || []).find((c) => c.cardMask === card.cardMask);
  check('找到卡密记录', !!target);

  await frontendApi(`/api/admin/cards/${target.id}/status`, {
    method: 'POST',
    body: { status: 'disabled' },
  });

  const res = await frontendApi('/api/parse/list', {
    method: 'POST',
    body: { url: 'https://pan.baidu.com/s/1abc' },
  }, token);
  check('禁用后旧 token 立即失效', res.status === 401, `got ${res.status}`);
  check('触发前端重新输入卡密', res.cardInvalidated === true);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
