/**
 * 账号存储：SQLite + 加密保存 Cookie
 * Cookie 使用 AES-256-GCM 加密后落盘，密钥由环境变量或本地 key 文件派生。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'accounts.db');
const KEY_PATH = path.join(DATA_DIR, '.secret-key');

fs.mkdirSync(DATA_DIR, { recursive: true });

/** 获取或创建本地密钥 */
function getSecretKey() {
  if (process.env.BP_SECRET_KEY && process.env.BP_SECRET_KEY.length >= 32) {
    return crypto.createHash('sha256').update(process.env.BP_SECRET_KEY).digest();
  }
  if (fs.existsSync(KEY_PATH)) {
    const raw = fs.readFileSync(KEY_PATH, 'utf8').trim();
    if (raw.length >= 32) return crypto.createHash('sha256').update(raw).digest();
  }
  const key = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(KEY_PATH, key, { encoding: 'utf8', mode: 0o600 });
  return crypto.createHash('sha256').update(key).digest();
}

const SECRET_KEY = getSecretKey();

export function encryptCookie(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', SECRET_KEY, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${enc.toString('base64')}`;
}

export function decryptCookie(payload) {
  try {
    const [ivB64, tagB64, dataB64] = String(payload).split('.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', SECRET_KEY, Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

// 通用对称加密别名：卡密明文复用同一套 AES-256-GCM 与密钥
export const encryptSecret = encryptCookie;
export const decryptSecret = decryptCookie;

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS accounts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    cookie      TEXT NOT NULL,
    bdstoken    TEXT DEFAULT '',
    uid         TEXT DEFAULT '',
    avatar      TEXT DEFAULT '',
    quota_total INTEGER DEFAULT 0,
    quota_used  INTEGER DEFAULT 0,
    status      TEXT DEFAULT 'unknown',
    status_msg  TEXT DEFAULT '',
    is_default  INTEGER DEFAULT 0,
    use_count   INTEGER DEFAULT 0,
    created_at  TEXT DEFAULT (datetime('now','localtime')),
    updated_at  TEXT DEFAULT (datetime('now','localtime')),
    last_used_at TEXT
  );
`);

// 兼容旧库：账号表补充百度用户名字段
if (!db.prepare(`PRAGMA table_info(accounts)`).all().some((col) => col.name === 'username')) {
  db.exec(`ALTER TABLE accounts ADD COLUMN username TEXT DEFAULT ''`);
}
// 会员类型：-1 未知 / 0 普通用户 / 1 普通会员 / 2 超级会员
if (!db.prepare(`PRAGMA table_info(accounts)`).all().some((col) => col.name === 'vip_type')) {
  db.exec(`ALTER TABLE accounts ADD COLUMN vip_type INTEGER DEFAULT -1`);
}
// 手动维护的超级会员到期日，空字符串表示尚未记录。
if (!db.prepare(`PRAGMA table_info(accounts)`).all().some((col) => col.name === 'svip_expires_on')) {
  db.exec(`ALTER TABLE accounts ADD COLUMN svip_expires_on TEXT NOT NULL DEFAULT ''`);
}
// 账号启用状态：0 停用（不参与解析）/ 1 启用
if (!db.prepare(`PRAGMA table_info(accounts)`).all().some((col) => col.name === 'enabled')) {
  db.exec(`ALTER TABLE accounts ADD COLUMN enabled INTEGER DEFAULT 1`);
}
// 账号角色：all 通用（浏览+下载）/ browse 仅浏览（获取文件列表）/ download 仅下载（生成直链，通常放会员号）
if (!db.prepare(`PRAGMA table_info(accounts)`).all().some((col) => col.name === 'role')) {
  db.exec(`ALTER TABLE accounts ADD COLUMN role TEXT DEFAULT 'all'`);
}
// User-Agent 类型：browser / android / ios / desktop
if (!db.prepare(`PRAGMA table_info(accounts)`).all().some((col) => col.name === 'ua_type')) {
  db.exec(`ALTER TABLE accounts ADD COLUMN ua_type TEXT DEFAULT 'browser'`);
}
// VIP 转存：今日转存次数计数
if (!db.prepare(`PRAGMA table_info(accounts)`).all().some((col) => col.name === 'transfer_count')) {
  db.exec(`ALTER TABLE accounts ADD COLUMN transfer_count INTEGER DEFAULT 0`);
}
// VIP 转存：最后一次转存时间（用于按天重置计数）
if (!db.prepare(`PRAGMA table_info(accounts)`).all().some((col) => col.name === 'last_transfer_at')) {
  db.exec(`ALTER TABLE accounts ADD COLUMN last_transfer_at TEXT DEFAULT ''`);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS transfer_logs (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id      INTEGER NOT NULL,
    share_surl      TEXT NOT NULL,
    share_fs_id     TEXT NOT NULL,
    target_fs_id    TEXT DEFAULT '',
    dlink           TEXT DEFAULT '',
    status          TEXT DEFAULT 'pending',
    error_msg       TEXT DEFAULT '',
    created_at      TEXT DEFAULT (datetime('now','localtime')),
    cleaned_at      TEXT DEFAULT ''
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS parse_logs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    surl         TEXT,
    account_id   INTEGER,
    ok           INTEGER DEFAULT 0,
    errno        INTEGER,
    message      TEXT,
    ip           TEXT DEFAULT '',
    fingerprint  TEXT DEFAULT '',
    file_name    TEXT DEFAULT '',
    file_size    INTEGER DEFAULT 0,
    card_mask    TEXT DEFAULT '',
    account_name TEXT DEFAULT '',
    created_at   TEXT DEFAULT (datetime('now','localtime'))
  );
`);

// 兼容旧库：解析日志补充请求上下文字段
{
  const cols = db.prepare(`PRAGMA table_info(parse_logs)`).all().map((c) => c.name);
  for (const [name, def] of [
    ['event_kind', `TEXT NOT NULL DEFAULT 'legacy'`],
    ['ip', `TEXT DEFAULT ''`],
    ['fingerprint', `TEXT DEFAULT ''`],
    ['file_name', `TEXT DEFAULT ''`],
    ['file_size', `INTEGER DEFAULT 0`],
    ['card_mask', `TEXT DEFAULT ''`],
    ['account_name', `TEXT DEFAULT ''`],
  ]) {
    if (!cols.includes(name)) db.exec(`ALTER TABLE parse_logs ADD COLUMN ${name} ${def}`);
  }
}

/* =====================  卡密系统  ===================== */

db.exec(`
  CREATE TABLE IF NOT EXISTS cards (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    card_key     TEXT NOT NULL UNIQUE,       -- 卡密哈希（sha256），不存明文
    card_mask    TEXT NOT NULL,              -- 掩码展示串，如 ABCD-****-****-WXYZ
    type         TEXT DEFAULT 'time',         -- time(按时长) / count(按次数) / permanent(永久)
    days         INTEGER DEFAULT 0,          -- 有效天数（type=time）
    total_uses   INTEGER DEFAULT 0,          -- 总可用次数（type=count），0 表示不限
    used_count   INTEGER DEFAULT 0,          -- 已使用次数
    point_value  INTEGER DEFAULT 1,          -- 每次解析扣减的点数
    max_points   INTEGER DEFAULT 0,          -- 总点数上限，0 表示不限
    used_points  INTEGER DEFAULT 0,
    max_file_size INTEGER DEFAULT 0,         -- 单文件大小上限（字节），0 表示不限
    status       TEXT DEFAULT 'unused',       -- unused / active / disabled / expired
    bind_device  INTEGER DEFAULT 0,          -- 是否绑定设备
    bound_fp     TEXT DEFAULT '',            -- 设备指纹哈希
    bound_ip     TEXT DEFAULT '',
    note         TEXT DEFAULT '',
    created_by   TEXT DEFAULT 'admin',
    created_at   TEXT DEFAULT (datetime('now','localtime')),
    activated_at TEXT,
    expires_at   TEXT,
    last_used_at TEXT
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS card_sessions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash   TEXT NOT NULL UNIQUE,       -- 会话 token 的 sha256
    card_id      INTEGER NOT NULL,
    fingerprint  TEXT DEFAULT '',
    ip           TEXT DEFAULT '',
    user_agent   TEXT DEFAULT '',
    expires_at   TEXT NOT NULL,
    created_at   TEXT DEFAULT (datetime('now','localtime')),
    last_seen_at TEXT DEFAULT (datetime('now','localtime'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS card_logs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    card_id    INTEGER,
    action     TEXT,                          -- activate / verify / consume / reject
    ip         TEXT DEFAULT '',
    fingerprint TEXT DEFAULT '',
    message    TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now','localtime'))
  );
`);

db.exec(`CREATE INDEX IF NOT EXISTS idx_card_logs_card ON card_logs(card_id, id DESC)`);

/* ---------- 轻量迁移：为旧库补充新增列 ---------- */

function ensureColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
    console.log(`[迁移] ${table} 表已补充列 ${column}`);
  }
}
ensureColumn('cards', 'max_file_size', 'INTEGER DEFAULT 0');
// 卡密明文（AES-256-GCM 加密）用于后台批量复制；旧库该列为空，历史卡密无法恢复明文
ensureColumn('cards', 'card_plain_enc', "TEXT DEFAULT ''");
db.exec(`CREATE INDEX IF NOT EXISTS idx_card_sessions_card ON card_sessions(card_id)`);

