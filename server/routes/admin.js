/**
 * 管理后台路由：登录 / 会话 / 站点设置 / 总览 / 日志
 * 账号与卡密管理分别挂载在 /accounts 与 /cards 子路由（均受 requireAdmin 保护）
 */
import express from 'express';
import {
  ADMIN_COOKIE,
  extractAdminToken,
  requireAdmin,
} from '../middleware/adminAuth.js';
import {
  cleanupAdminSessions,
  createAdminSession,
  deleteAdminSession,
  getAdminByUsername,
  getSettings,
  globalParseVolume,
  listAccounts,
  countParseRecords,
  parseRecords,
  recentLogs,
  setSettings,
  updateAdminPassword,
  verifyPassword,
  getTransferLogs,
  countTransferLogs,
  getTransferStats,
} from '../db.js';
import { cardLogs, cardStats, listCards, cleanupExpiredSessions } from '../cards.js';
import { testProxy } from '../baidu/client.js';
import accountsRouter from './accounts.js';
import adminCardsRouter from './adminCards.js';

const router = express.Router();

const COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: 'lax',
  path: '/',
};

/* ---------------- 认证（公开） ---------------- */

/** POST /api/admin/login */
router.post('/login', (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  if (!username || !password) {
    return res.status(400).json({ ok: false, message: '请输入用户名和密码' });
  }
  const admin = getAdminByUsername(username);
  if (!admin || !verifyPassword(password, admin.password_hash)) {
    return res.status(401).json({ ok: false, code: 'BAD_CREDENTIALS', message: '用户名或密码错误' });
  }
  const { token, expiresAt, maxAge } = createAdminSession(admin.id, req);
  res.cookie(ADMIN_COOKIE, token, { ...COOKIE_OPTIONS, maxAge });
  res.json({
    ok: true,
    message: '登录成功',
    data: { token, expiresAt, admin: { id: admin.id, username: admin.username } },
  });
});

/** 以下所有接口都需要管理员登录 */
router.use(requireAdmin);

/** GET /api/admin/me */
router.get('/me', (req, res) => {
  res.json({
    ok: true,
    data: {
      id: req.admin.id,
      username: req.admin.username,
      expiresAt: req.adminSession.expires_at,
    },
  });
});

/** POST /api/admin/logout */
router.post('/logout', (req, res) => {
  deleteAdminSession(extractAdminToken(req));
  res.clearCookie(ADMIN_COOKIE, COOKIE_OPTIONS);
  res.json({ ok: true, message: '已退出登录' });
});

/** POST /api/admin/password  { old_password, new_password } */
router.post('/password', (req, res) => {
  const oldPassword = String(req.body?.old_password || '');
  const newPassword = String(req.body?.new_password || '');
  if (!verifyPassword(oldPassword, req.admin.password_hash)) {
    return res.status(400).json({ ok: false, message: '当前密码不正确' });
  }
  if (newPassword.length < 8) {
    return res.status(400).json({ ok: false, message: '新密码至少 8 位' });
  }
  updateAdminPassword(req.admin.id, newPassword);
  res.clearCookie(ADMIN_COOKIE, COOKIE_OPTIONS);
  res.json({ ok: true, message: '密码已修改，请重新登录' });
});

/* ---------------- 站点设置 ---------------- */

/** GET /api/admin/settings */
router.get('/settings', (req, res) => {
  res.json({ ok: true, data: getSettings() });
});

/** PUT /api/admin/settings */
router.put('/settings', (req, res) => {
  const settings = setSettings(req.body || {});
  res.json({ ok: true, message: '设置已保存', data: settings });
});

/* ---------------- 总览 ---------------- */

/** GET /api/admin/overview */
router.get('/overview', (req, res) => {
  cleanupExpiredSessions();
  cleanupAdminSessions();
  const accounts = listAccounts();
  res.json({
    ok: true,
    data: {
      accounts: {
        total: accounts.length,
        ok: accounts.filter((a) => a.status === 'ok').length,
        error: accounts.filter((a) => a.status === 'error').length,
        default: accounts.find((a) => a.isDefault)?.name || '',
      },
      cards: cardStats(),
      volume: globalParseVolume(),
      transfers: getTransferStats(),
      recentLogs: recentLogs(8),
      server: { time: new Date().toISOString() },
    },
  });
});

/* ---------------- 日志 ---------------- */

/** GET /api/admin/logs?limit= */
router.get('/logs', (req, res) => {
  const limit = Math.min(200, Number(req.query.limit) || 50);
  res.json({
    ok: true,
    data: { parse: recentLogs(limit), cards: cardLogs(limit) },
  });
});

/** GET /api/admin/records?limit=&offset=  解析记录（分页） */
router.get('/records', (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  res.json({
    ok: true,
    data: {
      rows: parseRecords(limit, offset),
      total: countParseRecords(),
      limit,
      offset,
    },
  });
});

/* ---------------- 代理测试 ---------------- */

/** POST /api/admin/proxy/test  测试代理连接性 */
router.post('/proxy/test', async (req, res) => {
  const proxyUrl = String(req.body?.proxy_url || '').trim();
  if (!proxyUrl) {
    return res.status(400).json({ ok: false, message: '请输入代理地址' });
  }
  try {
    const result = await testProxy(proxyUrl);
    res.json({ ok: true, message: '代理可用', data: result });
  } catch (err) {
    const msg = err.message || '代理测试失败';
    const status = err.status || 400;
    res.status(status).json({ ok: false, message: msg });
  }
});

/* ---------------- VIP 转存日志 ---------------- */

/** GET /api/admin/transfer-logs  转存日志（分页） */
router.get('/transfer-logs', (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  res.json({
    ok: true,
    data: {
      rows: getTransferLogs(limit, offset),
      total: countTransferLogs(),
      limit,
      offset,
    },
  });
});

/* ---------------- 子路由：账号 / 卡密管理 ---------------- */

router.use('/accounts', accountsRouter);
router.use('/cards', adminCardsRouter);

export default router;
