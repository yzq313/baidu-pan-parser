# 百度网盘解析站（带完整管理后台）

后端持有百度账号 Cookie，通过网盘内部接口将分享链接解析为临时下载直链。

**用户端**只保留「链接解析 + 卡密解锁」；**账号添加、卡密管理、网站设置、日志、管理员密码**全部收进独立的管理后台 `/admin`，并受登录会话保护，用户端不暴露任何管理入口。

## 快速开始

```bash
npm install
npm start          # 或双击 start.bat
```

- 用户入口：http://localhost:3000
- 管理后台：http://localhost:3000/admin

**首次启动**会自动创建默认管理员：

```
admin / admin123
```

⚠️ 默认密码仅用于首次登录，请在后台「修改密码」中立即更换。也可用环境变量 `BP_ADMIN_USER` / `BP_ADMIN_PASSWORD` 指定初始账号密码（仅在没有管理员时生效）。

## 一键部署

### Windows（本地快速启动）

**双击 `start.bat` 一键启动。** 脚本会自动：
- 检测 Node.js 环境
- 首次运行时自动执行 `npm install` 安装依赖
- 启动服务并自动打开浏览器访问 `http://localhost:3000`

#### 手动启动（命令行）
```bash
npm install
npm start
```

### Linux / macOS / Docker 部署

#### 方式一：直接 Node 运行
```bash
git clone <repo-url>
cd baidu-pan-parser
npm install
npm start
# 访问 http://localhost:3000
```

#### 方式二：Docker 容器（推荐用于生产环境）

**一键启动**（无需编写 Dockerfile）：
```bash
docker run -d \
  --name baidu-parser \
  -p 3000:3000 \
  -v baidu-parser-data:/app/data \
  -e BP_ADMIN_USER=admin \
  -e BP_ADMIN_PASSWORD=your_password \
  node:18-alpine sh -c "cd /app && npm install && npm start"
```

**或者创建 Dockerfile 后构建**：
```dockerfile
FROM node:18-alpine
WORKDIR /app
COPY . .
RUN npm install --production
EXPOSE 3000
CMD ["npm", "start"]
```

```bash
docker build -t baidu-pan-parser .
docker run -d -p 3000:3000 -v baidu-parser-data:/app/data baidu-pan-parser
```

访问：`http://localhost:3000`

#### 方式三：systemd 服务（Linux）

**创建服务文件** `/etc/systemd/system/baidu-pan-parser.service`：
```ini
[Unit]
Description=Baidu Pan Parser Service
After=network.target

[Service]
Type=simple
User=www-data
WorkingDirectory=/home/www/baidu-pan-parser
Environment="PATH=/usr/local/bin:/usr/bin"
Environment="PORT=3000"
Environment="BP_ADMIN_USER=admin"
Environment="BP_ADMIN_PASSWORD=your_password"
Environment="BP_SECRET_KEY=your_secret_key_at_least_32_chars"
ExecStart=/usr/bin/npm start
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
```

**启动服务**：
```bash
sudo systemctl daemon-reload
sudo systemctl enable baidu-pan-parser
sudo systemctl start baidu-pan-parser
sudo systemctl status baidu-pan-parser
```

#### 方式四：Nginx 反向代理（生产环境）

**Nginx 配置** `/etc/nginx/sites-available/baidu-pan-parser`：
```nginx
upstream baidu_pan_backend {
    server localhost:3000;
}

server {
    listen 80;
    server_name your-domain.com;
    
    # 重定向 HTTPS（可选）
    return 301 https://$server_name$request_uri;
}

server {
    listen 443 ssl http2;
    server_name your-domain.com;
    
    ssl_certificate /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers HIGH:!aNULL:!MD5;
    
    location / {
        proxy_pass http://baidu_pan_backend;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60s;
        proxy_connect_timeout 60s;
    }
}
```

**启用配置**：
```bash
sudo ln -s /etc/nginx/sites-available/baidu-pan-parser /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl restart nginx
```

#### 方式五：一键远程部署脚本（推荐用于更新已部署的服务器）

**对已有服务器进行一键部署 / 更新**：

```bash
export BP_SSH_HOST=154.12.40.155        # 服务器 IP
export BP_SSH_PORT=14199                 # SSH 端口
export BP_SSH_USER=root                  # SSH 用户名
export BP_SSH_PASS=epsyDROF3522         # SSH 密码
export BP_PORT=3000                      # 应用端口（可选）

node scripts/deploy.mjs
```

