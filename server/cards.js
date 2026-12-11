/**
 * 卡密服务：生成、校验、激活、会话管理
 *
 * 安全设计：
 *  - 卡密哈希（sha256）用于校验，加密明文仅用于后台批量复制
 *  - 明文以 AES-256-GCM 加密落库，密钥与 Cookie 加密同源，不直接暴露
 *  - 会话 token 用 HMAC 签名 + 落库哈希，双重校验
 *  - 支持时长卡 / 次数卡 / 永久卡三种类型
 *  - 支持设备绑定与 IP 绑定
 */
import crypto from 'node:crypto';
import { cardStmt, db, encryptSecret, decryptSecret } from './db.js';

/* ---------------- 工具 ---------------- */

const CARD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉易混淆的 I O 0 1

/** 生成高熵卡密明文：XXXX-XXXX-XXXX-XXXX */
export function generateCardPlain() {
  const groups = [];
  for (let g = 0; g < 4; g++) {
    let s = '';
    const bytes = crypto.randomBytes(16);
    for (let i = 0; i < 4; i++) s += CARD_ALPHABET[bytes[i] % CARD_ALPHABET.length];
    groups.push(s);
  }
  return groups.join('-');
}

/** 卡密哈希（统一大写去空格后计算） */
export function hashCard(plain) {
  return crypto.createHash('sha256').update(normalizeCard(plain)).digest('hex');
}

/**
 * 规范化用户输入的卡密
 * 去掉连字符与空白并转大写，使 "abcd-efgh" / "ABCD EFGH" / "ABCDEFGH" 等价
 */
export function normalizeCard(plain) {
  return String(plain || '').trim().toUpperCase().replace(/[\s-]+/g, '');
}

/** 生成掩码展示串：ABCD-****-****-WXYZ */
export function maskCard(plain) {
  const parts = String(plain).split('-');
  if (parts.length !== 4) return '****-****-****-****';
  return `${parts[0]}-****-****-${parts[3]}`;
}

/** 设备指纹：IP + User-Agent 的哈希 */
export function fingerprintOf(req) {
  const ip = clientIp(req);
  const ua = req.get('user-agent') || '';
  return crypto.createHash('sha256').update(`${ip}|${ua}`).digest('hex').slice(0, 32);
}

export function clientIp(req) {
  const xff = req.get('x-forwarded-for');
  if (xff) return String(xff).split(',')[0].trim();
  return (req.socket?.remoteAddress || '').replace(/^::ffff:/, '') || 'unknown';
}

/** 会话 token 签名密钥：与账号加密密钥同源但派生独立子密钥 */
const SESSION_SECRET = crypto
  .createHash('sha256')
  .update(`card-session:${process.env.BP_SECRET_KEY || 'default'}`)
  .digest();

export function signToken(payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expect = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  // 定长比较，避免时序侧信道
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload || !payload.exp) return null;
    if (Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/* ---------------- 卡密生成 ---------------- */

/**
 * 批量生成卡密
 * @param {{count:number,type:string,days:number,total_uses:number,point_value:number,max_points:number,max_file_size:number,bind_device:boolean,note:string}} opts
 */
export function createCards(opts) {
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
    created_by = 'admin',
  } = opts || {};

  const n = Math.max(1, Math.min(500, Number(count) || 1));

  let expiresAt = null;
  if (type === 'time' && Number(days) > 0) {
    expiresAt = new Date(Date.now() + Number(days) * 86400000)
      .toISOString()
      .slice(0, 19)
      .replace('T', ' ');
  }

  const created = [];
  const tx = db.transaction(() => {
    for (let i = 0; i < n; i++) {
      let plain = generateCardPlain();
      let key = hashCard(plain);
      // 极小概率碰撞，重试
      let guard = 0;
      while (cardStmt.getByHash.get(key) && guard < 10) {
        plain = generateCardPlain();
        key = hashCard(plain);
        guard++;
      }
      const info = cardStmt.insert.run({
        card_key: key,
        card_mask: maskCard(plain),
        card_plain_enc: encryptSecret(plain),
        type,
        days: type === 'time' ? Number(days) : 0,
        total_uses: type === 'count' ? Number(total_uses) : 0,
        point_value: Number(point_value) || 1,
        max_points: Number(max_points) || 0,
        max_file_size: Math.max(0, Number(max_file_size) || 0),
        status: 'unused',
        bind_device: bind_device ? 1 : 0,
        note,
        created_by,
        expires_at: expiresAt,
      });
      created.push({ id: info.lastInsertRowid, key: plain });
    }
  });
  tx();

  return created;
}

