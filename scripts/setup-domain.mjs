/**
 * 绑定域名：nginx 反代 hi.chatbro.top -> 127.0.0.1:3000 + acme.sh HTTPS
 * 凭据走环境变量（BP_SSH_*）
 */
import { Client } from 'ssh2';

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
const DOMAIN = process.env.BP_DOMAIN || 'hi.chatbro.top';
const APP_PORT = process.env.BP_PORT || 3000;

function run(conn, cmd, timeoutMs = 180000) {
  return new Promise((resolve) => {
    conn.exec(cmd, (err, stream) => {
      if (err) return resolve({ code: -1, out: err.message });
      let out = '';
      const timer = setTimeout(() => stream.close(), timeoutMs);
      stream.on('data', (d) => { out += d.toString(); });
      stream.stderr.on('data', (d) => { out += d.toString(); });
      stream.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
    });
  });
}

const NGINX_CONF = `
server {
    listen 80;
    server_name ${DOMAIN};
    access_log /www/wwwlogs/${DOMAIN}.access.log;
    error_log /www/wwwlogs/${DOMAIN}.error.log;

    # ACME http-challenge
    location /.well-known/acme-challenge/ {
        root /www/wwwroot/${DOMAIN}/.acme;
    }

    location / {
        proxy_pass http://127.0.0.1:${APP_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 600s;
        # 大文件直链下载不受 body 大小限制
        proxy_buffering off;
        client_max_body_size 0;
    }
}
`;

const conn = new Client();
conn.on('ready', async () => {
  try {
    const steps = [
      ['建站点目录', `mkdir -p /www/wwwroot/${DOMAIN}/.acme && echo ok`],
      ['写入 nginx 配置', `cat > /www/server/panel/vhost/nginx/${DOMAIN}.conf << 'NGINX_EOF'\n${NGINX_CONF}\nNGINX_EOF\necho written`],
      ['nginx 配置检查', `nginx -t 2>&1 | tail -2`],
      ['重载 nginx', `nginx -s reload && echo reloaded`],
      ['HTTP 验证', `sleep 1 && curl -s -H "Host: ${DOMAIN}" http://127.0.0.1/api/health | head -c 120`],
    ];
    let r;
    for (const [label, cmd] of steps) {
      r = await run(conn, cmd);
      console.log(`\n===== ${label} (exit=${r.code}) =====`);
      console.log(r.out.trim().slice(0, 400) || '(无输出)');
      if (r.code !== 0) throw new Error(`${label} 失败`);
    }

    // 安装 acme.sh 并申请证书（webroot 模式）
    console.log('\n===== 安装 acme.sh =====');
    r = await run(conn, 'ls /root/.acme.sh/acme.sh 2>/dev/null || (curl -s https://get.acme.sh | sh -s email=admin@chatbro.top 2>&1 | tail -3)', 180000);
    console.log(r.out.trim().slice(0, 300));
    if (r.code !== 0) throw new Error('acme.sh 安装失败');

    console.log('\n===== 申请证书 =====');
    r = await run(conn, `/root/.acme.sh/acme.sh --issue -d ${DOMAIN} -w /www/wwwroot/${DOMAIN}/.acme --server letsencrypt 2>&1 | tail -5`, 180000);
    console.log(r.out.trim().slice(0, 500));
    if (r.code !== 0 || !/Cert success|is skipped/i.test(r.out)) {
      throw new Error('证书签发失败: ' + r.out.slice(-200));
    }

    console.log('\n===== 安装证书到 nginx =====');
    r = await run(conn, `mkdir -p /www/server/nginx/conf/ssl && /root/.acme.sh/acme.sh --install-cert -d ${DOMAIN} \
      --key-file /www/server/nginx/conf/ssl/${DOMAIN}.key \
      --fullchain-file /www/server/nginx/conf/ssl/${DOMAIN}.pem \
      --reloadcmd "nginx -s reload" 2>&1 | tail -3`);
    console.log(r.out.trim().slice(0, 300));

    console.log('\n部署完成');
    conn.end();
  } catch (err) {
    console.error('失败:', err.message);
    conn.end();
    process.exit(1);
  }
});
conn.on('error', (err) => { console.error('SSH 连接失败:', err.message); process.exit(1); });
conn.connect(cfg);