**脚本会自动完成**：
1. ✅ 本地打包代码
2. ✅ 上传到服务器
3. ✅ npm install + pm2 启动
4. ✅ 健康检查
5. ✅ 推送到 GitHub
6. ✅ 自动发布 Release
7. ✅ **部署失败时自动回滚到上一版本**

**部署与回滚机制**
- 部署前：自动备份当前版本到 `.backup` 目录
- 部署中：任何步骤失败都会触发自动回滚
- 部署成功：清理备份目录，释放磁盘空间

详见 `.workbuddy/memory/DEPLOY_ROLLBACK.md`

### 环境变量配置

部署时可通过环境变量自定义行为：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `3000` | 服务监听端口 |
| `HOST` | `0.0.0.0` | 监听 IP 地址 |
| `BP_ADMIN_USER` | `admin` | 初始管理员用户名（仅首次创建） |
| `BP_ADMIN_PASSWORD` | `admin123` | 初始管理员密码（仅首次创建） |
| `BP_SECRET_KEY` | 自动生成 | Cookie 加密密钥（≥32 字符；未设则用 `data/.secret-key`） |

**示例**：
```bash
export BP_ADMIN_USER=myadmin
export BP_ADMIN_PASSWORD=StrongPassword123!
export BP_SECRET_KEY=YourVeryLongSecretKeyWith32CharsMinimum
npm start
```

### 开机自启配置

#### Windows 开机自启

**方式一：使用 start.bat（最简单）**

1. 在项目根目录右键 → 创建快捷方式
2. 右键快捷方式 → 属性 → 高级 → 勾选「以管理员身份运行」→ 确定
3. `Win + R` 输入 `shell:startup` 回车，打开启动文件夹
4. 将快捷方式移入该文件夹

之后每次开机，服务会自动启动。

**方式二：使用 Task Scheduler（推荐 - 更稳定）**

1. 打开「任务计划程序」（`Win + R` → `taskschd.msc` → 回车）
2. 右侧「创建基本任务」→ 输入名称 `Baidu Pan Parser`
3. 触发器 → 新建 → 选择「启动时」→ 确定
4. 操作 → 新建 → 程序/脚本填入：`C:\path\to\start.bat`
5. 条件 → 勾选「只有在计算机使用交流电源时才启动此任务」（可选）
6. 完成

验证：重启电脑后自动启动。

#### Linux / macOS 开机自启

**使用 systemd 服务（推荐）**

创建 `/etc/systemd/system/baidu-pan-parser-auto.service`：

```ini
[Unit]
Description=Baidu Pan Parser Auto-Start
After=network.target

[Service]
Type=simple
User=your_username
WorkingDirectory=/home/your_username/baidu-pan-parser
ExecStart=/usr/bin/npm start
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
```

启用自启：
```bash
sudo systemctl daemon-reload
sudo systemctl enable baidu-pan-parser-auto
sudo systemctl start baidu-pan-parser-auto
```

验证：
```bash
sudo systemctl status baidu-pan-parser-auto
```

**macOS 使用 LaunchAgent（本地用户开机自启）**

创建 `~/Library/LaunchAgents/com.baidu-pan-parser.plist`：

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.baidu-pan-parser</string>
    <key>ProgramArguments</key>
    <array>
        <string>/usr/bin/npm</string>
        <string>start</string>
    </array>
    <key>WorkingDirectory</key>
    <string>/Users/your_username/baidu-pan-parser</string>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>/tmp/baidu-pan-parser.log</string>
    <key>StandardErrorPath</key>
    <string>/tmp/baidu-pan-parser-error.log</string>