export const cardStmt = {
  insert: db.prepare(`
    INSERT INTO cards (card_key, card_mask, card_plain_enc, type, days, total_uses, point_value, max_points, max_file_size, status, bind_device, note, created_by, expires_at)
    VALUES (@card_key, @card_mask, @card_plain_enc, @type, @days, @total_uses, @point_value, @max_points, @max_file_size, @status, @bind_device, @note, @created_by, @expires_at)
  `),
  list: db.prepare(`SELECT * FROM cards ORDER BY id DESC`),
  get: db.prepare(`SELECT * FROM cards WHERE id = ?`),
  getByHash: db.prepare(`SELECT * FROM cards WHERE card_key = ?`),
  remove: db.prepare(`DELETE FROM cards WHERE id = ?`),
  setStatus: db.prepare(`UPDATE cards SET status = @status WHERE id = @id`),
  activate: db.prepare(`
    UPDATE cards SET status = 'active', activated_at = datetime('now','localtime'), expires_at = @expires_at
    WHERE id = @id
  `),
  consume: db.prepare(`
    UPDATE cards SET used_count = used_count + 1, used_points = used_points + @points,
      last_used_at = datetime('now','localtime')
    WHERE id = @id
  `),
  bind: db.prepare(`UPDATE cards SET bound_fp = @fp, bound_ip = @ip WHERE id = @id`),

  insertSession: db.prepare(`
    INSERT INTO card_sessions (token_hash, card_id, fingerprint, ip, user_agent, expires_at)
    VALUES (@token_hash, @card_id, @fingerprint, @ip, @user_agent, @expires_at)
  `),
  getSession: db.prepare(`SELECT * FROM card_sessions WHERE token_hash = ?`),
  touchSession: db.prepare(`UPDATE card_sessions SET last_seen_at = datetime('now','localtime') WHERE id = @id`),
  removeSession: db.prepare(`DELETE FROM card_sessions WHERE id = ?`),
  removeSessionsByCard: db.prepare(`DELETE FROM card_sessions WHERE card_id = ?`),
  cleanupSessions: db.prepare(`DELETE FROM card_sessions WHERE expires_at < datetime('now','localtime')`),

  insertLog: db.prepare(`
    INSERT INTO card_logs (card_id, action, ip, fingerprint, message)
    VALUES (@card_id, @action, @ip, @fingerprint, @message)
  `),
  recentLogs: db.prepare(`SELECT * FROM card_logs ORDER BY id DESC LIMIT ?`),
  cardLogs: db.prepare(`SELECT * FROM card_logs WHERE card_id = ? ORDER BY id DESC LIMIT ?`),
};


