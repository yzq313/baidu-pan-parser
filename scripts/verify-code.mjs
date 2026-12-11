import { Client } from 'ssh2';

const conn = new Client();
conn.on('ready', () => {
  conn.exec('grep -n "getCardById" /opt/baidu-pan-parser/server/routes/parse.js 2>&1', (err, stream) => {
    if (err) {
      console.error('Error:', err.message);
      conn.end();
      return;
    }
    let out = '';
    stream.on('data', d => out += d);
    stream.on('close', () => {
      console.log('=== 验证部署的代码 ===');
      console.log(out || '(未找到)');
      
      if (out.includes('getCardById')) {
        console.log('\n✅ 最新代码已部署（包含 getCardById）');
      } else {
        console.log('\n❌ 旧代码仍在运行');
      }
      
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