/* ---------------- 卡密查询 ---------------- */

/**
 * 按 id 批量取回卡密明文（供后台复制使用）
 * 返回 { cards: [{id, key}], missing: [id] }，missing 为旧库中无法恢复明文的卡密
 */
export function getCardsPlain(ids) {
  const cards = [];
  const missing = [];
  for (const id of ids) {
    const row = cardStmt.get.get(id);
    if (!row) continue;
    const plain = decryptSecret(row.card_plain_enc || '');
    if (plain) cards.push({ id: row.id, key: plain });
    else missing.push(row.id);
  }
  return { cards, missing };
}

export function listCards() {
  return cardStmt.list.all().map((row) => {
    const expired = isExpired(row);
    const effectiveStatus = expired && row.status === 'active' ? 'expired' : row.status;
    return {
      id: row.id,
      cardMask: row.card_mask,
      type: row.type,
      days: row.days,
      totalUses: row.total_uses,
      usedCount: row.used_count,
      pointValue: row.point_value,
      maxPoints: row.max_points,
      usedPoints: row.used_points,
      maxFileSize: row.max_file_size,
      status: effectiveStatus,
      bindDevice: !!row.bind_device,
      boundFp: row.bound_fp ? row.bound_fp.slice(0, 8) : '',
      boundIp: row.bound_ip,
      note: row.note,
      createdBy: row.created_by,
      createdAt: row.created_at,
      activatedAt: row.activated_at,
      expiresAt: row.expires_at,
      remainingMs: remainingMs(row),
      lastUsedAt: row.last_used_at,
    };
  });
}

/** 剩余有效毫秒数：null 表示不适用（非时长卡），0 表示已到期 */
export function remainingMs(card) {
  if (!card || card.type !== 'time') return null;
  if (!card.expires_at) return null;
  const exp = new Date(card.expires_at.replace(' ', 'T')).getTime();
  if (Number.isNaN(exp)) return null;
  return Math.max(0, exp - Date.now());
}