const stmt = {
  insert: db.prepare(`
    INSERT INTO accounts (name, cookie, username, bdstoken, uid, avatar, quota_total, quota_used, status, status_msg, is_default, ua_type, vip_type, svip_expires_on, enabled)
    VALUES (@name, @cookie, @username, @bdstoken, @uid, @avatar, @quota_total, @quota_used, @status, @status_msg, @is_default, @ua_type, @vip_type, @svip_expires_on, @enabled)
  `),
  list: db.prepare(`SELECT * FROM accounts ORDER BY is_default DESC, id ASC`),
  get: db.prepare(`SELECT * FROM accounts WHERE id = ?`),
  remove: db.prepare(`DELETE FROM accounts WHERE id = ?`),
  update: db.prepare(`
    UPDATE accounts SET name=@name, username=@username, bdstoken=@bdstoken, uid=@uid, avatar=@avatar,
      quota_total=@quota_total, quota_used=@quota_used, status=@status, status_msg=@status_msg, ua_type=@ua_type, vip_type=@vip_type, svip_expires_on=@svip_expires_on,
      enabled=@enabled, updated_at=datetime('now','localtime') WHERE id=@id
  `),
  setEnabled: db.prepare(`UPDATE accounts SET enabled=@enabled, updated_at=datetime('now','localtime') WHERE id=@id`),
  updateCookie: db.prepare(`UPDATE accounts SET cookie=@cookie, updated_at=datetime('now','localtime') WHERE id=@id`),
  setDefault: db.prepare(`UPDATE accounts SET is_default = CASE WHEN id=@id THEN 1 ELSE 0 END`),
  markUsed: db.prepare(`UPDATE accounts SET use_count = use_count + 1, last_used_at = datetime('now','localtime') WHERE id=@id`),
  setStatus: db.prepare(`UPDATE accounts SET status=@status, status_msg=@status_msg WHERE id=@id`),
  addLog: db.prepare(`INSERT INTO parse_logs
    (surl, account_id, ok, errno, message, ip, fingerprint, file_name, file_size, card_mask, account_name, event_kind)
    VALUES (@surl, @account_id, @ok, @errno, @message, @ip, @fingerprint, @file_name, @file_size, @card_mask, @account_name, @event_kind)`),
  recentLogs: db.prepare(`SELECT * FROM parse_logs ORDER BY id DESC LIMIT ?`),
  parseRecords: db.prepare(`SELECT id, surl, ip, fingerprint, file_name, file_size, card_mask, account_name, ok, errno, message, created_at
    FROM parse_logs ORDER BY id DESC LIMIT ? OFFSET ?`),
  countParseRecords: db.prepare(`SELECT COUNT(*) AS n FROM parse_logs`),
  parseVolume: db.prepare(`
    SELECT account_id,
      COALESCE(SUM(file_size), 0) AS total_bytes,
      COALESCE(SUM(CASE WHEN date(created_at) = date('now', 'localtime') THEN file_size ELSE 0 END), 0) AS today_bytes
    FROM parse_logs
    WHERE account_id IS NOT NULL AND ok = 1 AND (event_kind = 'link' OR (event_kind = 'legacy' AND (
      message LIKE '生成直链：%' OR message LIKE '批量生成直链：%' OR message LIKE 'VIP 转存成功（%'
    )))
    GROUP BY account_id
  `),
  // 全站解析量：总数 + 最近 24 小时（滚动窗口，非自然日）
  globalVolume: db.prepare(`
    SELECT
      COALESCE(SUM(file_size), 0) AS total_bytes,
      COALESCE(SUM(CASE WHEN created_at >= datetime('now', 'localtime', '-24 hours') THEN file_size ELSE 0 END), 0) AS bytes_24h,
      COALESCE(COUNT(CASE WHEN created_at >= datetime('now', 'localtime', '-24 hours') THEN 1 END), 0) AS count_24h
    FROM parse_logs
    WHERE ok = 1 AND (event_kind = 'link' OR (event_kind = 'legacy' AND (
      message LIKE '生成直链：%' OR message LIKE '批量生成直链：%' OR message LIKE 'VIP 转存成功（%'
    )))
  `),
};

