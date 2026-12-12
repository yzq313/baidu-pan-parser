/**
 * 百度网盘分享链接解析核心
 *
 * 流程：
 *   1) 提取分享码 surl（/s/1xxxx 与 /share/init?surl=xxxx 两种形式）
 *   2) POST /share/wxlist        -> 文件列表 + seckey + shareid + uk
 *   3) GET  /share/tplconfig     -> sign + timestamp（约 5 分钟有效）
 *   4) POST /api/sharedownload   -> dlink 直链（约 8 小时有效）
 */
import qs from 'qs';
import {
  APP_ID,
  BaiduError,
  PAN_HOST,
  UA_BROWSER,
  UA_PAN,
  UA_SIGN,
  createClient,
  describeErrno,
  readJson,
} from './client.js';

/**
 * 从用户输入中解析分享链接信息
 * 支持：
 *   https://pan.baidu.com/s/1AbCdEfGh
 *   https://pan.baidu.com/s/1AbCdEfGh?pwd=1234
 *   https://pan.baidu.com/share/init?surl=AbCdEfGh
 *   https://pan.baidu.com/share/link?shareid=..&uk=..&surl=AbCdEfGh
 *   纯分享码 "1AbCdEfGh"
 */
export function parseShareInput(input) {
  if (!input || typeof input !== 'string') {
    throw new BaiduError('请输入分享链接或分享码', { code: 'INVALID_INPUT', status: 400 });
  }
  const raw = input.trim();
  if (!raw) {
    throw new BaiduError('请输入分享链接或分享码', { code: 'INVALID_INPUT', status: 400 });
  }

  let surl = '';
  let password = '';
  let pwdFromUrl = '';

  // 从 URL 中取 pwd 参数
  try {
    const u = new URL(raw.includes('://') ? raw : `https://pan.baidu.com/${raw.startsWith('/') ? '' : '/'}${raw}`);
    pwdFromUrl = u.searchParams.get('pwd') || '';
    const fromQuery = u.searchParams.get('surl');
    const m = u.pathname.match(/\/s\/([A-Za-z0-9_-]+)/);
    if (fromQuery) {
      surl = fromQuery;
    } else if (m && m[1]) {
      surl = m[1];
    }
  } catch {
    // 不是合法 URL，继续走纯文本分支
  }

  if (!surl) {
    // 纯分享码：允许 "1AbCdEfGh" 或 "AbCdEfGh"
    const m = raw.match(/^([A-Za-z0-9_-]{6,})$/);
    if (m) surl = m[1];
  }

  if (!surl) {
    throw new BaiduError(
      '无法识别分享码，请粘贴形如 https://pan.baidu.com/s/1xxxx 的链接',
      { code: 'INVALID_SHARE_URL', status: 400 },
    );
  }

  // 统一补齐 "1" 前缀（百度接口要求 shorturl/surl 带 1 开头）
  surl = surl.replace(/^1+/, '1');
  if (!surl.startsWith('1')) surl = '1' + surl;

  // 提取码：URL 中的 pwd 参数优先，其次用户单独输入
  password = String(pwdFromUrl || '').trim();

  return { surl, password };
}

/** base64url 变体 -> 标准 base64（百度 seckey 需要字符替换） */
function decodeSeckey(seckey) {
  if (!seckey) return '';
  return seckey.replace(/-/g, '+').replace(/~/g, '=').replace(/_/g, '/');
}

/* ---------------- wxlist 结果缓存（减少重复请求，降低风控触发） ---------------- */

/** 分享信息缓存 TTL（毫秒）：默认 10 分钟（120 秒偏短，高频查询易触风控） */
const SHARE_CACHE_TTL = Math.max(0, Number(process.env.BP_SHARE_CACHE_TTL_MS ?? 600000));
const SHARE_CACHE_MAX = 200;
const shareCache = new Map(); // key -> { value, ts }

function shareCacheKey(surl, pwd, opts) {
  return [surl, pwd, opts.dir || '', opts.shareid || '', opts.uk || ''].join('|');
}

function shareCacheGet(key) {
  if (!SHARE_CACHE_TTL) return null;
  const hit = shareCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts > SHARE_CACHE_TTL) {
    shareCache.delete(key);
    return null;
  }
  // LRU：命中后移到末尾
  shareCache.delete(key);
  shareCache.set(key, hit);
  return hit.value;
}

