import { Client } from 'ssh2';
const conn = new Client();
conn.on('ready', () => {
  conn.exec('cd /opt/baidu-pan-parser && node -e "import(\'./server/db.js\').then(m => { const logs = m.recentLogs(20); for (const l of logs) { if (!l.ok) console.log(JSON.stringify({t: l.created_at, errno: l.errno, msg: l.message.slice(0,100), acc: l.account_name})); } })" 2>&1', (err, stream) => {
    if (err) { console.error(err.message); conn.end(); return; }
    let out = '';
    stream.on('data', d => out += d);
    stream.stderr.on('data', d => out += d);
    stream.on('close', () => { console.log(out); conn.end(); });
  });
})
.on('error', e => console.error('SSH error:', e.message));
conn.connect({ host: '154.12.40.155', port: 14199, username: 'root', password: 'epsyDROF3522' });