/** 全站解析量统计：总解析字节、24 小时字节与次数 */
export function globalParseVolume() {
  const row = stmt.globalVolume.get();
  return {
    totalBytes: Number(row.total_bytes),
    bytes24h: Number(row.bytes_24h),
    count24h: Number(row.count_24h),
  };
}

/** 对外返回时抹掉 cookie 密文，只暴露掩码 */
export function maskCookie(cookie) {
  const c = String(cookie || '');
  if (!c) return '';
  const parts = c.split(';').map((s) => s.trim()).filter(Boolean);
  const bduss = parts.find((p) => p.startsWith('BDUSS='));
  if (!bduss) {
    // 无 BDUSS 时只显示字段名，不泄露任何值
    const keys = parts.map((p) => p.split('=')[0]).filter(Boolean);
    return keys.length ? `${keys.join(', ')}（无 BDUSS）` : '（空）';
  }
  const v = bduss.slice(6);
  if (v.length <= 8) return `BDUSS=****`;
  return `BDUSS=${v.slice(0, 4)}****${v.slice(-4)}`;
}

export function publicAccount(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    username: row.username || '',
    uid: row.uid,
    avatar: row.avatar,
    bdstoken: row.bdstoken || '',
    // row.cookie 是密文，需解密后再掩码，否则会泄露密文片段
    cookieMask: maskCookie(decryptCookie(row.cookie)),
    quotaTotal: row.quota_total,
    quotaUsed: row.quota_used,
    status: row.status,
    statusMsg: row.status_msg,
    lastFailure: row.status === 'verify_required' ? db.prepare('SELECT created_at, errno FROM parse_logs WHERE account_id=? AND ok=0 ORDER BY id DESC LIMIT 1').get(row.id) : null,
    uaType: row.ua_type || 'browser',
    vipType: row.vip_type === undefined || row.vip_type === null ? -1 : Number(row.vip_type),
    enabled: row.enabled === undefined || row.enabled === null ? true : !!row.enabled,
    svipExpiresOn: row.svip_expires_on || '',
    role: row.role || 'all',
    isDefault: !!row.is_default,
    useCount: row.use_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at,
  };
}

