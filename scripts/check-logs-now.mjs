import { Client } from 'ssh2';
const conn = new Client();
conn.on('ready', () => {
  conn.exec(`cd /opt/baidu-pan-parser && node -e "
import('./server/db.js').then(m => {
  console.log('=== 最近 20 条解析日志 ===');
  for (const l of m.recentLogs(20)) {
    if (String(l.message).includes('Cookie')) {
      console.log(JSON.stringify({
        time: l.created_at,
        ok: l.ok,
        errno: l.errno,
        message: String(l.message).slice(0, 120),
        account: l.account_id,
      }, null, 1));
    }
  }
})
" 2>&1`, (err, stream) => {
    if (err) { console.error(err.message); conn.end(); return; }
    let out = '';
    stream.on('data', d => out += d);
    stream.stderr.on('data', d => out += d);
    stream.on('close', () => { console.log(out); conn.end(); });
  });
});
conn.connect({ host: '154.12.40.155', port: 14199, username: 'root', password: 'epsyDROF3522' });
