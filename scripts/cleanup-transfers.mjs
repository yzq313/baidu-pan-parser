/**
 * 清理 VIP 转存的文件（转存后超过 24 小时）
 * 使用场景：避免会员账号网盘堆积大量转存文件
 */

import { db } from '../server/db.js';
import { getAccountCookie } from '../server/db.js';
import { createClient, PAN_HOST } from '../server/baidu/client.js';
import { describeErrno } from '../server/baidu/client.js';

const CLEANUP_AFTER_HOURS = 24; // 转存后多少小时清理

/** 清理单个转存文件 */
async function cleanupFile(accountId, targetFsId) {
  try {
    const row = db.prepare(`SELECT cookie FROM accounts WHERE id = ?`).get(accountId);
    if (!row) {
      return { success: false, error: '账号不存在' };
    }

    const client = createClient(row.cookie, { throttle: false, proxy: true });
    const res = await client.post(`${PAN_HOST}/api/filemanager`, {
      opera: 'delete',
      filelist: JSON.stringify([targetFsId]),
    });

    if (res.data?.errno === 0) {
      return { success: true };
    }
    return { success: false, error: `百度返回错误: ${describeErrno(res.data?.errno)}` };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/** 主清理流程 */
async function main() {
  console.log(`=== 开始清理 VIP 转存文件 ===`);
  console.log(`清理规则：转存后 ${CLEANUP_AFTER_HOURS} 小时`);

  // 获取待清理的日志
  const cutoffTime = new Date(Date.now() - CLEANUP_AFTER_HOURS * 3600000).toISOString();
  const logs = db.prepare(`
    SELECT tl.*, a.name as account_name
    FROM transfer_logs tl
    LEFT JOIN accounts a ON tl.account_id = a.id
    WHERE tl.status = 'completed' 
      AND tl.target_fs_id != ''
      AND tl.cleaned_at = ''
      AND tl.created_at < ?
    LIMIT 50
  `).all(cutoffTime);

  console.log(`找到 ${logs.length} 条待清理记录`);

  let successCount = 0;
  let failCount = 0;

  for (const log of logs) {
    console.log(`清理 [${log.account_name}] fs_id=${log.target_fs_id}...`);
    const result = await cleanupFile(log.account_id, log.target_fs_id);

    if (result.success) {
      db.prepare(`UPDATE transfer_logs SET cleaned_at = datetime('now','localtime') WHERE id = ?`).run(log.id);
      console.log(`  ✓ 成功`);
      successCount++;
    } else {
      console.log(`  ✗ 失败: ${result.error}`);
      failCount++;
    }
  }

  console.log(`\n清理完成: 成功 ${successCount}，失败 ${failCount}`);
}

// 导出供定时任务调用
export { main, cleanupFile };

// 如果直接运行此脚本
if (process.argv[1].endsWith('cleanup-transfers.mjs')) {
  main().catch(console.error).finally(() => db.close());
}