function shareCacheSet(key, value) {
  if (!SHARE_CACHE_TTL) return;
  if (shareCache.size >= SHARE_CACHE_MAX) {
    shareCache.delete(shareCache.keys().next().value);
  }
  shareCache.set(key, { value, ts: Date.now() });
}

/** 提取码（seckey）可能需要多次 urldecode */
export function decodeSeKeyMulti(seckey) {
  let s = decodeSeckey(seckey);
  for (let i = 0; i < 3; i++) {
    try {
      const next = decodeURIComponent(s);
      if (next === s) break;
      s = next;
    } catch {
      break;
    }
  }
  return s;
}

/**
 * 第一步：获取分享文件列表
 * @param {object} opts 子目录浏览上下文：{ dir, shareid, uk, seckey }
 *   - 根目录：不传，走 root=1
 *   - 子目录：传 dir（完整路径）及首次根目录请求返回的 shareid/uk/seckey
 * @returns {{files:Array, seckey:string, shareid:string, uk:string, dir:string, shorturl:string}}
 */
export async function fetchShareList(client, surl, password, opts = {}) {
  const { dir = '', shareid = '', uk = '', seckey = '' } = opts;

  // 命中缓存直接返回（同一分享+目录短时间内不重复打百度接口）
  const cacheKey = shareCacheKey(surl, password, opts);
  const cached = shareCacheGet(cacheKey);
  if (cached) return { ...cached, files: cached.files.map((f) => ({ ...f })) };

  const body = qs.stringify({
    shorturl: surl,
    dir,
    root: dir ? 0 : 1,
    pwd: password || '',
    ...(dir ? { seckey, shareid, uk } : {}),
    page: 1,
    num: 1000,
    order: 'time',
    desc: 1,
    web: 1,
  });

  // mis_105 风控是间歇性的，先间隔重试一次再判失败
  let payload = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 1500));
    const response = await client.post(
      `${PAN_HOST}/share/wxlist?channel=weixin&version=2.2.2&clienttype=25&web=1`,
      body,
      {
        headers: {
          'User-Agent': UA_PAN,
          Referer: `${PAN_HOST}/disk/home`,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          'X-Requested-With': 'XMLHttpRequest',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
        },
      },
    );
    payload = await readJson(response, '获取分享文件列表');
    if (!(payload.errno === -130 && payload.errtype === 'mis_105')) break;
  }
  if (payload.errno !== undefined && payload.errno !== 0) {
    let message = describeErrno(payload.errno);
    // mis_105：账号被百度风控，需要浏览器完成安全验证后重新获取 Cookie
    if (payload.errno === -130 && payload.errtype === 'mis_105') {
      message = '百度账号触发安全验证（mis_105），分享接口临时不可用。请在浏览器登录 pan.baidu.com 完成验证，再更新后台 Cookie';
    }
    throw new BaiduError(message, {
      errno: payload.errno,
      code: 'SHARE_LIST_FAILED',
      status: errnoToHttp(payload.errno),
    });
  }

  // 百度 wxlist 的成功响应把业务数据放在 data 字段内：
  // { errno: 0, data: { list, seckey, shareid, uk, title, fileNums } }
  // 少数旧版本直接把字段放在顶层，这里两种都兼容。
  // 子目录请求的响应可能不回带 shareid/uk/seckey，此时沿用请求时传入的上下文。
  const data = (payload.data && typeof payload.data === 'object') ? payload.data : payload;
  const list = data.list || payload.list || [];
  const result = {
    files: normalizeFiles(list),
    seckey: data.seckey || payload.seckey || seckey || '',
    shareid: String(data.shareid ?? payload.shareid ?? shareid ?? ''),
    uk: String(data.uk ?? payload.uk ?? uk ?? ''),
    dir,
    surl,
  };
  shareCacheSet(cacheKey, result);
  return result;
}

/** 统一文件条目字段 */
function normalizeFiles(list) {
  return (Array.isArray(list) ? list : []).map((it) => ({
    fsId: String(it.fs_id ?? it.fsid ?? ''),
    path: it.path || '',
    name: it.server_filename || it.path?.split('/').pop() || '',
    size: Number(it.size || 0),
    isDir: it.isdir === 1 || it.isdir === '1' || !!it.dir,
    md5: it.md5 || '',
    dlink: it.dlink || '',
    category: it.category || (it.isdir === 1 ? 1 : 0),
  }));
}