export function listAccounts() {
  return stmt.list.all().map(publicAccount);
}

export function getAccount(id) {
  return stmt.get.get(id);
}

export function getAccountCookie(id) {
  const row = stmt.get.get(id);
  if (!row) return null;
  return decryptCookie(row.cookie);
}

export function createAccount({ name, cookie, username = '', bdstoken = '', uid = '', avatar = '', quota_total = 0, quota_used = 0, status = 'unknown', status_msg = '', is_default = 0, ua_type = 'browser', vip_type = -1, svip_expires_on = '', enabled = 1 }) {
  const info = stmt.insert.run({
    name,
    cookie: encryptCookie(cookie),
    username,
    bdstoken,
    uid,
    avatar,
    quota_total,
    quota_used,
    status,
    status_msg,
    is_default,
    ua_type,
    vip_type,
    svip_expires_on,
    enabled,
  });
  return publicAccount(stmt.get.get(info.lastInsertRowid));
}

export function updateAccount(id, patch) {
  const row = stmt.get.get(id);
  if (!row) return null;
  const merged = {
    id,
    name: patch.name ?? row.name,
    username: patch.username ?? row.username ?? '',
    bdstoken: patch.bdstoken ?? row.bdstoken,
    uid: patch.uid ?? row.uid,
    avatar: patch.avatar ?? row.avatar,
    quota_total: patch.quota_total ?? row.quota_total,
    quota_used: patch.quota_used ?? row.quota_used,
    status: patch.status ?? row.status,
    status_msg: patch.status_msg ?? row.status_msg,
    ua_type: patch.ua_type ?? row.ua_type ?? 'browser',
    vip_type: patch.vip_type ?? row.vip_type ?? -1,
    svip_expires_on: patch.svip_expires_on ?? row.svip_expires_on ?? '',
    enabled: patch.enabled === undefined ? (row.enabled === undefined || row.enabled === null ? 1 : row.enabled) : (patch.enabled ? 1 : 0),
  };
  stmt.update.run(merged);
  if (patch.cookie) stmt.updateCookie.run({ id, cookie: encryptCookie(patch.cookie) });
  return publicAccount(stmt.get.get(id));
}

export function deleteAccount(id) {
  const row = stmt.get.get(id);
  if (!row) return false;
  stmt.remove.run(id);
  return true;
}

export function setDefaultAccount(id) {
  stmt.setDefault.run({ id });
  return publicAccount(stmt.get.get(id));
}

/** 选取可用账号：优先默认账号，其次任意 status=ok 的账号 */
export function pickAccount(preferredId = null) {
  if (preferredId) {
    const row = stmt.get.get(preferredId);
    if (row) return row;
  }
  // 只在启用账号中选取；默认账号若处于异常状态则跳过，避免每次解析都撞同一个坏 Cookie
  const defaultRow = db
    .prepare(`SELECT * FROM accounts WHERE is_default = 1 AND enabled = 1 AND status != 'error' LIMIT 1`)
    .get();
  if (defaultRow) return defaultRow;
  const okRow = db.prepare(`SELECT * FROM accounts WHERE status = 'ok' AND enabled = 1 ORDER BY id ASC LIMIT 1`).get();
  if (okRow) return okRow;
  return db.prepare(`SELECT * FROM accounts WHERE enabled = 1 ORDER BY id ASC LIMIT 1`).get() || null;
}

