/**
 * SSH 环境探测（连接信息走环境变量，避免凭据入库）
 * 用法: BP_SSH_HOST=... BP_SSH_PORT=... BP_SSH_USER=... BP_SSH_PASS=... node scripts/ssh-probe.mjs
 */
import { readFileSync } from 'node:fs';
import { Client } from 'ssh2';

const cfg = {
  host: process.env.BP_SSH_HOST,
  port: Number(process.env.BP_SSH_PORT || 22),
  username: process.env.BP_SSH_USER || 'root',
  password: process.env.BP_SSH_PASS,
  readyTimeout: 20000,
};
if (!cfg.host || !cfg.password) {
  console.error('缺少 BP_SSH_HOST / BP_SSH_PASS 环境变量');
  process.exit(1);
}

const conn = new Client();
const cmds = [
  ['系统', 'cat /etc/os-release 2>/dev/null | head -2 || uname -a'],
  ['CPU/内存', "nproc; free -m | head -2"],
  ['磁盘', 'df -h / | tail -1'],
  ['Node', 'node -v 2>/dev/null || echo 无'],
  ['npm', 'npm -v 2>/dev/null || echo 无'],
  ['git', 'git --version 2>/dev/null || echo 无'],
  ['已用端口3000', "ss -tlnp | grep ':3000' || echo 空闲"],
  ['已有部署目录', 'ls -d /opt/baidu-pan-parser /root/baidu-pan-parser 2>/dev/null || echo 无'],
  ['pm2', 'pm2 -v 2>/dev/null || echo 无'],
];

conn.on('ready', () => {
  let i = 0;
  const next = () => {
    if (i >= cmds.length) { conn.end(); return; }
    const [label, cmd] = cmds[i++];
    conn.exec(cmd, (err, stream) => {
      if (err) { console.log(`${label}: exec error ${err.message}`); return next(); }
      let out = '';
      stream.on('data', (d) => { out += d.toString(); });
      stream.stderr.on('data', (d) => { out += d.toString(); });
      stream.on('close', () => {
        console.log(`\n===== ${label} =====`);
        console.log(out.trim().slice(0, 500));
        next();
      });
    });
  };
  next();
});
conn.on('error', (err) => {
  console.error('SSH 连接失败:', err.message);
  process.exit(1);
});
conn.connect(cfg);
