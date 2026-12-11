import { Client } from 'ssh2';

const conn = new Client();
conn.on('ready', () => {
  conn.exec('pm2 logs baidu-pan-parser --lines 30 --nostream', (err, stream) => {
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