/** 启用 / 停用单个账号 */
export function setAccountEnabled(id, enabled) {
  const info = stmt.setEnabled.run({ id, enabled: enabled ? 1 : 0 });
  if (info.changes === 0) return null;
  return publicAccount(stmt.get.get(id));
}

/**
 * 角色过滤的选号内核：默认账号优先、status=ok 次之，再按启用与角色筛选
 * @param {'browse'|'download'|null} purpose 用途；null = 不过滤角色（兼容旧逻辑）
 */
function pickByRole(purpose, excludeIds = []) {
  const rows = db
    .prepare(`
      SELECT * FROM accounts
      WHERE enabled = 1 AND status IS NOT 'verify_required'
        ${purpose ? `AND role IN ('all', '${purpose}')` : ''}
      ORDER BY is_default DESC,
        CASE status WHEN 'ok' THEN 0 ELSE 1 END,
        id ASC
    `)
    .all();
  return rows.find((r) => !excludeIds.includes(r.id)) || null;
}

/**
 * 按用途选号：browse=获取文件列表，download=生成下载直链。
 * 兼容旧逻辑：全部账号都是 all 时与原 pickAccount 行为一致。
 */
export function pickAccountFor(purpose, preferredId = null) {
  // 显式指定账号时尊重选择，但要求启用且角色匹配；不符返回 null 让上层报错
  if (preferredId) {
    const row = stmt.get.get(preferredId);
    if (row && row.enabled && row.status !== 'verify_required' && (!purpose || ['all', purpose].includes(row.role || 'all'))) return row;
    return null;
  }
  return pickByRole(purpose);
}

/**
 * 选取账号（排除指定 id）：默认账号优先、有效账号次之，用于解析失败的自动切换
 */
export function pickAccountExcluding(excludeIds = [], purpose = null) {
  return pickByRole(purpose, excludeIds);
}

/** 修改账号角色（all/browse/download） */
export function setAccountRole(id, role) {
  if (!['all', 'browse', 'download'].includes(role)) return null;
  db.prepare(`UPDATE accounts SET role = ?, updated_at = datetime('now','localtime') WHERE id = ?`).run(role, id);
  return publicAccount(stmt.get.get(id));
}

export function markAccountUsed(id) {
  stmt.markUsed.run({ id });
}

export function setAccountStatus(id, status, statusMsg = '') {
  stmt.setStatus.run({ id, status, status_msg: statusMsg });
}

export function addLog({
  surl,
  account_id,
  ok,
  errno = null,
  message = '',
  ip = '',
  fingerprint = '',
  file_name = '',
  file_size = 0,
  card_mask = '',
  account_name = '',
  event_kind = 'other',
}) {
  stmt.addLog.run({
    surl: surl || '',
    account_id: account_id || null,
    ok: ok ? 1 : 0,
    errno,
    message,
    ip: ip || '',
    fingerprint: fingerprint || '',
    file_name: file_name || '',
    file_size: Number(file_size) || 0,
    card_mask: card_mask || '',
    account_name: account_name || '',
    event_kind,
  });
}

export function recentLogs(limit = 30) {
  return stmt.recentLogs.all(limit);
}

/** 后台解析记录（分页） */
export function parseRecords(limit = 20, offset = 0) {
  return stmt.parseRecords.all(limit, offset);
}

export function countParseRecords() {
  return stmt.countParseRecords.get().n;
}

/** 按账号聚合解析流量：累计字节 + 当天（本地时区）字节 */
export function accountParseVolume() {
  const map = new Map();
  for (const row of stmt.parseVolume.all()) {
    map.set(Number(row.account_id), { totalBytes: Number(row.total_bytes), todayBytes: Number(row.today_bytes) });
  }
  return map;
}

/* =====================  管理后台：管理员 / 会话 / 站点设置  ===================== */

