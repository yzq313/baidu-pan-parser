import { Client } from 'ssh2';

const conn = new Client();
conn.on('ready', () => {
  conn.exec('tail -100 /root/.pm2/logs/baidu-pan-parser-out.log /root/.pm2/logs/baidu-pan-parser-error.log 2>/dev/null', (err, stream) => {
    if (err) {
      console.error('Error:', err.message);
      conn.end();
      return;
    }
    let out = '';
    stream.on('data', d => out += d);
    stream.on('close', () => {
      console.log(out);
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
