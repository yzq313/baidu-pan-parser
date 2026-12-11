import { Client } from 'ssh2';

const conn = new Client();

function runCommand(cmd) {
  return new Promise((resolve, reject) => {
    conn.exec(cmd, (err, stream) => {
      if (err) return reject(err);
      let out = '', errOut = '';
      stream.on('data', d => out += d);
      stream.stderr.on('data', d => errOut += d);
      stream.on('close', (code) => resolve({ code, out, errOut }));
    });
  });
}

conn.on('ready', async () => {
  console.log('✓ SSH 已连接到 154.12.40.155:14199\n');

  // 1. 更新 .env 文件（如果行已存在则替换，否则追加）
  const r1 = await runCommand(
    `cd /root/baidu-pan-parser && ` +
    `if grep -q "^BP_MIN_INTERVAL_MS=" .env 2>/dev/null; then ` +
    `  sed -i 's/^BP_MIN_INTERVAL_MS=.*/BP_MIN_INTERVAL_MS=5000/' .env; ` +
    `else ` +
    `  echo "BP_MIN_INTERVAL_MS=5000" >> .env; ` +
    `fi && echo "=== .env 文件内容 ===" && cat .env`
  );
  console.log(r1.out);

  // 2. pm2 重启并更新环境变量
  console.log('\n=== pm2 restart --update-env ===');
  const r2 = await runCommand('pm2 restart baidu-pan-parser --update-env');
  console.log(r2.out);
  if (r2.errOut) console.log('stderr:', r2.errOut);

  // 3. 等待 3 秒让服务完全启动
  console.log('\n等待服务启动...');
  await new Promise(r => setTimeout(r, 3000));
  
  // 4. 查看最近 20 行日志
  console.log('\n=== pm2 logs (最近 20 行) ===');
  const r3 = await runCommand('pm2 logs baidu-pan-parser --lines 20 --nostream');
  console.log(r3.out);
  if (r3.errOut) console.log(r3.errOut);

  // 5. 健康检查
  console.log('\n=== 健康检查 ===');
  const r4 = await runCommand('curl -s http://127.0.0.1:3000/api/health');
  console.log(r4.out);

  console.log('\n✓ 节流间隔已设置为 5000ms (5 秒)，服务已重启');
  conn.end();
});

conn.on('error', (err) => {
  console.error('SSH 连接错误:', err.message);
  process.exit(1);
});

conn.connect({
  host: process.env.BP_SSH_HOST || '154.12.40.155',
  port: Number(process.env.BP_SSH_PORT) || 14199,
  username: process.env.BP_SSH_USER || 'root',
  password: process.env.BP_SSH_PASS || 'epsyDROF3522',
});
