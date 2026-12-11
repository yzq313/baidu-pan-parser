import { Client } from 'ssh2';
const conn = new Client();
conn.on('ready', async () => {
  conn.exec('cat /root/baidu-pan-parser/.env', (err, stream) => {
    if (err) { console.error(err.message); conn.end(); return; }
    let out = '';
    stream.on('data', d => out += d);
    stream.on('close', () => {
      console.log('=== 服务器 .env 文件 ===');
      console.log(out);
      conn.end();
    });
  });
});
conn.connect({ host: '154.12.40.155', port: 14199, username: 'root', password: 'epsyDROF3522' });