/**
 * 第二步：获取限时签名 sign / timestamp
 * 成功响应与 wxlist 一样是嵌套结构 {errno:0, data:{sign, timestamp}}，
 * 少数旧版本直接放顶层，这里两种都兼容。
 * @param {object} ctx 可选 { shareid, uk }，带上可提高签名接口成功率
 */
export async function fetchSign(client, surl, ctx = {}) {
  const params = {
    surl,
    fields: 'sign,timestamp',
    channel: 'chunlei',
    web: 1,
    app_id: APP_ID,
    clienttype: 0,
  };
  if (ctx.shareid) params.shareid = ctx.shareid;
  if (ctx.uk) params.uk = ctx.uk;

  // mis_105 风控重试（与 wxlist 保持一致）
  let payload = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 1500));
    const response = await client.get(
      `${PAN_HOST}/share/tplconfig`,
      {
        params,
        headers: {
          'User-Agent': UA_SIGN,
          Referer: `${PAN_HOST}/s/${surl.replace(/^1/, '')}`,
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          'X-Requested-With': 'XMLHttpRequest',
          'Cache-Control': 'no-cache',
        },
      },
    );
    payload = await readJson(response, '获取下载签名');
    if (!(payload.errno === -130 && payload.errtype === 'mis_105')) break;
  }

  if (payload.errno !== undefined && payload.errno !== 0) {
    throw new BaiduError(describeErrno(payload.errno), {
      errno: payload.errno,
      code: 'SIGN_FAILED',
      status: errnoToHttp(payload.errno),
    });
  }

  // 兼容嵌套 data 与顶层两种结构
  const data = (payload.data && typeof payload.data === 'object') ? payload.data : payload;
  const sign = data.sign || payload.sign || '';
  const timestamp = data.timestamp || payload.timestamp || '';
  if (!sign || !timestamp) {
    throw new BaiduError('获取下载签名失败：百度未返回 sign/timestamp，可能是分享已失效或接口风控，请稍后重试', {
      code: 'SIGN_INVALID',
      status: 502,
    });
  }
  return { sign, timestamp: String(timestamp) };
}

/**
 * 第三步：换取下载直链 dlink
 * @param {string} fsId 目标文件 fs_id
 */
export async function fetchDownloadLink(client, { sign, timestamp, seckey, shareid, uk, fsId }) {
  const body = qs.stringify({
    encrypt: 0,
    extra: JSON.stringify({ sekey: decodeSeKeyMulti(seckey) }),
    fid_list: JSON.stringify([fsId]),
    primaryid: shareid,
    uk,
    product: 'share',
    type: 'nolimit',
  });

  // 单个直链请求也偶发 mis_105，简单重试一次
  let payload = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 1000));
    const response = await client.post(
      `${PAN_HOST}/api/sharedownload`,
      body,
      {
        params: {
          app_id: APP_ID,
          channel: 'chunlei',
          clienttype: 12,
          sign,
          timestamp,
          web: 1,
        },
        headers: {
          'User-Agent': UA_BROWSER,
          Referer: `${PAN_HOST}/disk/home`,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          'X-Requested-With': 'XMLHttpRequest',
          'Cache-Control': 'no-cache',
        },
      },
    );
    payload = await readJson(response, '生成下载直链');
    if (!(payload.errno === -130 && payload.errtype === 'mis_105')) break;
  }

  if (payload.errno !== undefined && payload.errno !== 0) {
    throw new BaiduError(describeErrno(payload.errno), {
      errno: payload.errno,
      code: 'SHAREDOWNLOAD_FAILED',
      status: errnoToHttp(payload.errno),
    });
  }
  const item = (payload.list || [])[0] || {};
  if (!item.dlink) {
    throw new BaiduError('生成下载直链失败：接口未返回 dlink（文件过大或账号权限不足时常见）', {
      code: 'DLINK_MISSING',
      status: 502,
    });
  }
  return { dlink: item.dlink, fsId: String(item.fs_id ?? fsId), size: Number(item.size || 0) };
}

function errnoToHttp(errno) {
  if (errno === 9019 || errno === -20 || errno === 40) return 429;
  if (errno === 3 || errno === -6 || errno === -9) return 404;
  return 400;
}

/** errno -> HTTP 状态码（供 transfer 等模块复用） */
export { errnoToHttp };

