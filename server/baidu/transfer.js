/**
 * VIP 转存方案 - 生成不限速直链
 *
 * 流程：
 *  1. wxlist 获取分享文件列表 —— 直接复用 parser.fetchShareList（与普通解析完全一致的
 *     请求格式：POST 表单 + shorturl + netdisk UA + channel/clienttype 参数 + mis_105 重试）
 *  2. share/transfer 把分享文件转存到会员账号网盘（网页端同款表单格式）
 *  3. pcs/file?method=locatedownload 用转存后文件的 fs_id 换取账号网盘直链
 *
 * 为什么转存后直链不限速：分享直链走分享通道，普通账号有限速；
 * 转存后文件属于会员账号自身网盘，pcs/file 返回的 dlink
 * 由账号会员等级决定速度 —— SVIP 全速。
 *
 * 兼容导出：getUnlimitedDownloadLink / getUnlimitedDownloadLinksBatch /
 *           transferAndGetLinks / cleanupTransferredFiles（旧调用方仍在使用）
 */

import qs from 'qs';
import {
  APP_ID,
  BaiduError,
  PAN_HOST,
  UA_BROWSER,
  createClient,
  readJson,
} from './client.js';
import { parseShareInput, fetchShareList, errnoToHttp, decodeSeKeyMulti } from './parser.js';

/** 转存目标目录（网页端「保存到我的网盘」默认路径） */
const TRANSFER_PATH = '/我的资源';

/**
 * 第一步：获取分享文件列表（复用普通解析的 wxlist，含缓存与 mis_105 重试）
 * @returns {{ files: Array, shareid: string, uk: string, seckey: string, surl: string }}
 */
export async function fetchShareForTransfer(cookie, urlOrCode, password = '', opts = {}) {
  const { surl, password: urlPwd } = parseShareInput(urlOrCode);
  const pwd = (password || urlPwd || '').trim();
  const share = await fetchShareList(createClient(cookie), surl, pwd, opts);
  return { ...share, surl, password: pwd };
}

/**
 * 第二步：转存分享文件到会员账号网盘
 * 网页端「保存到我的网盘」使用 share/transfer?from=0 接口，表单字段：
 *   shareid / from / seckey(提取码) / uk / fid_list / path
 * @param {string} cookie 会员账号 Cookie
 * @param {{shareid: string, uk: string, seckey: string, surl: string}} share fetchShareForTransfer 结果
 * @param {Array<{fsId: string}>} files 待转存文件（fetchShareList 的 files）
 * @returns {{ ok: boolean, transferred: Array<{fsId, path, fromFsId}>, message: string }}
 */
