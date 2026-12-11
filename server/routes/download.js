/**
 * 下载代理路由
 *
 * 说明：百度 dlink 直链要求携带特定 UA / Referer 才能下载，
 * 直接把直链丢给浏览器或 aria2 会返回 403 或需要验证。
 * 这里提供 /api/download?dlink=... 做一层中转代理，
 * 服务端带正确 Referer 拉取并流式回传给客户端。
 *
 * 同时支持 ?mode=proxy（默认，代理下载）与 ?mode=link（仅返回直链）。
 */
import express from 'express';
import axios from 'axios';
import { createClient, UA_BROWSER, UA_PAN } from '../baidu/client.js';

const router = express.Router();

/** 允许代理的百度直链域名 */
const ALLOWED_HOSTS = [
  /(^|\.)baidupcs\.com$/i,
  /(^|\.)baidu\.com$/i,
  /(^|\.)bdstatic\.com$/i,
  /(^|\.)baidustatic\.com$/i,
];

function isAllowedDlink(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    return ALLOWED_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

/**
 * 同源校验：浏览器跨站调用时拒绝，防止本站被当作开放代理滥用。
 * 命令行工具（curl / aria2c）不带 Referer，此时仅依赖域名白名单。
 */
function isCrossSite(req) {
  const ref = req.get('referer');
  if (!ref) return false; // 无 Referer 视为命令行/工具调用
  try {
    const refUrl = new URL(ref);
    const host = req.get('host');
    if (!host) return true;
    return refUrl.host !== host;
  } catch {
    return true;
  }
}

router.get('/link', async (req, res) => {
  const dlink = req.query.dlink;
  if (!dlink) return res.status(400).json({ ok: false, message: '缺少 dlink 参数' });
  res.json({ ok: true, data: { dlink } });
});

/** GET /api/download?dlink=...&filename=... */
router.get('/', async (req, res) => {
  const dlink = req.query.dlink;
  if (!dlink) {
    return res.status(400).json({ ok: false, message: '缺少 dlink 参数' });
  }
  let decoded = dlink;
  try {
    decoded = decodeURIComponent(dlink);
  } catch {
    /* keep raw */
  }
  if (!isAllowedDlink(decoded)) {
    return res.status(400).json({ ok: false, message: '非法的直链地址：仅允许代理百度网盘域名' });
  }
  if (isCrossSite(req)) {
    return res.status(403).json({ ok: false, message: '禁止跨站调用下载代理' });
  }

  const filename = req.query.filename ? String(req.query.filename) : 'baidu-file';
  // 下载直链拉流：不走节流与代理（dlink 下载要保持全速直连）
  const client = createClient('', { throttle: false, proxy: false });
  client.defaults.headers['User-Agent'] = UA_BROWSER;

  try {
    const upstream = await client.get(decoded, {
      headers: {
        'User-Agent': UA_BROWSER,
        Referer: 'https://pan.baidu.com/',
        'Accept': '*/*',
      },
      responseType: 'stream',
      maxRedirects: 5,
      validateStatus: () => true,
    });

    if (upstream.status >= 400) {
      return res.status(502).json({
        ok: false,
        message: `百度直链返回 ${upstream.status}，通常意味着直链已过期（请重新解析）或需要携带有效账号 Cookie`,
      });
    }

    const disposition = `attachment; filename="${encodeURIComponent(filename)}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
    res.setHeader('Content-Type', upstream.headers['content-type'] || 'application/octet-stream');
    if (upstream.headers['content-length']) {
      res.setHeader('Content-Length', upstream.headers['content-length']);
    }
    res.setHeader('Content-Disposition', disposition);
    res.setHeader('Accept-Ranges', upstream.headers['accept-ranges'] || 'bytes');
    res.setHeader('Access-Control-Allow-Origin', '*');

    upstream.data.pipe(res);
    upstream.data.on('error', () => res.destroy());
    res.on('close', () => upstream.data.destroy());
  } catch (err) {
    res.status(502).json({ ok: false, message: `代理下载失败：${err.message}` });
  }
});

export default router;