/** 格式化剩余时间为人类可读文案 */
export function formatRemaining(ms) {
  if (ms === null || ms === undefined) return '';
  if (ms <= 0) return '已到期';
  const days = Math.floor(ms / 86400000);
  const hours = Math.floor((ms % 86400000) / 3600000);
  const minutes = Math.floor((ms % 3600000) / 60000);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分钟`;
  return `${Math.max(1, minutes)} 分钟`;
}

export function getCardById(id) {
  return cardStmt.get.get(id);
}

export function isExpired(card) {
  if (!card) return true;
  if (card.type === 'time' && card.expires_at) {
    const exp = new Date(card.expires_at.replace(' ', 'T') + 'Z').getTime();
    if (!Number.isNaN(exp) && Date.now() > exp) return true;
  }
  return false;
}

/* ---------------- 校验与激活 ---------------- */

export class CardError extends Error {
  constructor(message, code = 'CARD_INVALID', status = 400) {
    super(message);
    this.name = 'CardError';
    this.code = code;
    this.status = status;
  }
}

/**
 * 校验卡密是否可以建立会话（首次激活或复用）
 */
export function verifyCard(plain, ctx = {}) {
  const key = hashCard(plain);
  const card = cardStmt.getByHash.get(key);
  if (!card) {
    throw new CardError('卡密不存在或输入有误', 'CARD_NOT_FOUND', 404);
  }
  if (card.status === 'disabled') {
    throw new CardError('该卡密已被禁用，请联系管理员', 'CARD_DISABLED', 403);
  }
  if (card.status === 'expired' || isExpired(card)) {
    throw new CardError('该卡密已过期', 'CARD_EXPIRED', 403);
  }

  // 设备绑定校验
  if (card.bind_device && card.bound_fp) {
    if (ctx.fingerprint && card.bound_fp !== ctx.fingerprint) {
      throw new CardError('该卡密已绑定其他设备，无法在当前设备使用', 'CARD_DEVICE_MISMATCH', 403);
    }
  }

  // 次数上限校验
  if (card.type === 'count' && card.total_uses > 0 && card.used_count >= card.total_uses) {
    throw new CardError('该卡密使用次数已耗尽', 'CARD_EXHAUSTED', 403);
  }
  if (card.max_points > 0 && card.used_points >= card.max_points) {
    throw new CardError('该卡密点数已耗尽', 'CARD_POINTS_EXHAUSTED', 403);
  }

  return card;
}

/**
 * 激活卡密（首次使用）并建立会话
 */
export function activateCard(plain, req) {
  const fp = fingerprintOf(req);
  const ip = clientIp(req);
  const ua = req.get('user-agent') || '';

  const card = verifyCard(plain, { fingerprint: fp });

  // 首次激活：设置激活时间与到期时间
  if (card.status === 'unused') {
    let expiresAt = null;
    if (card.type === 'time' && card.days > 0) {
      expiresAt = new Date(Date.now() + card.days * 86400000)
        .toISOString()
        .slice(0, 19)
        .replace('T', ' ');
    }
    cardStmt.activate.run({ id: card.id, expires_at: expiresAt });
    if (card.bind_device && !card.bound_fp) {
      cardStmt.bind.run({ id: card.id, fp, ip });
    }
    cardStmt.insertLog.run({
      card_id: card.id,
      action: 'activate',
      ip,
      fingerprint: fp,
      message: `激活卡密（${card.type}）`,
    });
  }

  // 建立会话
  const sessionHours = card.type === 'permanent' ? 24 * 30 : Math.max(1, card.days || 30);
  const exp = Date.now() + sessionHours * 3600000;
  const token = signToken({ cid: card.id, exp, fp });
  cardStmt.insertSession.run({
    token_hash: hashToken(token),
    card_id: card.id,
    fingerprint: fp,
    ip,
    user_agent: ua.slice(0, 200),
    expires_at: new Date(exp).toISOString().slice(0, 19).replace('T', ' '),
  });

  const fresh = cardStmt.get.get(card.id);
  return {
    token,
    card: {
      id: fresh.id,
      cardMask: fresh.card_mask,
      type: fresh.type,
      status: fresh.status,
      expiresAt: fresh.expires_at,
      remainingMs: remainingMs(fresh),
      remainingText: formatRemaining(remainingMs(fresh)),
      totalUses: fresh.total_uses,
      usedCount: fresh.used_count,
      pointValue: fresh.point_value,
      maxPoints: fresh.max_points,
      usedPoints: fresh.used_points,
      maxFileSize: fresh.max_file_size,
      bindDevice: !!fresh.bind_device,
    },
  };
}

/**
 * 校验会话 token（供解析接口调用）
 * @returns {{ok:boolean, card?:object, reason?:string, code?:string}}
 */
export function verifySession(token, req) {
  if (!token) {
    return { ok: false, code: 'NO_CARD', reason: '请先输入卡密' };
  }
  const payload = verifyToken(token);
  if (!payload) {
    return { ok: false, code: 'SESSION_INVALID', reason: '卡密会话无效或已过期，请重新输入卡密' };
  }

  const session = cardStmt.getSession.get(hashToken(token));
  if (!session) {
    return { ok: false, code: 'SESSION_REVOKED', reason: '卡密会话不存在，请重新输入卡密' };
  }

  const card = cardStmt.get.get(session.card_id);
  if (!card) {
    return { ok: false, code: 'CARD_NOT_FOUND', reason: '卡密已被删除' };
  }
  if (card.status === 'disabled') {
    cardStmt.removeSession.run(session.id);
    return { ok: false, code: 'CARD_DISABLED', reason: '该卡密已被禁用' };
  }
  if (isExpired(card)) {
    cardStmt.removeSession.run(session.id);
    return { ok: false, code: 'CARD_EXPIRED', reason: '该卡密已过期' };
  }
  if (card.type === 'count' && card.total_uses > 0 && card.used_count >= card.total_uses) {
    return { ok: false, code: 'CARD_EXHAUSTED', reason: '该卡密使用次数已耗尽' };
  }
  if (card.max_points > 0 && card.used_points >= card.max_points) {
    return { ok: false, code: 'CARD_POINTS_EXHAUSTED', reason: '该卡密点数已耗尽' };
  }

  // 设备绑定复核
  if (card.bind_device && card.bound_fp && card.bound_fp !== payload.fp) {
    return { ok: false, code: 'CARD_DEVICE_MISMATCH', reason: '该卡密已绑定其他设备' };
  }

  cardStmt.touchSession.run({ id: session.id });
  return { ok: true, card, session };
}

/** 会话校验通过后对外暴露的卡密字段（含剩余时间与文件大小限制） */
export function sessionCardInfo(card) {
  const ms = remainingMs(card);
  return {
    id: card.id,
    cardMask: card.card_mask,
    type: card.type,
    status: card.status,
    expiresAt: card.expires_at,
    remainingMs: ms,
    remainingText: formatRemaining(ms),
    totalUses: card.total_uses,
    usedCount: card.used_count,
    pointValue: card.point_value,
    maxPoints: card.max_points,
    usedPoints: card.used_points,
    maxFileSize: card.max_file_size,
    bindDevice: !!card.bind_device,
  };
}

/**
 * 文件大小限制校验
 * @param {object} card 卡密行
 * @param {number} size 文件字节数
 * @throws {CardError} 超出限制时抛出
 */
export function assertFileSize(card, size) {
  const limit = Number(card?.max_file_size) || 0;
  if (limit <= 0) return; // 0 = 不限
  const fileSize = Number(size) || 0;
  if (fileSize > limit) {
    throw new CardError(
      `文件超出卡密大小限制：文件 ${formatBytes(fileSize)}，卡密上限 ${formatBytes(limit)}。请更换更高权限的卡密`,
      'CARD_FILE_TOO_LARGE',
      403
    );
  }
}

function formatBytes(n) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = Number(n) || 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(2)} ${units[i]}`;
}