export async function transferFiles(cookie, share, files) {
  const client = createClient(cookie);
  const fidList = files.map((f) => String(f.fsId));

  const body = qs.stringify({
    shareid: share.shareid,
    from: 0,
    seckey: decodeSeKeyMulti(share.seckey || ''),
    uk: share.uk,
    fid_list: JSON.stringify(fidList),
    path: TRANSFER_PATH,
  });

  const response = await client.post(
    `${PAN_HOST}/share/transfer?from=0&app_id=${APP_ID}&web=1&channel=chunlei&clienttype=0`,
    body,
    {
      headers: {
        'User-Agent': UA_BROWSER,
        Referer: `${PAN_HOST}/s/${share.surl.replace(/^1/, '')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'X-Requested-With': 'XMLHttpRequest',
        'Cache-Control': 'no-cache',
      },
    },
  );

  const data = await readJson(response, '转存分享文件');
  if (data.errno !== undefined && data.errno !== 0) {
    const map = {
      12: '网盘容量不足，无法转存',
      '-70': '部分文件转存失败（可能包含违规文件或权限不足）',
      105: '转存请求错误，分享信息可能已变化，请重试',
      '-9': '提取码错误',
      '-6': '身份验证失败，Cookie 可能已失效',
      '-130': '账号触发安全验证（mis_105），请在浏览器完成验证后更新 Cookie',
    };
    throw new BaiduError(map[data.errno] || `转存失败（errno=${data.errno}）`, {
      errno: data.errno,
      code: 'TRANSFER_FAILED',
      status: errnoToHttp(data.errno),
    });
  }

  // 成功响应：{ errno: 0, info: [{ to_fs_id, path, from_fs_id }], taskid }
  const info = data.info || data.extra?.list || [];
  const transferred = info.map((it) => ({
    fsId: String(it.to_fs_id ?? it.fs_id ?? ''),
    path: it.path || '',
    fromFsId: String(it.from_fs_id ?? ''),
  })).filter((t) => t.fsId);

  if (!transferred.length) {
    throw new BaiduError('转存成功但未返回转存后文件信息，无法生成直链', {
      code: 'TRANSFER_EMPTY',
      status: 502,
    });
  }
  return { ok: true, transferred, message: `转存 ${transferred.length} 个文件成功` };
}

/**
 * 第三步：用转存后文件的 fs_id 生成直链（pcs/file?method=locatedownload）
 * 转存后文件在账号自己的网盘里，直接走网盘直链接口，会员账号全速。
 * @returns {{ ok: boolean, dlink: string, urls?: Array, message: string }}
 */
export async function getOwnedFileDlink(cookie, fsId) {
  const client = createClient(cookie);
  try {
    const res = await client.get(`${PAN_HOST}/api/pcs/file`, {
      params: {
        method: 'locatedownload',
        app_id: APP_ID,
        fs_id: fsId,
        clienttype: 0,
        web: 1,
      },
      headers: {
        'User-Agent': UA_BROWSER,
        Referer: `${PAN_HOST}/disk/main`,
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'X-Requested-With': 'XMLHttpRequest',
        'Cache-Control': 'no-cache',
      },
    });
    const data = await readJson(res, '获取网盘直链');
    if (data.errno !== undefined && data.errno !== 0) {
      const map = {
        '-6': '身份验证失败，Cookie 可能已失效',
        111: '直链已过期，请重新获取',
        112: '直链已过期，请重新获取',
        116: '链接已失效，文件可能被移动或删除',
        118: '文件已被删除',
        119: '文件不存在',
      };
      throw new BaiduError(map[data.errno] || `获取网盘直链失败（errno=${data.errno}）`, {
        errno: data.errno,
        code: 'DLINK_FAILED',
        status: errnoToHttp(data.errno),
      });
    }
    const urls = data.urls || [];
    const dlink = urls[0]?.url || data.dlink || '';
    if (!dlink) {
      throw new BaiduError('百度未返回直链', { code: 'DLINK_MISSING', status: 502 });
    }
    return { ok: true, dlink, urls, message: '获取会员直链成功' };
  } catch (err) {
    if (err instanceof BaiduError) throw err;
    throw new BaiduError(`获取直链异常：${err.message}`, { code: 'DLINK_ERROR', status: 502 });
  }
}

/**
 * VIP 完整链路：wxlist -> transfer -> dlink
 * @param {string} cookie 会员账号 Cookie
 * @param {string} urlOrCode 分享链接或分享码
 * @param {string} password 提取码
 * @param {object} opts { fsIds?: string[] 只转存指定文件；shareCtx?: object 子目录上下文 }
 * @returns {{ surl: string, results: Array<{fsId, toFsId, name, size, ok, dlink, message}>, transferred: Array }}
 */
export async function transferAndGetLinks(cookie, urlOrCode, password = '', opts = {}) {
  // 1. 获取分享文件列表（复用普通解析格式）
  const share = await fetchShareForTransfer(cookie, urlOrCode, password, opts.shareCtx || {});
  let targets = share.files.filter((f) => !f.isDir);
  if (opts.fsIds?.length) {
    const want = new Set(opts.fsIds.map(String));
    targets = targets.filter((f) => want.has(f.fsId));
  }
  if (!targets.length) {
    throw new BaiduError('分享中没有可转存的文件', { code: 'NO_FILES', status: 404 });
  }

  // 2. 转存到会员网盘
  const transfer = await transferFiles(cookie, share, targets);

  // 3. 逐个生成直链（转存后文件属于账号自己，pcs/file 接口）
  const results = [];
  for (let i = 0; i < transfer.transferred.length; i++) {
    const t = transfer.transferred[i];
    const src = targets[Math.min(i, targets.length - 1)];
    const base = {
      fsId: src?.fsId || t.fromFsId || '',
      toFsId: t.fsId,
      name: src?.name || t.path?.split('/').pop() || 'file',
      size: src?.size || 0,
    };
    try {
      const link = await getOwnedFileDlink(cookie, t.fsId);
      results.push({ ...base, ok: true, dlink: link.dlink, message: '不限速直链生成成功' });
    } catch (err) {
      results.push({ ...base, ok: false, dlink: '', message: err.message });
    }
  }

  return { surl: share.surl, results, transferred: transfer.transferred };
}

/**
 * 清理转存到会员网盘的文件（后台定时任务 / cleanup 脚本调用）
 * @param {string} cookie 会员账号 Cookie
 * @param {Array<string>} fsIds 转存后文件的 fs_id 列表
 * @returns {number} 成功删除的个数
 */
export async function deleteTransferredFiles(cookie, fsIds = []) {
  if (!fsIds.length) return 0;
  const client = createClient(cookie);
  const body = qs.stringify({
    filelist: JSON.stringify(fsIds.map(String)),
  });
  const res = await client.post(
    `${PAN_HOST}/api/filemanager?opera=delete&app_id=${APP_ID}&web=1&channel=chunlei&clienttype=0`,
    body,
    {
      headers: {
        'User-Agent': UA_BROWSER,
        Referer: `${PAN_HOST}/disk/main`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'X-Requested-With': 'XMLHttpRequest',
        'Cache-Control': 'no-cache',
      },
    },
  );
  const data = await readJson(res, '删除转存文件');
  if (data.errno !== 0) {
    throw new BaiduError(`删除转存文件失败（errno=${data.errno}）`, {
      errno: data.errno,
      code: 'CLEANUP_FAILED',
      status: 400,
    });
  }
  return fsIds.length;
}

/* ---------------- 旧接口兼容层（/api/parse/vip 路由仍在使用） ---------------- */

/** 兼容旧导出：transferShare —— 返回结构与旧调用方一致 */
export async function transferShare(cookie, urlOrCode, password = '') {
  const share = await fetchShareForTransfer(cookie, urlOrCode, password);
  const files = share.files.filter((f) => !f.isDir);
  if (!files.length) {
    throw new BaiduError('分享中没有文件', { code: 'NO_FILES', status: 404 });
  }
  const transfer = await transferFiles(cookie, share, files);
  return {
    ok: true,
    surl: share.surl,
    shareid: share.shareid,
    uk: share.uk,
    sourceFiles: files.map((f) => ({ name: f.name, size: f.size, fsId: f.fsId })),
    transferredFiles: transfer.transferred.map((t) => ({
      fs_id: t.fsId,
      filename: t.path?.split('/').pop() || '',
      size: 0,
    })),
    message: transfer.message,
  };
}

/** 兼容旧导出：批量获取不限速直链（逐个调 pcs/file） */
export async function getUnlimitedDownloadLinksBatch(cookie, fsIds = []) {
  const results = [];
  for (const fsId of fsIds) {
    try {
      const link = await getOwnedFileDlink(cookie, fsId);
      results.push({ fsId: String(fsId), ok: !!link.dlink, dlink: link.dlink, message: link.message });
    } catch (err) {
      results.push({ fsId: String(fsId), ok: false, dlink: '', message: err.message });
    }
  }
  return results;
}

/** 兼容旧导出：单个不限速直链 */
export async function getUnlimitedDownloadLink(cookie, fsId) {
  const link = await getOwnedFileDlink(cookie, fsId);
  return { ok: link.ok, dlink: link.dlink, urls: link.urls, message: link.message };
}