db.exec(`
  CREATE TABLE IF NOT EXISTS admins (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at    TEXT DEFAULT (datetime('now','localtime')),
    updated_at    TEXT DEFAULT (datetime('now','localtime'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS admin_sessions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash   TEXT NOT NULL UNIQUE,
    admin_id     INTEGER NOT NULL,
    ip           TEXT DEFAULT '',
    user_agent   TEXT DEFAULT '',
    expires_at   TEXT NOT NULL,
    created_at   TEXT DEFAULT (datetime('now','localtime')),
    last_seen_at TEXT DEFAULT (datetime('now','localtime'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL DEFAULT '',
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  );
`);

db.exec(`CREATE INDEX IF NOT EXISTS idx_admin_sessions_admin ON admin_sessions(admin_id)`);

/** 站点设置默认值（白名单：只有这里列出的键才会被读写） */
export const DEFAULT_SETTINGS = Object.freeze({
  site_name: '网盘解析站',
  site_desc: '百度网盘分享链接解析，生成临时下载直链。',
  announcement: '',
  card_required: '1',
  footer_text: '仅供学习交流，请遵守《百度网盘用户服务协议》。',
  // 代理设置（控制面使用，下载直连）
  proxy_url: '',      // http(s)://[user:pass@]host:port 或 socks5://...
  proxy_enabled: '0', // '1' 启用 / '0' 停用
  // 节流设置（全局控制面请求最小间隔，毫秒）
  throttle_ms: '5000', // 默认 5 秒，0 关闭节流
});

/** 公开给未登录访客的设置（不含任何敏感项） */
const PUBLIC_SETTING_KEYS = ['site_name', 'site_desc', 'announcement', 'card_required', 'footer_text'];

export function getSettings() {
  const rows = db.prepare(`SELECT key, value FROM settings`).all();
  const saved = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return { ...DEFAULT_SETTINGS, ...saved };
}

export function getPublicSettings() {
  const all = getSettings();
  return Object.fromEntries(PUBLIC_SETTING_KEYS.map((k) => [k, all[k]]));
}

export function setSettings(patch) {
  const allowed = Object.keys(DEFAULT_SETTINGS);
  const upsert = db.prepare(`
    INSERT INTO settings (key, value, updated_at) VALUES (@key, @value, datetime('now','localtime'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `);
  const tx = db.transaction((entries) => {
    for (const [key, value] of entries) upsert.run({ key, value: String(value ?? '') });
  });
  const entries = Object.entries(patch || {}).filter(
    ([k, v]) => allowed.includes(k) && v !== undefined && v !== null
  );
  tx(entries);
  return getSettings();
}

export function getSettingBool(key, fallback = false) {
  const row = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(key);
  if (!row) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(row.value).toLowerCase());
}

/* ---------- 管理员密码哈希（scrypt + 固定时间比较） ---------- */

