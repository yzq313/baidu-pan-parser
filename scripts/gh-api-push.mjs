/**
 * 通过 gh api（Git Data API）一次性上传仓库：
 * blobs -> tree -> commit -> refs/heads/master
 * 用于 git push 通道被墙、gh api 通道可用的场景。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REPO = 'yzq313/baidu-pan-parser';

function ghApi(args, input = null) {
  const argv = ['api', ...args];
  if (input) argv.push('--input', '-');
  // stdin 传 JSON body
  return execFileSync('gh', argv, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    input: input ? JSON.stringify(input) : undefined,
  });
}

function ghApiRaw(args, input = null) {
  const argv = ['api', ...args];
  if (input) argv.push('--input', '-');
  return execFileSync('gh', argv, {
    maxBuffer: 64 * 1024 * 1024,
    input: input ? JSON.stringify(input) : undefined,
  });
}

// 1) 收集文件清单（尊重 .gitignore 的已跟踪文件）
const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
  .split('\n').map((s) => s.trim()).filter(Boolean)
  // git 默认把非 ASCII 路径转义为带引号的八进制形式，这里还原
  .map((f) => {
    const m = f.match(/^"(.*)"$/);
    if (!m) return f;
    const bytes = [];
    for (let i = 0; i < m[1].length; i++) {
      const c = m[1][i];
      if (c === '\\') {
        const oct = m[1].slice(i + 1, i + 4);
        bytes.push(parseInt(oct, 8));
        i += 3;
      } else bytes.push(m[1].charCodeAt(i));
    }
    return Buffer.from(bytes).toString('utf8');
  });
console.log(`待上传 ${files.length} 个文件`);

// 2) 逐个创建 blob（内容走 stdin，避免命令行超长）
const entries = [];
for (const f of files) {
  const content = fs.readFileSync(f).toString('base64');
  const blob = JSON.parse(ghApiRaw([
    `-X`, `POST`,
    `repos/${REPO}/git/blobs`,
  ], { content, encoding: 'base64' }));
  entries.push({ path: f.replace(/\\/g, '/'), mode: '100644', type: 'blob', sha: blob.sha });
  console.log(`  blob ${f}`);
}

// 3) 创建 tree（基于远端当前 HEAD，保证父级目录结构完整）
let baseTree = '';
try {
  const refInfo = JSON.parse(ghApiRaw([`repos/${REPO}/git/ref/heads/main`]));
  baseTree = refInfo.object.sha;
  const commitInfo = JSON.parse(ghApiRaw([`repos/${REPO}/git/commits/${baseTree}`]));
  baseTree = commitInfo.tree.sha;
} catch { /* 空仓库无 ref，忽略 */ }

const tree = JSON.parse(ghApiRaw([
  `-X`, `POST`,
  `repos/${REPO}/git/trees`,
], baseTree ? { base_tree: baseTree, tree: entries } : { tree: entries }));
console.log(`tree created: ${tree.sha}`);

// 4) 创建 commit（body 走 stdin）
const commit = JSON.parse(ghApiRaw([
  `-X`, `POST`,
  `repos/${REPO}/git/commits`,
], {
  message: 'baidu-pan-parser: 网盘解析站 v2.0\n\n- 多账号 Cookie 管理与故障自动切换（failover）\n- 卡密系统（时长/次数/永久卡）\n- 分享内文件夹逐层浏览 + 子目录直链\n- 风控缓解：请求节流、wxlist 缓存、可选代理、mis_105 重试\n- 管理后台：解析记录/日志/流量统计/批量操作',
  tree: tree.sha,
}));
console.log(`commit created: ${commit.sha}`);

// 5) 指向 main（已存在则强制更新，body 走 stdin）
try {
  ghApiRaw([`-X`, `PATCH`, `repos/${REPO}/git/refs/heads/main`],
    { sha: commit.sha, force: true });
  console.log('ref updated: refs/heads/main');
} catch {
  ghApiRaw([`-X`, `POST`, `repos/${REPO}/git/refs`],
    { ref: 'refs/heads/main', sha: commit.sha });
  console.log('ref created: refs/heads/main');
}

console.log('DONE: https://github.com/' + REPO);
