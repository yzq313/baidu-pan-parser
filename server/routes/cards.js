/**
 * 用户端卡密路由：激活 / 校验 / 主动消耗
 * 所有管理功能（生成/列表/启禁用/删除/日志）已迁移到 /api/admin/cards，需管理员登录。
 */
import express from 'express';
import {
  CardError,
  activateCard,
  clientIp,
  consumeCard,
  fingerprintOf,
  logCardReject,
  sessionCardInfo,
  verifySession,
} from '../cards.js';

const router = express.Router();

/**
 * POST /api/card/activate  { card }
 * 校验卡密并返回会话 token
 */
router.post('/activate', (req, res) => {
  const card = String(req.body?.card || '').trim();
  if (!card) {
    return res.status(400).json({ ok: false, code: 'NO_CARD', message: '请输入卡密' });
  }
  try {
    const result = activateCard(card, req);
    res.json({
      ok: true,
      message: '卡密验证成功',
      data: { token: result.token, card: result.card },
    });
  } catch (err) {
    logCardReject(null, err.message, req);
    const status = err instanceof CardError ? err.status : 500;
    const code = err instanceof CardError ? err.code : 'INTERNAL_ERROR';
    res.status(status).json({ ok: false, code, message: err.message });
  }
});

/**
 * POST /api/card/check
 * 校验当前会话是否仍然有效
 */
router.post('/check', (req, res) => {
  const token = req.body?.token || req.get('x-card-token');
  const result = verifySession(token, req);
  if (!result.ok) {
    return res.status(401).json({ ok: false, code: result.code, message: result.reason });
  }
  res.json({
    ok: true,
    message: '卡密有效',
    data: { card: sessionCardInfo(result.card) },
  });
});

/**
 * POST /api/card/consume  { token }
 * 手动消耗一次额度（通常由解析流程自动调用）
 */
router.post('/consume', (req, res) => {
  const token = req.body?.token || req.get('x-card-token');
  const result = verifySession(token, req);
  if (!result.ok) {
    return res.status(401).json({ ok: false, code: result.code, message: result.reason });
  }
  const usage = consumeCard(result.card, {
    ip: clientIp(req),
    fingerprint: fingerprintOf(req),
  });
  res.json({ ok: true, message: '已消耗一次额度', data: usage });
});

export default router;