/**
 * 消耗一次卡密额度（解析成功后调用）
 */
export function consumeCard(card, ctx = {}) {
  const points = Number(card.point_value) || 1;
  cardStmt.consume.run({ id: card.id, points });
  cardStmt.insertLog.run({
    card_id: card.id,
    action: 'consume',
    ip: ctx.ip || '',
    fingerprint: ctx.fingerprint || '',
    message: `消耗 ${points} 点，累计使用 ${card.used_count + 1} 次`,
  });
  const fresh = cardStmt.get.get(card.id);
  const ms = remainingMs(fresh);
  return {
    usedCount: fresh.used_count,
    usedPoints: fresh.used_points,
    totalUses: fresh.total_uses,
    maxPoints: fresh.max_points,
    remainingMs: ms,
    remainingText: formatRemaining(ms),
  };
}

/** 记录一次校验失败 */
export function logCardReject(cardId, reason, req) {
  cardStmt.insertLog.run({
    card_id: cardId || null,
    action: 'reject',
    ip: req ? clientIp(req) : '',
    fingerprint: req ? fingerprintOf(req) : '',
    message: reason,
  });
}

/* ---------------- 管理操作 ---------------- */

export function setCardStatus(id, status) {
  const card = cardStmt.get.get(id);
  if (!card) return null;
  cardStmt.setStatus.run({ id, status });
  if (status === 'disabled') {
    // 禁用时吊销该卡密的所有会话
    cardStmt.removeSessionsByCard.run(id);
  }
  return cardStmt.get.get(id);
}

export function deleteCard(id) {
  const card = cardStmt.get.get(id);
  if (!card) return false;
  cardStmt.removeSessionsByCard.run(id);
  cardStmt.remove.run(id);
  return true;
}

export function cardLogs(limit = 50, cardId = null) {
  const rows = cardId
    ? cardStmt.cardLogs.all(cardId, limit)
    : cardStmt.recentLogs.all(limit);
  return rows.map((r) => ({
    id: r.id,
    cardId: r.card_id,
    action: r.action,
    ip: r.ip,
    message: r.message,
    createdAt: r.created_at,
  }));
}

/** 统计概览 */
export function cardStats() {
  const row = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN status='unused' THEN 1 ELSE 0 END) AS unused,
         SUM(CASE WHEN status='active' THEN 1 ELSE 0 END) AS active,
         SUM(CASE WHEN status='disabled' THEN 1 ELSE 0 END) AS disabled,
         SUM(CASE WHEN expires_at IS NOT NULL AND expires_at < datetime('now','localtime') THEN 1 ELSE 0 END) AS expired
       FROM cards`
    )
    .get();
  return {
    total: row.total || 0,
    unused: row.unused || 0,
    active: row.active || 0,
    disabled: row.disabled || 0,
    expired: row.expired || 0,
  };
}

export function cleanupExpiredSessions() {
  cardStmt.cleanupSessions.run();
}
