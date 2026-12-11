/**
 * 公开站点信息（无需登录）：前端展示站点名称、公告、是否需要卡密等。
 * 只包含管理员在后台明确开放为非敏感的字段。
 */
import express from 'express';
import { getPublicSettings } from '../db.js';

const router = express.Router();

router.get('/', (req, res) => {
  res.json({ ok: true, data: getPublicSettings() });
});

export default router;
