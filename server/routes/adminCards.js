/**
 * 管理后台 - 卡密管理子路由（挂载于 /api/admin/cards）
 * 用户端的激活/校验仍在 /api/card 下，二者完全隔离。
 */
import express from 'express';
import {
  cardLogs,
  cardStats,
  createCards,
  deleteCard,
  getCardsPlain,
  listCards,
  setCardStatus,
} from '../cards.js';
import { db } from '../db.js';

const router = express.Router();

/** 解析批量操作的 id 列表 */
function parseIds(raw) {
  if (!Array.isArray(raw)) return null;
  const ids = [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  return ids.length > 0 && ids.length <= 500 ? ids : null;
}

/** GET /api/admin/cards/list */
router.get('/list', (req, res) => {
  res.json({ ok: true, data: listCards() });
});

/** GET /api/admin/cards/stats */
router.get('/stats', (req, res) => {
  res.json({ ok: true, data: cardStats() });
});

/** GET /api/admin/cards/logs */
router.get('/logs', (req, res) => {
  const limit = Math.min(200, Number(req.query.limit) || 50);
  const cardId = req.query.card_id ? Number(req.query.card_id) : null;
  res.json({ ok: true, data: cardLogs(limit, cardId) });
});

/** POST /api/admin/cards/batch/status  批量修改卡密状态 */
router.post('/batch/status', (req, res) => {
  const ids = parseIds(req.body?.ids);
  if (!ids) return res.status(400).json({ ok: false, message: '请选择要操作的卡密（最多 500 张）' });
  const status = String(req.body?.status || '');
  if (!['unused', 'active', 'disabled'].includes(status)) {
    return res.status(400).json({ ok: false, message: '状态值无效' });
  }
  try {
    const run = db.transaction(() => ids.map((id) => setCardStatus(id, status)));
    const results = run();
    const changed = results.filter(Boolean).length;
    const label = { unused: '启用', active: '激活', disabled: '禁用' }[status];
    res.json({
      ok: true,
      message: `已${label} ${changed} 张卡密`,
      data: { requested: ids.length, changed },
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: `批量操作失败：${err.message}` });
  }
});

/** POST /api/admin/cards/batch/delete  批量删除卡密 */
router.post('/batch/delete', (req, res) => {
  const ids = parseIds(req.body?.ids);
  if (!ids) return res.status(400).json({ ok: false, message: '请选择要删除的卡密（最多 500 张）' });
  try {
    const run = db.transaction(() => ids.map((id) => deleteCard(id)));
    const results = run();
    res.json({
      ok: true,
      message: `已删除 ${results.filter(Boolean).length} 张卡密`,
      data: { requested: ids.length, deleted: results.filter(Boolean).length },
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: `批量删除失败：${err.message}` });
  }
});

/** POST /api/admin/cards/batch/copy  批量取回卡密明文（仅后台） */
router.post('/batch/copy', (req, res) => {
  const ids = parseIds(req.body?.ids);
  if (!ids) return res.status(400).json({ ok: false, message: '请选择要复制的卡密（最多 500 张）' });
  try {
    const { cards, missing } = getCardsPlain(ids);
    const text = cards.map((c) => c.key).join('\n');
    const message = missing.length
      ? `已取回 ${cards.length} 张卡密明文；${missing.length} 张为旧数据，明文不可恢复`
      : `已取回 ${cards.length} 张卡密明文`;
    res.json({
      ok: true,
      message,
      data: { keys: cards.map((c) => c.key), cards, text, copied: cards.length, skipped: missing.length },
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: `取回卡密失败：${err.message}` });
  }
});

/** POST /api/admin/cards/generate */
router.post('/generate', (req, res) => {
  try {
    const {
      count = 1,
      type = 'time',
      days = 30,
      total_uses = 10,
      point_value = 1,
      max_points = 0,
      max_file_size = 0,
      bind_device = false,
      note = '',
    } = req.body || {};

    if (!['time', 'count', 'permanent'].includes(type)) {
      return res.status(400).json({ ok: false, message: '卡密类型无效' });
    }
    if (type === 'time' && Number(days) <= 0) {
      return res.status(400).json({ ok: false, message: '时长卡必须设置有效天数' });
    }
    if (type === 'count' && Number(total_uses) <= 0) {
      return res.status(400).json({ ok: false, message: '次数卡必须设置可用次数' });
    }
    const fileSizeNum = Number(max_file_size) || 0;
    if (fileSizeNum < 0 || !Number.isFinite(fileSizeNum)) {
      return res.status(400).json({ ok: false, message: '文件大小限制无效' });
    }

    const created = createCards({
      count: Number(count),
      type,
      days: Number(days),
      total_uses: Number(total_uses),
      point_value: Number(point_value),
      max_points: Number(max_points),
      max_file_size: fileSizeNum,
      bind_device: !!bind_device,
      note: String(note || '').slice(0, 200),
    });

    res.json({
      ok: true,
      message: `已生成 ${created.length} 张卡密`,
      data: {
        count: created.length,
        // 明文只在生成时返回一次
        cards: created.map((c) => ({ id: c.id, key: c.key })),
      },
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: `生成失败：${err.message}` });
  }
});

/** POST /api/admin/cards/:id/status */
router.post('/:id/status', (req, res) => {
  const id = Number(req.params.id);
  const status = String(req.body?.status || '');
  if (!['unused', 'active', 'disabled'].includes(status)) {
    return res.status(400).json({ ok: false, message: '状态值无效' });
  }
  const card = setCardStatus(id, status);
  if (!card) return res.status(404).json({ ok: false, message: '卡密不存在' });
  res.json({ ok: true, message: '卡密状态已更新' });
});

/** DELETE /api/admin/cards/:id */
router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!deleteCard(id)) return res.status(404).json({ ok: false, message: '卡密不存在' });
  res.json({ ok: true, message: '卡密已删除' });
});

export default router;
