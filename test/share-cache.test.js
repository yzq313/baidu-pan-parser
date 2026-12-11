/**
 * wxlist 结果缓存单元测试
 * 验证：同一分享+目录短时间重复请求直接命中缓存；不同目录不互相污染
 * 运行: node test/share-cache.test.js
 */
import { fetchShareList } from '../server/baidu/parser.js';

let pass = 0, fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
}

function mockClient(payload) {
  return {
    calls: 0,
    async post() {
      this.calls++;
      return { status: 200, data: payload };
    },
  };
}

const ROOT_PAYLOAD = {
  errno: 0,
  data: {
    list: [
      { fs_id: 1, path: '/r/电影.mp4', server_filename: '电影.mp4', size: 100, isdir: 0 },
      { fs_id: 2, path: '/r/字幕', server_filename: '字幕', size: 0, isdir: 1 },
    ],
    seckey: 'sk', shareid: 77, uk: 88,
  },
};
const SUB_PAYLOAD = {
  errno: 0,
  data: {
    list: [{ fs_id: 3, path: '/r/字幕/a.srt', server_filename: 'a.srt', size: 5, isdir: 0 }],
    shareid: 77, uk: 88,
  },
};

const client = mockClient(ROOT_PAYLOAD);

// 1) 首次根目录请求
const r1 = await fetchShareList(client, '1AbCdEfGh', 'x28l');
check('首次请求发网络调用', client.calls === 1);
check('根目录文件数正确', r1.files.length === 2);

// 2) 第二次同参数：命中缓存，不再发请求
const r2 = await fetchShareList(client, '1AbCdEfGh', 'x28l');
check('缓存命中：不重复请求', client.calls === 1, `calls=${client.calls}`);
check('缓存内容一致', r2.files.length === 2 && r2.shareid === '77');

// 3) 不同密码：缓存隔离（新 mock 的 calls=1 即说明真实发起了请求）
const pwd2Client = mockClient(SUB_PAYLOAD);
const r3 = await fetchShareList(pwd2Client, '1AbCdEfGh', 'other');
check('不同密码不命中缓存（新请求）', pwd2Client.calls === 1 && r3.shareid === '77');

// 4) 子目录请求（ctx 不同）：不命中根目录缓存
const subClient = mockClient(SUB_PAYLOAD);
const r4 = await fetchShareList(subClient, '1AbCdEfGh', 'x28l', { dir: '/r/字幕', shareid: '77', uk: '88', seckey: 'sk' });
check('子目录请求正常发起', subClient.calls === 1);
check('子目录文件正确', r4.files.length === 1 && r4.files[0].name === 'a.srt');

// 5) 子目录第二次：命中子目录缓存
const r5 = await fetchShareList(subClient, '1AbCdEfGh', 'x28l', { dir: '/r/字幕', shareid: '77', uk: '88', seckey: 'sk' });
check('子目录缓存命中', subClient.calls === 1 && r5.files[0].name === 'a.srt');

// 6) 缓存返回的是副本：修改不影响后续读取
r5.files[0].name = 'tampered';
const r6 = await fetchShareList(subClient, '1AbCdEfGh', 'x28l', { dir: '/r/字幕', shareid: '77', uk: '88', seckey: 'sk' });
check('缓存返回副本，篡改不传播', r6.files[0].name === 'a.srt', r6.files[0].name);

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
