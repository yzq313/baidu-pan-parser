#!/usr/bin/env node
/**
 * 自动发布 GitHub Release
 * 触发时机：deploy.mjs 部署成功后自动调用
 * 逻辑：
 *   1. 读取当前 package.json 版本
 *   2. 检查该版本 tag 是否已存在，存在则跳过
 *   3. 创建 tag 并推送
 *   4. 发布 GitHub Release
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const rootDir = join(__dirname, '..');

// 读取 package.json
function getPackageJson() {
  const pkgPath = join(rootDir, 'package.json');
  return JSON.parse(readFileSync(pkgPath, 'utf8'));
}

// 生成 Release Notes（根据最近提交）
function generateReleaseNotes(version) {
  try {
    // 获取自上一个 tag 以来的提交
    const log = execSync('git log --oneline --no-merges', {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    
    if (!log) return `版本 ${version} 发布`;
    
    // 按提交类型分组
    const lines = log.split('\n');
    const features = [];
    const fixes = [];
    const others = [];
    
    for (const line of lines) {
      const lower = line.toLowerCase();
      if (lower.includes('feat:') || lower.includes('新增')) {
        features.push(line);
      } else if (lower.includes('fix:') || lower.includes('修复') || lower.includes('bug')) {
        fixes.push(line);
      } else {
        others.push(line);
      }
    }
    
    let notes = `**版本 ${version}**\n\n`;
    
    if (features.length) {
      notes += '### 新增功能\n';
      for (const f of features) {
        const msg = f.split(' ').slice(1).join(' ');
        notes += `- ${msg}\n`;
      }
      notes += '\n';
    }
    
    if (fixes.length) {
      notes += '### 修复与优化\n';
      for (const f of fixes) {
        const msg = f.split(' ').slice(1).join(' ');
        notes += `- ${msg}\n`;
      }
      notes += '\n';
    }
    
    if (others.length) {
      notes += '### 其他更新\n';
      for (const f of others) {
        notes += `- ${f}\n`;
      }
      notes += '\n';
    }
    
    notes += `\n提交历史：https://github.com/yzq313/baidu-pan-parser/commits/main`;
    
    return notes.trim();
  } catch (err) {
    console.warn('生成 release notes 失败：', err.message);
    return `版本 ${version} 发布`;
  }
}

// 主流程
async function main() {
  console.log('🚀 开始自动发布 GitHub Release...\n');
  
  const pkg = getPackageJson();
  const version = pkg.version;
  console.log(`📦 当前版本：v${version}`);
  
  // 检查 tag 是否已存在
  try {
    execSync(`git rev-parse v${version}`, {
      cwd: rootDir,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    console.log(`⚠️  Tag v${version} 已存在，跳过发布`);
    return;
  } catch (err) {
    // tag 不存在，继续
    console.log(`✨ 创建新版本 tag...`);
  }
  
  // 创建 tag
  try {
    const notes = generateReleaseNotes(version);
    execSync(`git tag -a v${version} -m "${notes.replace(/"/g, '\\"')}"`, {
      cwd: rootDir,
      stdio: 'inherit',
    });
    console.log(`✅ Tag v${version} 创建成功`);
  } catch (err) {
    console.error('❌ Tag 创建失败：', err.message);
    process.exit(1);
  }
  
  // 推送 tag
  try {
    console.log('\n📤 推送 tag 到 GitHub...');
    execSync(`git push origin v${version}`, {
      cwd: rootDir,
      stdio: 'inherit',
    });
    console.log('✅ Tag 已推送');
  } catch (err) {
    console.error('❌ Tag 推送失败：', err.message);
    process.exit(1);
  }
  
  // 发布 Release
  try {
    console.log('\n📝 发布 GitHub Release...');
    const notes = generateReleaseNotes(version);
    
    // 检查 release 是否已存在
    try {
      execSync(`gh release view v${version}`, {
        cwd: rootDir,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      console.log(`ℹ️  Release v${version} 已存在`);
      return;
    } catch (e) {
      // 不存在，继续创建
    }
    
    execSync(
      `gh release create v${version} --title "v${version} - Node.js 百度网盘解析站" --notes "${notes.replace(/"/g, '\\"')}"`,
      { cwd: rootDir, stdio: 'inherit' }
    );
    console.log('✅ Release 发布成功');
  } catch (err) {
    console.error('❌ Release 发布失败：', err.message);
    process.exit(1);
  }
  
  console.log('\n🎉 自动发布完成！');
  console.log(`🔗 查看：https://github.com/yzq313/baidu-pan-parser/releases/tag/v${version}`);
}

main().catch((err) => {
  console.error('❌ 自动发布异常：', err);
  process.exit(1);
});