</dict>
</plist>
```

启用自启：
```bash
launchctl load ~/Library/LaunchAgents/com.baidu-pan-parser.plist
```

查看日志：
```bash
tail -f /tmp/baidu-pan-parser.log
```

### 初始化与首次配置

推荐使用流程：

1. 登录 `/admin` →「修改密码」改掉默认密码
2. 「网站设置」配置站点名称、公告、页脚、是否要求卡密
3. 「百度账号」添加带 `BDUSS` 的 Cookie（保存时自动校验）
4. 「卡密管理」生成卡密
5. 用户端输入卡密解锁，开始解析

用户端粘贴带 `?pwd=xxxx` 的分享链接时，提取码会自动识别并填入输入框；如需更换，直接修改输入框即可（手动输入的值优先于链接中的 `pwd`）。

### 文件夹浏览

分享内的文件夹可以**逐层打开**浏览到最底层的全部文件：

- 文件夹行可点击进入，顶部面包屑（根目录 / 一级 / 二级…）可点击任意层级跳转
- 首次解析根目录时记住 `shareid / uk / seckey`，进入子目录时自动附带（百度 wxlist 子目录请求要求）
- 只有文件能生成直链；`/api/parse/list`、`/api/parse/link`、`/api/parse/batch` 均接受 `dir / shareid / uk / seckey` 参数用于子目录定位

## 目录结构

```
baidu-pan-parser/
├─ server/
│  ├─ index.js              入口：Express 应用、路由挂载、静态资源
│  ├─ db.js                 SQLite：账号 / 卡密 / 管理员 / 会话 / 站点设置
│  ├─ cards.js              卡密服务：生成、哈希、激活、会话、额度消耗
│  ├─ baidu/                百度接口客户端、解析核心、Cookie 检测
│  ├─ middleware/
│  │  ├─ cardAuth.js        用户端卡密校验（可在后台关闭）
│  │  └─ adminAuth.js       管理后台会话校验（httpOnly Cookie / X-Admin-Token）
│  └─ routes/
│     ├─ admin.js           登录 / 会话 / 总览 / 设置 / 解析记录 / 日志 / 密码
│     ├─ adminCards.js      管理端卡密生成、列表、批量复制、启禁用、删除（需管理员）
│     ├─ accounts.js        管理端账号增删改查（挂载于 /api/admin/accounts）
│     ├─ cards.js           用户端：激活 / 校验 / 消耗
│     ├─ site.js            公开站点设置（只读、非敏感字段）
│     ├─ parse.js           解析接口（需卡密，除非后台关闭）
│     └─ download.js        下载代理（补 Referer，规避 403）
├─ public/
│  ├─ index.html app.js     用户端：仅解析 + 卡密解锁
│  ├─ user.css              用户端公告栏 / 页脚样式
│  ├─ admin/                管理后台独立页面（登录 + 全部管理功能）
│  └─ styles.css            共享 macOS 风格组件样式
├─ test/                    单元 / 契约 / 卡密 / 前端模拟测试
└─ data/                    SQLite 数据库与密钥（自动生成）
```

## 权限模型

| 区域 | 路径 | 鉴权 |
|---|---|---|
| 用户端页面 | `/`、`/app.js`、`/guide` 等 | 公开 |
| 站点信息 | `GET /api/site` | 公开（仅非敏感字段） |
| 健康检测 | `GET /api/health` | 公开 |
| 卡密激活/校验/消耗 | `/api/card/*` | 公开（用户持卡密） |
| 解析/下载 | `/api/parse/*`、`/api/download` | 需有效卡密会话（后台可关闭） |
| 管理后台页面 | `/admin` | 页面公开，所有数据接口需登录 |
| 管理接口 | `/api/admin/*` | 需管理员会话，未登录 401 + `needAdmin` |

管理员会话 token 存于 httpOnly Cookie（`bp_admin_token`，SameSite=Lax，7 天），也可通过 `X-Admin-Token` 请求头用于脚本调用。会话以 SHA-256 哈希存库，退出登录或修改密码会吊销会话。

## 网站设置（管理后台）

| 设置项 | 字段 | 说明 |
|---|---|---|
| 站点名称 | `site_name` | 同步到用户端标题与侧边栏 |
| 站点简介 | `site_desc` | 用户端解析页说明文字 |
| 公告 | `announcement` | 用户端顶部公告栏，支持多行，留空不显示 |
| 页脚文字 | `footer_text` | 用户端页面底部 |
| 要求卡密 | `card_required` | 关闭后用户端免卡密公开解析 |

## 百度账号（管理后台）

添加账号的流程是「Cookie → 自动识别百度用户名 → 自定义备注」：

1. 粘贴完整 Cookie（需含 `BDUSS`）后点击「自动识别账号」
2. 服务端调用百度 `/api/loginInfo` 获取该 Cookie 对应的百度用户名、UID、头像与容量信息，自动填入用户名字段
3. 「自定义备注」可留空；留空时账号名直接使用百度用户名
4. 保存时若未点击识别，服务端仍会自动获取一次用户名
5. 账号列表以百度用户名为标题，自定义备注与 UID 作为副标题；「检测」「更新 Cookie」也会刷新用户名
6. 账号卡片显示该账号的解析流量：**累计解析**与**今日已解析**的文件总大小（按解析记录中成功条目聚合，当天按本地时区计算）

### 检测结果的具体原因

「检测」不只判断有效与否，失败时会给出具体原因：

| 现象 | 提示 |
|---|---|
| Cookie 缺少 `BDUSS` | 提示重新复制完整 Cookie |
| 百度返回 `-6` 身份验证失败 | 登录已失效，BDUSS 过期或无效 |
| 返回 `mis_105` / `-130` 等 | 触发百度安全验证，需浏览器完成验证后更新 Cookie |
| 接口被重定向到登录页 | Cookie 已失效，重新登录复制 |
| 网络不通 | 显示错误码并提示检查网络 |

检测通过时也会标注会员状态：**普通用户（非会员，下载会限速）** / 普通会员 / 超级会员（下载全速）；Cookie 缺少 `STOKEN` 时会提醒解析分享可能失败。

旧数据库会在服务启动时自动补充 `username` 列，已有账号的备注保持不变。

## 解析记录（管理后台）

后台「解析记录」以表格展示每次解析的 **ID / IP / 指纹 / 文件名称 / 文件大小 / 卡密 / 解析账号名称 / 创建时间**，支持分页浏览与刷新。失败记录会在文件名后标红提示。

记录由服务端在解析成功或失败时自动写入 `parse_logs`，旧库启动时会自动补齐新增字段；历史记录没有采集到的字段显示为 `-`。卡密仅保存掩码（`card_mask`），不存明文。免卡密模式下该列显示「免卡密」。

## 卡密系统

### 卡密类型

| 类型 | 参数 | 行为 |
|---|---|---|
| `time` 时长卡 | `days` | 激活时开始计时，到期失效 |
| `count` 次数卡 | `total_uses` | 每次生成直链扣 1 次，耗尽失效 |
| `permanent` 永久卡 | — | 永不过期（可选点数上限） |

三种类型都支持 `point_value`（每次扣减点数）与 `max_points`（总点数上限，0 表示不限）。

### 卡密格式与存储

- 明文格式：`XXXX-XXXX-XXXX-XXXX`（字符集去掉易混淆的 I / O / 0 / 1）
- 校验用 `SHA-256(规范化明文)`；同时以 AES-256-GCM 加密保存明文，列表中仍只显示掩码 `XXXX-****-****-XXXX`
- 明文在 `POST /api/admin/cards/generate` 响应中返回一次，也可随时在后台勾选卡密点「批量复制」取回，逐行一条写入剪贴板
- 旧库升级前生成的卡密没有加密明文，批量复制时会跳过并在提示中说明，不可恢复
- 可选「绑定设备」：首次激活记录 `SHA-256(IP + User-Agent)`，之后只能在同一环境使用

### 额度消耗时机

只有成功生成下载直链才扣减额度（`/api/parse/link`）。列出文件列表（`/api/parse/list`）不消耗。

## API

### 管理后台（需管理员会话）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/admin/login` | 登录，返回 token 并设置 httpOnly Cookie |
| POST | `/api/admin/logout` | 退出登录，吊销会话 |
| GET | `/api/admin/me` | 当前管理员信息 |
| POST | `/api/admin/password` | 修改密码（吊销全部会话） |
| GET / PUT | `/api/admin/settings` | 读取 / 保存网站设置 |
| GET | `/api/admin/overview` | 总览统计 |
| GET | `/api/admin/records` | 解析记录（`limit` / `offset` 分页，含 IP、指纹、文件、大小、卡密、账号名） |
| GET | `/api/admin/logs` | 解析日志 + 卡密操作日志 |
| GET | `/api/admin/accounts` | 账号列表（含自动识别的 `username` 与解析流量 `parseTotalBytes` / `parseTodayBytes`） |
| POST | `/api/admin/accounts/preview` | 根据 Cookie 识别百度用户名与账号信息（不落库） |
| POST | `/api/admin/accounts` | 添加账号（`cookie` 必填；`name` 自定义备注、`username` 可省略由服务端自动获取、`is_default`） |
| PUT | `/api/admin/accounts/:id` | 更新账号或 Cookie |
| DELETE | `/api/admin/accounts/:id` | 删除账号 |
| POST | `/api/admin/accounts/:id/check` | 检测 Cookie 有效性 |
| POST | `/api/admin/accounts/:id/default` | 设为默认账号 |
| GET | `/api/admin/accounts/logs/recent` | 解析日志 |
| GET | `/api/admin/cards/list` | 卡密列表（仅掩码） |
| GET | `/api/admin/cards/stats` | 卡密统计 |
| GET | `/api/admin/cards/logs` | 卡密操作日志 |
| POST | `/api/admin/cards/generate` | 批量生成卡密 |
| POST | `/api/admin/cards/:id/status` | 启用 / 禁用卡密 |
| POST | `/api/admin/cards/batch/status` | 批量启用 / 禁用 / 激活（`ids` / `status`，最多 500 张） |
| POST | `/api/admin/cards/batch/delete` | 批量删除（`ids`，最多 500 张） |
| POST | `/api/admin/cards/batch/copy` | 批量取回完整卡密明文（`ids`，最多 500 张），每行一条，供后台复制到剪贴板 |
| DELETE | `/api/admin/cards/:id` | 删除卡密 |

### 用户端 / 公开

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/site` | 公开站点设置 |
| GET | `/api/health` | 健康检查 |
| POST | `/api/card/activate` | 激活卡密，返回会话 token（免管理员） |
| POST | `/api/card/check` | 校验会话是否有效 |
| POST | `/api/card/consume` | 手动消耗一次额度 |
| POST | `/api/parse/list` | 解析分享链接，列出文件（不扣额度）；带 `dir` 进入子目录 |
| POST | `/api/parse/link` | 生成指定文件的下载直链（扣 1 次额度）；子目录文件需带 `dir` 上下文 |
| POST | `/api/parse/batch` | 批量生成直链（每个扣 1 次额度）；子目录文件需带 `dir` 上下文 |
| GET | `/api/download` | 直链代理下载（自动补 Referer） |

旧的管理接口（`/api/accounts`、`/api/card/generate`、`/api/card/list` 等）已移除，避免绕过后台鉴权。

## 获取 Cookie

1. 浏览器登录 `pan.baidu.com`
2. `F12` → Network 面板 → 刷新页面
3. 选中任意一条 `pan.baidu.com` 请求
4. Request Headers 里复制完整的 `Cookie`（必须含 `BDUSS`）
5. 在管理后台「百度账号」中粘贴 Cookie，点击「自动识别账号」，确认自动获取的百度用户名，再按需填写自定义备注

## 配置

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `3000` | 服务端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `BP_SECRET_KEY` | 自动生成 | Cookie 加密密钥，≥32 字符；不设则用 `data/.secret-key` |
| `BP_ADMIN_USER` | `admin` | 初始管理员用户名（仅首次创建） |
| `BP_ADMIN_PASSWORD` | `admin123` | 初始管理员密码（仅首次创建，建议立即修改） |

## 安全说明

- 管理接口默认拒绝：未携带管理员会话一律 401，用户端无法触达
- 管理员密码使用 scrypt + 随机盐哈希存储；改密后吊销全部会话
- 管理员会话 token 仅存 SHA-256 哈希，Cookie 为 httpOnly + SameSite=Lax
- Cookie 以 AES-256-GCM 加密后存于 `data/accounts.db`，密钥不落库
- 卡密明文只在生成时返回一次，服务端只存 SHA-256 哈希，列表仅显示掩码
- 下载代理限制百度域名白名单，浏览器跨站调用直接 403
- 服务端不向任何第三方转发账号凭据

## 已知限制

- 百度 dlink 有效期约 8 小时，sign 约 5 分钟，过期需重新解析
- 大文件（> 约 10 GB）受账号权限与百度策略限制，可能无法生成直链
- 触发风控（`errno` 9019 / -20 / 40）时需更换账号或降低频率
- 分享列表接口 `share/wxlist` 可能返回 `errno=-130 / mis_105`（账号安全验证）；此时需在浏览器登录 pan.baidu.com 完成验证后更新 Cookie，或直接更换账号
- 分享链接为空、失效或提取码错误时不会生成直链，前端会给出对应提示
- 关闭「要求卡密」后，解析接口完全公开，请谨慎使用以免账号触发风控

## 测试

```bash
npm test           # 全部（153 项）
npm run test:unit  # 链接提取 + wxlist 响应解析（33 项）
npm run test:api   # 接口契约测试（59 项，需先启动服务）
npm run test:card  # 卡密端到端测试（39 项，需先启动服务）
npm run test:frontend  # 前端交互模拟（22 项，需先启动服务）
```

接口测试会先用 `BP_ADMIN_USER` / `BP_ADMIN_PASSWORD`（或默认 admin/admin123）登录管理后台，再访问受保护接口。

---

仅供学习交流，请遵守《百度网盘用户服务协议》，勿用于批量下载或商业用途。