export function hashPassword(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(plain), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(plain, stored) {
  try {
    const [salt, hashHex] = String(stored).split(':');
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(String(plain), salt, expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

/** 首次启动创建默认管理员；可通过环境变量覆盖 */
export function ensureDefaultAdmin() {
  const n = db.prepare(`SELECT COUNT(*) AS n FROM admins`).get().n;
  if (n > 0) return { created: false };
  const username = process.env.BP_ADMIN_USER || 'admin';
  const password = process.env.BP_ADMIN_PASSWORD || 'admin123';
  db.prepare(`INSERT INTO admins (username, password_hash) VALUES (?, ?)`).run(
    username,
    hashPassword(password)
  );
  return {
    created: true,
    username,
    password,
    isDefault: !process.env.BP_ADMIN_PASSWORD,
  };
}

export function getAdminByUsername(username) {
  return db.prepare(`SELECT * FROM admins WHERE username = ?`).get(String(username || ''));
}

export function getAdminById(id) {
  return db.prepare(`SELECT * FROM admins WHERE id = ?`).get(id);
}

export function updateAdminPassword(id, newPassword) {
  db.prepare(`UPDATE admins SET password_hash = ?, updated_at = datetime('now','localtime') WHERE id = ?`).run(
    hashPassword(newPassword),
    id
  );
  // 改密后吊销该管理员所有会话
  db.prepare(`DELETE FROM admin_sessions WHERE admin_id = ?`).run(id);
}

/* ---------- 管理员会话 ---------- */

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function createAdminSession(adminId, req) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_TTL_MS);
  db.prepare(`
    INSERT INTO admin_sessions (token_hash, admin_id, ip, user_agent, expires_at)
    VALUES (@token_hash, @admin_id, @ip, @user_agent, @expires_at)
  `).run({
    token_hash: crypto.createHash('sha256').update(token).digest('hex'),
    admin_id: adminId,
    ip: String(req?.ip || req?.socket?.remoteAddress || ''),
    user_agent: String(req?.get?.('user-agent') || '').slice(0, 300),
    expires_at: expires.toISOString().replace('T', ' ').slice(0, 19),
  });
  return { token, expiresAt: expires.toISOString(), maxAge: SESSION_TTL_MS };
}

export function verifyAdminSession(token) {
  if (!token) return null;
  const hash = crypto.createHash('sha256').update(String(token)).digest('hex');
  const row = db.prepare(`SELECT * FROM admin_sessions WHERE token_hash = ?`).get(hash);
  if (!row) return null;
  if (new Date(row.expires_at.replace(' ', 'T') + 'Z').getTime() < Date.now()) {
    db.prepare(`DELETE FROM admin_sessions WHERE id = ?`).run(row.id);
    return null;
  }
  const admin = getAdminById(row.admin_id);
  if (!admin) return null;
  db.prepare(`UPDATE admin_sessions SET last_seen_at = datetime('now','localtime') WHERE id = ?`).run(row.id);
  return { session: row, admin };
}

export function deleteAdminSession(token) {
  if (!token) return;
  const hash = crypto.createHash('sha256').update(String(token)).digest('hex');
  db.prepare(`DELETE FROM admin_sessions WHERE token_hash = ?`).run(hash);
}

export function cleanupAdminSessions() {
  db.prepare(`DELETE FROM admin_sessions WHERE expires_at < datetime('now','localtime')`).run();
}

/* =====================  VIP 转存  ===================== */

/** 记录转存日志 */
export function addTransferLog({ account_id, share_surl, share_fs_id, target_fs_id, dlink = '', status = 'pending', error_msg = '' }) {
  db.prepare(`
    INSERT INTO transfer_logs (account_id, share_surl, share_fs_id, target_fs_id, dlink, status, error_msg)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(account_id, share_surl, share_fs_id, target_fs_id, dlink, status, error_msg);
}

/** 增加账号今日转存次数（同时更新 last_transfer_at） */
export function updateAccountTransferCount(accountId) {
  const today = new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD
  const row = db.prepare(`SELECT last_transfer_at, transfer_count FROM accounts WHERE id = ?`).get(accountId);

  if (!row) return;

  // 检查是否跨天，如果跨天则重置计数
  let count = row.transfer_count || 0;
  const lastDate = row.last_transfer_at ? row.last_transfer_at.split(' ')[0] : '';

  if (lastDate !== today) {
    count = 0; // 重置计数
  }

  db.prepare(`
    UPDATE accounts
    SET transfer_count = ?, last_transfer_at = datetime('now','localtime')
    WHERE id = ?
  `).run(count + 1, accountId);
}

/** 获取转存日志（后台查看） */
export function getTransferLogs(limit = 50, offset = 0) {
  return db.prepare(`
    SELECT tl.*, a.name as account_name
    FROM transfer_logs tl
    LEFT JOIN accounts a ON tl.account_id = a.id
    ORDER BY tl.created_at DESC
    LIMIT ? OFFSET ?
  `).all(limit, offset);
}

export function countTransferLogs() {
  return db.prepare(`SELECT COUNT(*) as n FROM transfer_logs`).get().n;
}

/** VIP 转存统计 */
export function getTransferStats() {
  const totals = db.prepare(`
    SELECT 
      COUNT(*) as total,
      SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed,
      COUNT(DISTINCT account_id) as account_count
    FROM transfer_logs
  `).get();

  const today = db.prepare(`
    SELECT COUNT(*) as today
    FROM transfer_logs
    WHERE DATE(created_at) = DATE('now','localtime')
  `).get();

  return {
    total: totals.total,
    completed: totals.completed,
    failed: totals.failed,
    accountCount: totals.account_count,
    today: today.today,
  };
}
