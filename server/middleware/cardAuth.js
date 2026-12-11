/**
 * 卡密校验中间件
 *
 * 后端强制校验：解析等核心接口必须携带有效卡密会话。
 * 未携带或无效时返回 401，前端据此弹出卡密输入框。
 */
import { verifySession } from '../cards.js';
import { getSettingBool } from '../db.js';

/**
 * 无需卡密的路径白名单
 * 这些路径在应用入口直接挂载，不经过 requireCard 中间件。
 * 保留此表用于自检，防止后续误将受保护接口加入其中。
 */
export const CARD_FREE_PATHS = [
  '/api/health',
  '/api/site',
  '/api/admin/login',
  '/api/card/activate',
  '/api/card/check',
  '/api/card/consume',
];

/**
 * 需要卡密的路径前缀（受保护接口）
 */
export const CARD_PROTECTED_PREFIXES = ['/api/parse', '/api/download'];

/**
 * 提取请求中的卡密 token
 */
export function extractToken(req) {
  // 1. 自定义请求头
  const header = req.get('x-card-token');
  if (header) return header;
  // 2. Authorization: Bearer
  const auth = req.get('authorization');
  if (auth && auth.startsWith('Bearer ')) return auth.slice(7).trim();
  // 3. 请求体
  if (req.body && typeof req.body === 'object' && req.body.card_token) {
    return String(req.body.card_token);
  }
  // 4. 查询参数
  if (req.query && req.query.card_token) return String(req.query.card_token);
  return '';
}

/**
 * 卡密校验中间件
 * 通过后把卡密信息挂到 req.card
 *
 * 安全原则：默认拒绝。只有明确在白名单中的路径才放行，
 * 避免新增路由时因忘记挂载中间件而意外裸奔。
 */
export function requireCard(req, res, next) {
  const fullPath = `${req.baseUrl || ''}${req.path || ''}`;

  // 受保护前缀下，一律要求卡密
  const isProtected = CARD_PROTECTED_PREFIXES.some(
    (p) => fullPath === p || fullPath.startsWith(p + '/')
  );
  if (!isProtected) {
    return res.status(401).json({
      ok: false,
      code: 'CARD_REQUIRED',
      message: '该接口需要卡密验证',
      needCard: true,
    });
  }

  // 管理员可在后台关闭卡密要求（公开模式）
  if (!getSettingBool('card_required', true)) return next();

  const token = extractToken(req);
  const result = verifySession(token, req);

  if (!result.ok) {
    return res.status(401).json({
      ok: false,
      code: result.code,
      message: result.reason,
      needCard: true,
    });
  }

  req.card = result.card;
  req.cardSession = result.session;
  next();
}

/**
 * 可选校验：卡密无效不拦截，仅把结果挂到 req.cardCheck
 */
export function optionalCard(req, res, next) {
  const token = extractToken(req);
  const result = verifySession(token, req);
  req.cardCheck = result;
  if (result.ok) req.card = result.card;
  next();
}
