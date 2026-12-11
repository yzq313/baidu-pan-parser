/**
 * 服务器 MySQL 初始化：建库、建用户、验证
 * 凭据走环境变量 BP_SSH_*
 */
import { Client } from 'ssh2';

const cfg = {
  host: process.env.BP_SSH_HOST,
  port: Number(process.env.BP_SSH_PORT || 22),
  username: process.env.BP_SSH_USER || 'root',
  password: process.env.BP_SSH_PASS,
  readyTimeout: 20000,
};
const DB_PASS = process.env.BP_DB_PASS;
const MYSQL_ROOT = process.env.BP_MYSQL_ROOT_PASS || '';
const rootPrefix = MYSQL_ROOT ? `mysql -uroot -p'${MYSQL_ROOT}' -e "` : `mysql -e "`;
if (!cfg.host || !cfg.password || !DB_PASS) {
  console.error('缺少 BP_SSH_HOST / BP_SSH_PASS / BP_DB_PASS');
  process.exit(1);
}

const conn = new Client();
const cmds = [
  ['建库', `${rootPrefix}CREATE DATABASE IF NOT EXISTS baidu_pan CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"`],
  ['建用户', `${rootPrefix}CREATE USER IF NOT EXISTS 'baidupan'@'localhost' IDENTIFIED BY '${DB_PASS}'; GRANT ALL PRIVILEGES ON baidu_pan.* TO 'baidupan'@'localhost'; FLUSH PRIVILEGES;"`],
  ['验证', `mysql -u baidupan -p'${DB_PASS}' -e "SELECT VERSION(); SHOW DATABASES LIKE 'baidu_pan';"`],
];
let i = 0;
const next = () => {
  if (i >= cmds.length) return conn.end();
  const [label, cmd] = cmds[i++];
  conn.exec(cmd, (e, s) => {
    let out = '';
    s.on('data', (d) => (out += d));
    s.stderr.on('data', (d) => (out += d));
    s.on('close', () => {
      console.log(`=== ${label} ===`);
      console.log(out.trim().slice(0, 300) || '(无输出)');
      next();
    });
  });
};
conn.on('ready', next);
conn.on('error', (e) => { console.error('SSH 失败:', e.message); process.exit(1); });
conn.connect(cfg);
