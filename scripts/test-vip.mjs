import { Client } from 'ssh2';

const conn = new Client();
conn.on('ready', () => {
  // 直接检查 PM2 状态
  conn.exec('pm2 status 2>&1 | grep baidu-pan-parser', (err, stream) => {
    if (err) {
      console.error('Error:', err.message);
      conn.end();
      return;
    }
    let out = '';
    stream.on('data', d => out += d);
    stream.on('close', () => {
      console.log('=== PM2 状态 ===');
      console.log(out);
      
      // 再检查一遍日志尾部
      conn.exec('tail -20 /root/.pm2/logs/baidu-pan-parser-error.log 2>&1', (err2, stream2) => {
        if (err2) {
          conn.end();
          return;
        }
        let out2 = '';
        stream2.on('data', d => out2 += d);
        stream2.on('close', () => {
          console.log('\n=== 错误日志（最后 20 行） ===');
          console.log(out2 || '(无错误)');
          conn.end();
        });
      });
    });
  });
});
conn.connect({
  host: '154.12.40.155',
  port: 14199,
  username: 'root',
  password: 'epsyDROF3522',
});
