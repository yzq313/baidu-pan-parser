/**
 * 分享链接提取单元测试
 * 运行: node test/parse-input.test.js
 */
import { parseShareInput } from '../server/baidu/parser.js';

const cases = [
  ['https://pan.baidu.com/s/1AbCdEfGh', '1AbCdEfGh', ''],
  ['https://pan.baidu.com/s/1AbCdEfGh?pwd=a1b2', '1AbCdEfGh', 'a1b2'],
  ['https://pan.baidu.com/share/init?surl=AbCdEfGh', '1AbCdEfGh', ''],
  ['https://pan.baidu.com/share/link?shareid=1&uk=2&surl=AbCdEfGh', '1AbCdEfGh', ''],
  ['https://pan.baidu.com/s/1AbCdEfGh?pwd=xyz9&other=1', '1AbCdEfGh', 'xyz9'],
  ['1AbCdEfGh', '1AbCdEfGh', ''],
  ['AbCdEfGh', '1AbCdEfGh', ''],
  ['  https://pan.baidu.com/s/1abcDEF123  ', '1abcDEF123', ''],
  ['https://pan.baidu.com/s/1AbCdEfGh#anchor', '1AbCdEfGh', ''],
];

let pass = 0;
let fail = 0;

for (const [input, expectSurl, expectPwd] of cases) {
  try {
    const r = parseShareInput(input);
    if (r.surl === expectSurl && r.password === expectPwd) {
      pass++;
      console.log(`  PASS  ${JSON.stringify(input)} -> surl=${r.surl} pwd=${r.password || '-'}`);
    } else {
      fail++;
      console.log(`  FAIL  ${JSON.stringify(input)} -> got surl=${r.surl} pwd=${r.password}, want surl=${expectSurl} pwd=${expectPwd}`);
    }
  } catch (e) {
    fail++;
    console.log(`  FAIL  ${JSON.stringify(input)} -> 抛错: ${e.message}`);
  }
}

// 非法输入应抛错
const badCases = ['', '   ', 'hello world!!', 'https://example.com/nope'];
for (const input of badCases) {
  try {
    parseShareInput(input);
    fail++;
    console.log(`  FAIL  ${JSON.stringify(input)} -> 未抛错（应抛错）`);
  } catch {
    pass++;
    console.log(`  PASS  ${JSON.stringify(input)} -> 正确抛错`);
  }
}

// 用户端：从分享链接自动识别 ?pwd= 提取码（直接读取前端源码里的函数）
const fs = await import('node:fs');
const appSrc = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const fnStart = appSrc.indexOf('function extractPwdFromUrl');
if (fnStart < 0) {
  fail++;
  console.log('  FAIL  前端缺少 extractPwdFromUrl 函数');
} else {
  let depth = 0;
  let fnEnd = -1;
  for (let i = appSrc.indexOf('{', fnStart); i < appSrc.length; i++) {
    if (appSrc[i] === '{') depth++;
    else if (appSrc[i] === '}') {
      depth--;
      if (depth === 0) { fnEnd = i + 1; break; }
    }
  }
  const extractPwd = new Function(`${appSrc.slice(fnStart, fnEnd)}; return extractPwdFromUrl;`)();
  const pwdCases = [
    ['https://pan.baidu.com/s/1uxhUjh1fx6ncplg6qUH75A?pwd=x28l#list/path=%2F&vmode=list', 'x28l'],
    ['https://pan.baidu.com/s/1AbCdEfGh?pwd=a1b2', 'a1b2'],
    ['https://pan.baidu.com/s/1AbCdEfGh?pwd=xyz9&other=1', 'xyz9'],
    ['https://pan.baidu.com/share/init?surl=1AbCdEfGh&pwd=abcd', 'abcd'],
    ['https://pan.baidu.com/s/1abc?pwd=%61%32%62%33', 'a2b3'],
    ['https://pan.baidu.com/s/1AbCdEfGh', ''],
    ['1AbCdEfGh', ''],
  ];
  for (const [input, want] of pwdCases) {
    const got = extractPwd(input);
    if (got === want) {
      pass++;
      console.log(`  PASS  前端提取码 ${JSON.stringify(input)} -> ${JSON.stringify(got)}`);
    } else {
      fail++;
      console.log(`  FAIL  前端提取码 ${JSON.stringify(input)} -> got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
    }
  }
}

// 前端链接自动清理：识别到 pwd 后仅保留到提取码为止
{
  const appSrc = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const fnStart = appSrc.indexOf('function cleanShareUrlInput');
  let depth = 0, fnEnd = -1;
  for (let i = appSrc.indexOf('{', fnStart); i < appSrc.length; i++) {
    if (appSrc[i] === '{') depth++;
    else if (appSrc[i] === '}') { depth--; if (depth === 0) { fnEnd = i + 1; break; } }
  }
  const fnSrc = appSrc.slice(fnStart, fnEnd);
  const cleanCases = [
    ['https://pan.baidu.com/s/1uxhUjh1fx6ncplg6qUH75A?pwd=x28l#list/path=%2F&vmode=list', 'https://pan.baidu.com/s/1uxhUjh1fx6ncplg6qUH75A?pwd=x28l'],
    ['https://pan.baidu.com/s/1AbCdEfGh?pwd=a1b2&foo=bar', 'https://pan.baidu.com/s/1AbCdEfGh?pwd=a1b2'],
    ['https://pan.baidu.com/s/1AbCdEfGh?pwd=abc', 'https://pan.baidu.com/s/1AbCdEfGh?pwd=abc'],
    // 无 pwd 的链接保持原样
    ['https://pan.baidu.com/s/1AbCdEfGh#list/path=%2F', 'https://pan.baidu.com/s/1AbCdEfGh#list/path=%2F'],
    ['1AbCdEfGh', '1AbCdEfGh'],
  ];
  for (const [input, want] of cleanCases) {
    const got = new Function(`const inputEl = { value: ${JSON.stringify(input)} }; const state = {}; const $ = () => inputEl; ${fnSrc}; cleanShareUrlInput(); return inputEl.value;`)();
    if (got === want) {
      pass++;
      console.log(`  PASS  链接清理 ${JSON.stringify(input.slice(0, 44))}...`);
    } else {
      fail++;
      console.log(`  FAIL  链接清理 got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
    }
  }
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
