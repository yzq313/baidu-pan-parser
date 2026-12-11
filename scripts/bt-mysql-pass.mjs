/**
 * 从宝塔面板读取 MySQL root 密码
 */
import { Client } from 'ssh2';

const cfg = {
  host: process.env.BP_SSH_HOST,
  port: Number(process.env.BP_SSH_PORT || 22),
  username: process.env.BP_SSH_USER || 'root',
  password: process.env.BP_SSH_PASS,
  readyTimeout: 20000,
};

const PY_SCRIPT = `import sys
sys.path.insert(0, '/www/server/panel/class')
sys.path.insert(0, '/www/server/panel')
try:
    from public import M
    pwd = M('config').where('id=?', (1,)).getField('mysql_root')
    print('BT_ROOT_PASS:', pwd)
except Exception as e:
    print('ERR1:', e)
    # 备用：直接读 panel sqlite
    try:
        import sqlite3
        con = sqlite3.connect('/www/server/panel/data/default.db')
        row = con.execute("select mysql_root from config limit 1").fetchone()
        print('SQLITE_ROOT_PASS:', row[0])
    except Exception as e2:
        print('ERR2:', e2)
`;

const conn = new Client();
conn.on('ready', () => {
  const cmd = `cd /www/server/panel && python3 - << 'PYEOF'\n${PY_SCRIPT}\nPYEOF`;
  conn.exec(cmd, (e, s) => {
    let out = '';
    s.on('data', (d) => (out += d));
    s.stderr.on('data', (d) => (out += d));
    s.on('close', () => {
      console.log(out.trim().slice(0, 400));
      conn.end();
    });
  });
});
conn.on('error', (e) => { console.error('SSH 失败:', e.message); process.exit(1); });
conn.connect(cfg);
