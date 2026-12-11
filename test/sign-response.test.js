/**
 * 用 mock 验证 fetchSign 嵌套结构解析（账号风控期无法实测真接口）
 */
import { fetchSign } from '../server/baidu/parser.js';

let pass = 0, fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
}

function mockGet(payload, capture) {
  return {
    async get(url, cfg) {
      if (capture) Object.assign(capture, { url, params: cfg?.params });
      return { status: 200, data: payload };
    },
  };
}

// 1. 真实嵌套结构 {errno:0, data:{sign, timestamp}}
{
  const capture = {};
  const r = await fetchSign(mockGet({ errno: 0, request_id: 1, data: { sign: 'a'.repeat(40), timestamp: 1736500000 } }, capture), '1AbCdEfGh');
  check('嵌套结构：sign 正确', r.sign === 'a'.repeat(40));
  check('嵌套结构：timestamp 正确', r.timestamp === '1736500000');
  check('嵌套结构：请求带 surl', capture.params?.surl === '1AbCdEfGh');
}

// 2. 带 shareid/uk 上下文
{
  const capture = {};
  await fetchSign(mockGet({ errno: 0, data: { sign: 'b'.repeat(40), timestamp: 111 } }, capture), '1AbCdEfGh', { shareid: '999', uk: '1100763806763' });
  check('上下文：请求带 shareid', capture.params?.shareid === '999', JSON.stringify(capture.params));
  check('上下文：请求带 uk', capture.params?.uk === '1100763806763');
}

// 3. 顶层结构兼容
{
  const r = await fetchSign(mockGet({ errno: 0, sign: 'c'.repeat(40), timestamp: 222 }), '1AbCdEfGh');
  check('顶层结构：sign 正确', r.sign === 'c'.repeat(40));
}

// 4. errno=140 明确提示
{
  let msg = '';
  try { await fetchSign(mockGet({ errno: 140, show_msg: '啊哦，链接出错了' }), '1AbCdEfGh'); }
  catch (e) { msg = e.message; }
  check('errno=140 抛错', !!msg, msg);
}

// 5. errno=0 但缺 sign 的提示文案
{
  let msg = '';
  try { await fetchSign(mockGet({ errno: 0, data: {} }), '1AbCdEfGh'); }
  catch (e) { msg = e.message; }
  check('缺 sign 提示失效/风控', /失效|风控/.test(msg), msg);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
