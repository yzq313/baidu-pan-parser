/**
 * VIP 转存方案 - 生成不限速直链
 * 流程：share/transfer（转存分享到网盘）-> pcs/file?method=locatedownload（获取不限速直链）
 */

import axios from 'axios';
import { BaiduError, createClient, PAN_HOST } from './client.js';
import { parseShareInput } from './parser.js';

/** 转存分享文件到 VIP 账号的网盘，获取 fs_id */
export async function transferShare(vipCookie, urlOrCode, password = '') {
  const { surl, password: urlPwd } = parseShareInput(urlOrCode);
  const pwd = (password || urlPwd || '').trim();

  const client = createClient(vipCookie, { throttle: true, proxy: true });

  try {
    // 先通过 wxlist 校验分享码和密码，获取文件列表（同时验证提取码）
    const listRes = await client.get(`${PAN_HOST}/share/wxlist`, {
      params: {
        sk: surl,
        pwd,
        limit: 1,
        order: 'name',
        desc: 0,
        showempty: 0,
        web: 1,
      },
    });

    if (listRes.status !== 200) throw new BaiduError('wxlist 请求失败', { errno: -1, status: listRes.status });
    const listData = listRes.data || {};
    if (listData.errno && listData.errno !== 0) {
      throw new BaiduError(`获取分享列表失败：${describeErrno(listData.errno)}`, {
        errno: listData.errno,
      });
    }

    // 获取分享的 shareid 和 uk（后续 transfer 需要）
    const shareList = listData.list || [];
    if (!shareList.length) {
      throw new BaiduError('分享中没有文件');
    }

    const firstFile = shareList[0];
    const shareid = listData.share_id || '';
    const uk = listData.uk || '';

    if (!shareid || !uk) {
      throw new BaiduError('无法解析分享信息（shareid/uk 缺失）');
    }

    // 2. 转存分享：share/transfer
    const transferRes = await client.post(`${PAN_HOST}/share/transfer`, {
      shareid,
      uk,
      fs_ids: JSON.stringify(shareList.map((f) => f.fs_id)),
      pwd,
    });

    if (transferRes.status !== 200) {
      throw new BaiduError('转存请求失败', { errno: -1, status: transferRes.status });
    }

    const transferData = transferRes.data || {};
    if (transferData.errno && transferData.errno !== 0) {
      throw new BaiduError(`转存失败：${describeErrno(transferData.errno)}`, {
        errno: transferData.errno,
      });
    }

    // 返回转存结果：转存后的 fs_id 列表
    return {
      ok: true,
      surl, // 分享码
      shareid,
      uk,
      sourceFiles: shareList.map((f) => ({
        name: f.server_filename || f.filename,
        size: f.size,
        fsId: f.fs_id,
      })),
      transferredFiles: transferData.extra?.list || [],
      message: `转存 ${shareList.length} 个文件成功`,
    };
  } catch (err) {
    if (err instanceof BaiduError) throw err;
    throw new BaiduError(`转存异常：${err.message}`, { errno: -1, code: 'TRANSFER_ERROR' });
  }
}

/** 获取转存后文件的不限速直链（VIP 专属接口） */
export async function getUnlimitedDownloadLink(vipCookie, fsId) {
  const client = createClient(vipCookie, { throttle: true, proxy: true });

  try {
    // 方案 1: 使用 pcs/file?method=locatedownload（推荐，直接获取下载地址）
    const res = await client.post(`${PAN_HOST}/api/pcs/file`, null, {
      params: {
        method: 'locatedownload',
        app_id: 250528,
        fs_id: fsId,
      },
    });

    if (res.status !== 200) {
      throw new BaiduError('获取直链失败', { errno: -1, status: res.status });
    }

    const data = res.data || {};
    if (data.errno && data.errno !== 0) {
      throw new BaiduError(`百度返回错误：${describeErrno(data.errno)}`, {
        errno: data.errno,
      });
    }

    // locatedownload 返回多个镜像服务器的直链
    const urls = data.urls || [];
    if (!urls.length) {
      throw new BaiduError('百度未返回直链');
    }

    // 返回不限速直链（来自 pcs 服务器，支持会员高速）
    return {
      ok: true,
      dlink: urls[0].url, // 返回第一个镜像（不限速）
      urls, // 返回所有镜像
      message: '获取不限速直链成功',
    };
  } catch (err) {
    if (err instanceof BaiduError) throw err;
    
    // 降级方案：如果 locatedownload 失败，尝试 filemanager?method=download
    try {
      const fallbackRes = await client.post(`${PAN_HOST}/api/filemanager`, null, {
        params: {
          method: 'download',
          type: 'nolimit', // 要求不限速直链
          fs_id: fsId,
        },
      });

      if (fallbackRes.status === 200 && fallbackRes.data?.dlink) {
        return {
          ok: true,
          dlink: fallbackRes.data.dlink,
          message: '获取不限速直链成功（备用方案）',
        };
      }
    } catch (fallbackErr) {
      // 降级失败，继续抛出原错误
    }

    throw new BaiduError(`获取直链异常：${err.message}`, { errno: -1, code: 'DLINK_ERROR' });
  }
}