/**
 * 完整解析：列出分享文件
 * @param {string} cookie 账号 Cookie
 * @param {string} urlOrCode 分享链接或分享码
 * @param {string} password 提取码
 * @param {object} opts 子目录浏览上下文 { dir, shareid, uk, seckey }
 */
export async function resolveShare(cookie, urlOrCode, password, opts = {}) {
  const { surl, password: urlPwd } = parseShareInput(urlOrCode);
  const pwd = (password || urlPwd || '').trim();
  const { uaType = 'browser', ...restOpts } = opts;
  const client = createClient(cookie, { uaType });

  const share = await fetchShareList(client, surl, pwd, restOpts);
  return { ...share, password: pwd, surl };
}

/**
 * 为指定文件生成直链
 * @param {object} hooks 可选钩子
 * @param {(file:object)=>void} hooks.validateFile 生成直链前校验文件（抛错即中止），用于卡密大小限制
 * @param {object} ctx 子目录浏览上下文 { dir, shareid, uk, seckey }，文件在子目录时必传
 */
export async function createDirectLink(cookie, urlOrCode, password, fsId, hooks = {}, ctx = {}) {
  const { surl, password: urlPwd } = parseShareInput(urlOrCode);
  const pwd = (password || urlPwd || '').trim();
  const { uaType = 'browser', ...restCtx } = ctx;
  const client = createClient(cookie, { uaType });

  const share = await fetchShareList(client, surl, pwd, restCtx);
  const target = fsId
    ? share.files.find((f) => f.fsId === String(fsId))
    : share.files.find((f) => !f.isDir) || share.files[0];

  if (!target) {
    throw new BaiduError('未找到目标文件，可能文件已被删除或分享已失效', {
      code: 'FILE_NOT_FOUND',
      status: 404,
    });
  }

  // 卡密等业务校验：在请求百度签名接口之前执行，避免浪费请求
  if (typeof hooks.validateFile === 'function') {
    hooks.validateFile(target);
  }

  const { sign, timestamp } = await fetchSign(client, surl, { shareid: share.shareid, uk: share.uk });
  const link = await fetchDownloadLink(client, {
    sign,
    timestamp,
    seckey: share.seckey,
    shareid: share.shareid,
    uk: share.uk,
    fsId: target.fsId,
  });

  return {
    file: target,
    dlink: link.dlink,
    size: link.size || target.size,
    surl,
    password: pwd,
  };
}

/**
 * 批量为多个文件生成直链：只请求一次 wxlist + 一次 tplconfig，
 * 再逐个 sharedownload，避免每个文件重复拉文件列表与签名（减少风控触发）。
 * @param {string[]} fsIds 目标文件 fs_id 列表
 * @param {object} hooks { validateFile(file) } 逐文件校验（如卡密大小限制）
 * @param {object} ctx 子目录上下文 { dir, shareid, uk, seckey }
 * @returns {{surl, password, results: Array<{fsId, ok, name?, size?, dlink?, message?}>}}
 */
export async function createDirectLinksBatch(cookie, urlOrCode, password, fsIds, hooks = {}, ctx = {}) {
  const { surl, password: urlPwd } = parseShareInput(urlOrCode);
  const pwd = (password || urlPwd || '').trim();
  const { uaType = 'browser', ...restCtx } = ctx;
  const client = createClient(cookie, { uaType });

  const share = await fetchShareList(client, surl, pwd, restCtx);
  const { sign, timestamp } = await fetchSign(client, surl, { shareid: share.shareid, uk: share.uk });

  const results = [];
  for (const fsId of fsIds.map(String)) {
    const target = share.files.find((f) => f.fsId === fsId);
    if (!target) {
      results.push({ fsId, ok: false, message: '文件不在当前目录中' });
      continue;
    }
    if (target.isDir) {
      results.push({ fsId, ok: false, name: target.name, message: '文件夹不支持直链' });
      continue;
    }
    try {
      if (typeof hooks.validateFile === 'function') hooks.validateFile(target);
      const link = await fetchDownloadLink(client, {
        sign,
        timestamp,
        seckey: share.seckey,
        shareid: share.shareid,
        uk: share.uk,
        fsId: target.fsId,
      });
      results.push({
        fsId,
        ok: true,
        name: target.name,
        size: link.size || target.size,
        dlink: link.dlink,
      });
    } catch (err) {
      results.push({ fsId, ok: false, name: target.name, message: err.message });
    }
  }

  return { surl, password: pwd, results };
}
