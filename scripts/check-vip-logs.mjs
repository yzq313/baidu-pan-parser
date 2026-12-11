import { Client } from 'ssh2';

const conn = new Client();
conn.on('ready', () => {
  conn.exec('pm2 logs baidu-pan-parser --lines 50 --nostream 2>/dev/null | grep -A 2 "parse/vip\\|POST.*vip\\|VIP\\|Error" | tail -30', (err, stream) => {
    if (err) {
      console.error('Error:', err.message);
      conn.end();
      return;
    }
    let out = '';
    stream.on('data', d => out += d);
    stream.on('close', () => {
      console.log('=== 最近 VIP 解析日志 ===\n');
      console.log(out || '(无日志)');
      conn.end();
    });
  });
});
conn.connect({
  host: '154.12.40.155',
  port: 14199,
  username: 'root',
  password: 'epsyDROF3522',
});