/** 批量获取不限速直链（优化版，单次请求） */
export async function getUnlimitedDownloadLinksBatch(vipCookie, fsIds = []) {
  if (!fsIds.length) return [];

  const client = createClient(vipCookie, { throttle: false, proxy: true });
  const results = [];

  try {
    // 批量请求：单次获取多个文件的直链
    const res = await client.post(`${PAN_HOST}/api/pcs/file`, {
      fs_ids: JSON.stringify(fsIds),
      method: 'download',
      type: 'nolimit',
    });

    if (res.status === 200 && res.data?.list) {
      for (const item of res.data.list) {
        results.push({
          fsId: item.fs_id,
          ok: !!item.dlink,
          dlink: item.dlink || '',
          message: item.dlink ? '获取成功' : '未获取到直链',
        });
      }
    }
  } catch (err) {
    console.warn(`批量获取直链失败，降级到逐个请求:`, err.message);
    // 降级到逐个请求
    for (const fsId of fsIds) {
      try {
        const linkResult = await getUnlimitedDownloadLink(vipCookie, fsId);
        results.push({
          fsId,
          ok: linkResult.ok,
          dlink: linkResult.dlink,
          message: linkResult.message,
        });
      } catch (itemErr) {
        results.push({
          fsId,
          ok: false,
          message: itemErr.message,
        });
      }
    }
  }

  return results;
}

/** 批量转存 + 生成直链 */
export async function transferAndGetLinks(vipCookie, urlOrCode, password = '', fsIds = []) {
  try {
    // Step 1: 转存分享
    const transferResult = await transferShare(vipCookie, urlOrCode, password);

    if (!transferResult.ok) {
      throw new BaiduError(transferResult.message || '转存失败');
    }

    // Step 2: 为转存后的文件生成直链
    const links = [];
    for (const transferred of transferResult.transferredFiles) {
      try {
        const linkResult = await getUnlimitedDownloadLink(vipCookie, transferred.fs_id);
        links.push({
          fsId: transferred.fs_id,
          name: transferred.filename,
          size: transferred.size,
          ok: linkResult.ok,
          dlink: linkResult.dlink,
          message: linkResult.message,
        });
      } catch (err) {
        links.push({
          fsId: transferred.fs_id,
          name: transferred.filename,
          size: transferred.size,
          ok: false,
          message: err.message,
        });
      }
    }

    return {
      ok: true,
      surl: parseShareInput(urlOrCode).surl,
      sourceFiles: transferResult.sourceFiles,
      results: links,
      message: `成功转存 ${transferResult.transferredFiles.length} 个文件并生成直链`,
    };
  } catch (err) {
    if (err instanceof BaiduError) throw err;
    throw new BaiduError(`批量转存异常：${err.message}`, { errno: -1, code: 'BATCH_TRANSFER_ERROR' });
  }
}

/** 从数据库清理已转存的文件（转存后 24 小时）*/
export async function cleanupTransferredFiles(db, olderThanHours = 24) {
  const cutoffTime = new Date(Date.now() - olderThanHours * 3600000).toISOString();
  const logs = db.prepare(`
    SELECT * FROM transfer_logs
    WHERE status = 'completed' AND cleaned_at = '' AND created_at < ?
  `).all(cutoffTime);

  let deletedCount = 0;
  for (const log of logs) {
    try {
      const accRow = db.prepare(`SELECT cookie FROM accounts WHERE id = ?`).get(log.account_id);
      if (!accRow) continue;

      const client = createClient(accRow.cookie, { throttle: false, proxy: true });
      const deleteRes = await client.post(`${PAN_HOST}/api/filemanager`, {
        opera: 'delete',
        filelist: JSON.stringify([log.target_fs_id]),
      });

      if (deleteRes.data?.errno === 0) {
        db.prepare(`UPDATE transfer_logs SET cleaned_at = datetime('now','localtime') WHERE id = ?`).run(log.id);
        deletedCount++;
      }
    } catch (err) {
      console.warn(`清理转存文件失败 (log_id=${log.id}):`, err.message);
    }
  }
  return deletedCount;
}

function describeErrno(errno) {
  const map = {
    0: '成功',
    2: '参数错误',
    3: '分享不存在',
    '-6': '分享已取消',
    '-9': '需要提取码',
    '-130': 'Cookie 无效',
    '-20': '触发验证码',
    9019: '账号安全验证',
    40: '请求过于频繁',
  };
  return map[errno] || `错误码 ${errno}`;
}
