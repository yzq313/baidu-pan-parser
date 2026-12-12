/**
 * 百度网盘解析站 - 服务端入口
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';

import adminRouter from './routes/admin.js';
import parseRouter from './routes/parse.js';
import downloadRouter from './routes/download.js';
import cardsRouter from './routes/cards.js';
import siteRouter from './routes/site.js';
import { requireCard } from './middleware/cardAuth.js';
import { cleanupExpiredSessions } from './cards.js';
import {
  ensureDefaultAdmin,
  cleanupAdminSessions,
  getSettings,
  listAccounts,
} from './db.js';
import * as dbModule from './db.js';
import { injectDbModule } from './baidu/client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// 简单的访问日志
app.use((req, res, next) => {
  const t = Date.now();
  res.on('finish', () => {
    if (req.path.startsWith('/api/')) {
      console.log(`[${new Date().toLocaleTimeString('zh-CN')}] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${Date.now() - t}ms)`);
    }
  });
  next();
});

/** GET /api/health */
app.get('/api/health', (req, res) => {
  cleanupExpiredSessions();
  cleanupAdminSessions();
  const settings = getSettings();
  res.json({
    ok: true,
    service: 'baidu-pan-parser',
    version: '2.1.1',
    siteName: settings.site_name,
    cardRequired: settings.card_required === '1',
    accounts: listAccounts().length,
    time: new Date().toISOString(),
  });
});

/** GET /api/site  公开站点信息 */
app.use('/api/site', siteRouter);

/** 管理后台：登录 + 所有管理接口（管理接口内部再走 requireAdmin） */
app.use('/api/admin', adminRouter);

/** 用户端接口 */
app.use('/api/card', cardsRouter);
app.use('/api/parse', requireCard, parseRouter);
app.use('/api/download', requireCard, downloadRouter);

// 静态资源
app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));

// SPA 兜底
app.use((req, res, next) => {
  if (req.path.startsWith('/api')) return next();
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.use((err, req, res, next) => {
  console.error('[ERROR]', err);
  res.status(500).json({ ok: false, message: err.message || '服务器内部错误' });
});

// 首次启动初始化默认管理员
const adminInit = ensureDefaultAdmin();

// 注入 db 模块到 baidu/client.js（避免循环依赖）
injectDbModule(dbModule);

app.listen(PORT, HOST, () => {
  console.log('');
  console.log('  ⚡ 百度网盘解析站已启动');
  console.log(`  ➜  用户入口: http://localhost:${PORT}`);
  console.log(`  ➜  管理后台: http://localhost:${PORT}/admin`);
  console.log(`  ➜  静态目录: ${PUBLIC_DIR}`);
  if (adminInit.created) {
    console.log('');
    console.log(`  🔑 已创建默认管理员：${adminInit.username} / ${adminInit.password}`);
    if (adminInit.isDefault) {
      console.log('  ⚠️  使用默认密码，请登录后台后尽快在「修改密码」中更换！');
      console.log('      也可用环境变量 BP_ADMIN_USER / BP_ADMIN_PASSWORD 指定。');
    }
  }
  console.log('');
});
