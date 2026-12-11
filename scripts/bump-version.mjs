#!/usr/bin/env node
/**
 * bump-version.mjs - 语义化版本管理
 * 
 * 版本号格式：MAJOR.MINOR.PATCH
 * - PATCH（第三位）：小更新、bug 修复
 * - MINOR（第二位）：较大的功能更新
 * - MAJOR（第一位）：重大架构改动
 * 
 * 用法：
 *   node scripts/bump-version.mjs patch   # 更新 PATCH
 *   node scripts/bump-version.mjs minor   # 更新 MINOR
 *   node scripts/bump-version.mjs major   # 更新 MAJOR
 *   node scripts/bump-version.mjs show    # 显示当前版本
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.join(__dirname, '..');
const pkgPath = path.join(rootDir, 'package.json');

// 读取当前版本
function readVersion() {
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
  return pkg.version;
}

// 写入新版本
function writeVersion(newVersion) {
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
  pkg.version = newVersion;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  return newVersion;
}

// 更新版本号
function bumpVersion(level) {
  const version = readVersion();
  const [major, minor, patch] = version.split('.').map(Number);
  
  let newVersion;
  switch (level) {
    case 'major':
      newVersion = `${major + 1}.0.0`;
      break;
    case 'minor':
      newVersion = `${major}.${minor + 1}.0`;
      break;
    case 'patch':
    default:
      newVersion = `${major}.${minor}.${patch + 1}`;
      break;
  }
  
  writeVersion(newVersion);
  return { old: version, new: newVersion };
}

// 主函数
const cmd = process.argv[2] || 'show';
switch (cmd) {
  case 'show':
  case 'current':
    console.log(`当前版本: v${readVersion()}`);
    break;
  
  case 'major':
  case 'minor':
  case 'patch': {
    const { old, new: newVer } = bumpVersion(cmd);
    console.log(`版本升级: v${old} → v${newVer}`);
    break;
  }
  
  default:
    console.log(`未知命令: ${cmd}`);
    console.log('用法: node scripts/bump-version.mjs [major|minor|patch|show]');
    process.exit(1);
}
