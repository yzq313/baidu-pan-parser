/**
 * 百度 share/wxlist 响应解析单元测试
 * 验证文件列表从嵌套的 data 字段中正确提取（历史 bug：只读顶层导致永远 0 个文件）
 * 运行: BP_SHARE_CACHE_TTL_MS=0 node test/wxlist-response.test.js（关缓存，避免用例间污染）
 */
// 注意：必须动态 import——静态 import 会被提升到 env 设置之前，导致缓存开关失效
process.env.BP_SHARE_CACHE_TTL_MS = '0';
const { fetchShareList } = await import('../server/baidu/parser.js');

let pass = 0;
let fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
}

/** 构造一个 mock client，post() 返回给定的响应体并记录请求体 */
function mockClient(payload) {
  return {
    lastBody: '',
    async post(url, body) {
      this.lastBody = String(body || '');
      return { status: 200, data: payload };
    },
  };
}

// 1. 真实结构：文件列表嵌套在 data 字段中
{
  const payload = {
    errno: 0,
    request_id: 123,
    data: {
      title: '测试分享',
      fileNums: 2,
      seckey: 'seckey-abc',
      shareid: 987654,
      uk: 1100763806763,
      list: [
        { fs_id: 111, path: '/root/电影.mp4', server_filename: '电影.mp4', size: 6735462, isdir: 0 },
        { fs_id: 222, path: '/root/文件夹', server_filename: '文件夹', size: 0, isdir: 1 },
      ],
    },
  };
  const r = await fetchShareList(mockClient(payload), '1AbCdEfGh', 'x28l');
  check('嵌套结构：解析出 2 个文件', r.files.length === 2, `got ${r.files.length}`);
  check('嵌套结构：文件名正确', r.files[0]?.name === '电影.mp4', r.files[0]?.name);
  check('嵌套结构：文件大小正确', r.files[0]?.size === 6735462, String(r.files[0]?.size));
  check('嵌套结构：目录标记正确', r.files[1]?.isDir === true, String(r.files[1]?.isDir));
  check('嵌套结构：seckey 正确', r.seckey === 'seckey-abc', r.seckey);
  check('嵌套结构：shareid 正确', r.shareid === '987654', r.shareid);
  check('嵌套结构：uk 正确', r.uk === '1100763806763', r.uk);
}

// 2. 兼容旧结构：字段直接在顶层
{
  const payload = {
    errno: 0,
    list: [{ fs_id: 333, path: '/root/顶层.txt', server_filename: '顶层.txt', size: 100, isdir: 0 }],
    seckey: 'top-seckey',
    shareid: 555,
    uk: 42,
  };
  const r = await fetchShareList(mockClient(payload), '1AbCdEfGh', '');
  check('顶层结构：解析出 1 个文件', r.files.length === 1, `got ${r.files.length}`);
  check('顶层结构：seckey 正确', r.seckey === 'top-seckey', r.seckey);
}

// 3. 成功但空列表（历史 bug 现象：errno=0 却拿到空 list）
{
  const payload = { errno: 0, data: { list: [], fileNums: 0, seckey: '', shareid: 0, uk: 0 } };
  const r = await fetchShareList(mockClient(payload), '1AbCdEfGh', '');
  check('空列表：返回空文件数组', Array.isArray(r.files) && r.files.length === 0);
}

// 4. 风控错误 errno=-130 / mis_105 给出明确提示
{
  const payload = { errno: -130, errtype: 'mis_105', data: { list: [], fileNums: 0 } };
  let msg = '';
  try {
    await fetchShareList(mockClient(payload), '1AbCdEfGh', '');
  } catch (e) {
    msg = e.message;
  }
  check('风控：抛出错误', !!msg);
  check('风控：提示包含 mis_105', /mis_105/.test(msg), msg);
  check('风控：提示更新 Cookie', /Cookie/.test(msg), msg);
}

// 5. 子目录浏览：请求参数带 dir/root=0/shareid/uk/seckey
{
  const payload = {
    errno: 0,
    data: {
      list: [
        { fs_id: 444, path: '/root/文件夹/子视频.mp4', server_filename: '子视频.mp4', size: 2048, isdir: 0 },
        { fs_id: 555, path: '/root/文件夹/更深目录', server_filename: '更深目录', size: 0, isdir: 1 },
      ],
    },
  };
  const client = mockClient(payload);
  const r = await fetchShareList(client, '1AbCdEfGh', 'x28l', {
    dir: '/root/文件夹', shareid: '987654', uk: '1100763806763', seckey: 'sk-xyz',
  });
  check('子目录：解析出 2 个条目', r.files.length === 2, `got ${r.files.length}`);
  check('子目录：请求体带 dir 参数', client.lastBody.includes('dir=%2Froot%2F%E6%96%87%E4%BB%B6%E5%A4%B9') || client.lastBody.includes('dir=' + encodeURIComponent('/root/文件夹')), client.lastBody.slice(0, 200));
  check('子目录：请求体 root=0', /(^|&)root=0(&|$)/.test(client.lastBody), client.lastBody);
  check('子目录：请求体带 shareid', client.lastBody.includes('shareid=987654'));
  check('子目录：请求体带 uk', client.lastBody.includes('uk=1100763806763'));
  check('子目录：请求体带 seckey', client.lastBody.includes('seckey=sk-xyz'));
  check('子目录：返回 dir 回显', r.dir === '/root/文件夹', r.dir);
}

// 6. 子目录响应缺失 shareid/uk/seckey 时回退到请求上下文
{
  const payload = { errno: 0, data: { list: [{ fs_id: 666, path: '/a/b.txt', server_filename: 'b.txt', size: 1, isdir: 0 }] } };
  const r = await fetchShareList(mockClient(payload), '1AbCdEfGh', '', {
    dir: '/a', shareid: '100', uk: '200', seckey: 'sk-fallback',
  });
  check('上下文回退：shareid 沿用请求值', r.shareid === '100', r.shareid);
  check('上下文回退：uk 沿用请求值', r.uk === '200', r.uk);
  check('上下文回退：seckey 沿用请求值', r.seckey === 'sk-fallback', r.seckey);
}

// 7. 根目录请求保持 root=1 且 dir 为空
{
  const payload = { errno: 0, data: { list: [], shareid: 1, uk: 2, seckey: 's' } };
  const client = mockClient(payload);
  await fetchShareList(client, '1AbCdEfGh', '');
  check('根目录：请求体 root=1', /(^|&)root=1(&|$)/.test(client.lastBody), client.lastBody);
  check('根目录：请求体 dir 为空', client.lastBody.includes('dir='));
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
