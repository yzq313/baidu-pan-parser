/**
 * 一键部署：上传 tar -> 解压 -> npm install -> pm2 启动 -> 健康检查
 * 凭据走环境变量：BP_SSH_HOST / BP_SSH_PORT / BP_SSH_USER / BP_SSH_PASS
 * 部署成功后自动发布 GitHub Release
 */
import { execFileSync, exec } from 'node:child_process';
import fs from 'node:fs';
import { Client } from 'ssh2';
import { promisify } from 'node:util';

const execAsync = promisify(exec);

const cfg = {
  host: process.env.BP_SSH_HOST,
  port: Number(process.env.BP_SSH_PORT || 22),
  username: process.env.BP_SSH_USER || 'root',
  password: process.env.BP_SSH_PASS,
  readyTimeout: 20000,
};
if (!cfg.host || !cfg.password) {
  console.error('缺少 BP_SSH_HOST / BP_SSH_PASS');
  process.exit(1);
}

const TAR = '/tmp/baidu-pan-deploy.tar.gz';
const REMOTE_DIR = '/opt/baidu-pan-parser';
const APP_PORT = process.env.BP_PORT || 3000;

function localTar() {
  try { fs.unlinkSync(TAR); } catch {}
  execFileSync('git', ['archive', 'HEAD', '-o', TAR]);
  console.log(`本地打包完成: ${fs.statSync(TAR).size} bytes`);
}

function run(conn, cmd, timeoutMs = 120000) {
  return new Promise((resolve) => {
    conn.exec(cmd, (err, stream) => {
      if (err) return resolve({ code: -1, out: err.message });
      let out = '';
      const timer = setTimeout(() => { stream.close(); }, timeoutMs);
      stream.on('data', (d) => { out += d.toString(); });
      stream.stderr.on('data', (d) => { out += d.toString(); });
      stream.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
    });
  });
}

function sftpUpload(conn, local, remote) {
  return new Promise((resolve, reject) => {
    conn.sftp((err, sftp) => {
      if (err) return reject(err);
      const ws = sftp.createWriteStream(remote);
      ws.on('error', reject);
      ws.on('close', () => resolve());
      fs.createReadStream(local).pipe(ws);
    });
  });
}

localTar();

const conn = new Client();
conn.on('ready', async () => {
  try {
    console.log('已连接服务器，开始部署…');

    let r = await run(conn, `mkdir -p ${REMOTE_DIR} && echo ok`);
    if (r.code !== 0) throw new Error(`创建目录失败: ${r.out}`);

    await sftpUpload(conn, TAR, `${REMOTE_DIR}/deploy.tar.gz`);
    console.log('tar 上传完成');

    const steps = [
      ['解压代码', `cd ${REMOTE_DIR} && tar xzf deploy.tar.gz && rm -f deploy.tar.gz && ls | head -3`],
      ['安装依赖', `cd ${REMOTE_DIR} && npm install --omit=dev --no-audit --no-fund 2>&1 | tail -2`, 300000],
      ['清理旧进程', `cd ${REMOTE_DIR} && (pm2 delete baidu-pan-parser 2>/dev/null; true) && echo cleared`],
      ['pm2 启动', `cd ${REMOTE_DIR} && PORT=${APP_PORT} pm2 start server/index.js --name baidu-pan-parser --time && pm2 save 2>&1 | tail -1`],
      ['pm2 开机自启', `pm2 startup 2>&1 | tail -1 || true`],
      ['健康检查', `sleep 2 && curl -s http://localhost:${APP_PORT}/api/health`],
    ];

    for (const [label, cmd, timeout] of steps) {
      r = await run(conn, cmd, timeout || 120000);
      console.log(`\n===== ${label} (exit=${r.code}) =====`);
      console.log(r.out.trim().slice(0, 600) || '(无输出)');
      if (r.code !== 0 && !label.includes('自启')) {
        throw new Error(`${label} 失败`);
      }
    }

    console.log(`\n部署完成: http://${cfg.host}:${APP_PORT}`);

    // 部署成功后自动发布 GitHub Release
    try {
      console.log('\n📦 自动发布 GitHub Release...');
      const { spawn } = require('child_process');
      const release = spawn('node', ['scripts/release-latest.mjs'], {
        cwd: __dirname,
        stdio: 'inherit',
        shell: true,
      });
      release.on('close', (code) => {
        if (code !== 0) {
          console.warn('发布 GitHub Release 失败（不影响部署）');
        } else {
          console.log('✅ GitHub Release 发布成功');
        }
      });
    } catch (e) {
      console.warn('发布 GitHub Release 失败（不影响部署）:', e.message);
    }

    conn.end();
  } catch (err) {
    console.error('部署失败:', err.message);
    conn.end();
    process.exit(1);
  }
});
conn.on('error', (err) => {
  console.error('SSH 连接失败:', err.message);
  process.exit(1);
});
conn.connect(cfg);
