#!/usr/bin/env node
/**
 * release.mjs - 快速发布脚本
 * 
 * 用法：
 *   node scripts/release.mjs patch "修复: xxxx bug"
 *   node scripts/release.mjs minor "新增: xxxx 功能"
 *   node scripts/release.mjs major "重构: xxxx 架构"
 */

import { exec } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const execAsync = promisify(exec);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.join(__dirname, '..');
const pkgPath = path.join(rootDir, 'package.json');

async function run(cmd) {
  try {
    const { stdout, stderr } = await execAsync(cmd, { cwd: rootDir });
    if (stderr) console.error('stderr:', stderr);
    return stdout.trim();
  } catch (err) {
    console.error(`命令失败: ${cmd}`);
    console.error(err.message);
    process.exit(1);
  }
}

async function main() {
  const level = process.argv[2];
  const message = process.argv[3] || '';
  
  if (!['patch', 'minor', 'major'].includes(level)) {
    console.error('用法: node scripts/release.mjs <patch|minor|major> [description]');
    process.exit(1);
  }
  
  // 1. 检查 git 状态
  const status = await run('git status --porcelain');
  if (status) {
    console.error('❌ 工作目录有未提交的改动，请先提交');
    process.exit(1);
  }
  
  // 2. 更新版本
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
  const [major, minor, patch] = pkg.version.split('.').map(Number);
  
  let newVersion;
  switch (level) {
    case 'major':
      newVersion = `${major + 1}.0.0`;
      break;
    case 'minor':
      newVersion = `${major}.${minor + 1}.0`;
      break;
    case 'patch':
      newVersion = `${major}.${minor}.${patch + 1}`;
      break;
  }
  
  pkg.version = newVersion;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  
  console.log(`✓ 版本已更新: v${pkg.version}`);
  
  // 3. 提交版本更新
  await run('git add package.json');
  await run(`git commit -m "chore: bump version to v${newVersion}"`);
  
  // 4. 创建 tag
  const tagMsg = message ? `v${newVersion} - ${message}` : `v${newVersion}`;
  await run(`git tag -a v${newVersion} -m "${tagMsg}"`);
  console.log(`✓ Tag 已创建: v${newVersion}`);
  
  // 5. 推送
  await run('git push origin main --tags');
  console.log(`✓ 已推送到 GitHub`);
  
  // 6. 创建 GitHub release
  await run(`gh release create v${newVersion} --title "v${newVersion}" --notes "${tagMsg}"`);
  console.log(`✓ GitHub Release 已发布: v${newVersion}`);
  console.log(`\n发行版链接: https://github.com/yzq313/baidu-pan-parser/releases/tag/v${newVersion}`);
}

main().catch(err => {
  console.error('发布失败:', err.message);
  process.exit(1);
});
