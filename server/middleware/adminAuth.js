/**
 * 管理后台鉴权中间件
 *
 * 管理接口一律要求管理员会话；与用户端卡密体系完全隔离。
 * token 来源优先级：Cookie(bp_admin_token) > X-Admin-Token > 请求体/查询参数
 */
import { verifyAdminSession } from '../db.js';

export const ADMIN_COOKIE = 'bp_admin_token';

export function extractAdminToken(req) {
  if (req.cookies?.[ADMIN_COOKIE]) return String(req.cookies[ADMIN_COOKIE]);
  const header = req.get('x-admin-token');
  if (header) return String(header).trim();
  if (req.body && typeof req.body === 'object' && req.body.admin_token) {
    return String(req.body.admin_token);
  }
  if (req.query?.admin_token) return String(req.query.admin_token);
  return '';
}

/** 管理接口鉴权：未登录返回 401 且 needAdmin=true */
export function requireAdmin(req, res, next) {
  const token = extractAdminToken(req);
  const result = verifyAdminSession(token);
  if (!result) {
    return res.status(401).json({
      ok: false,
      code: 'ADMIN_REQUIRED',
      message: '请先登录管理后台',
      needAdmin: true,
    });
  }
  req.admin = result.admin;
  req.adminSession = result.session;
  next();
}
