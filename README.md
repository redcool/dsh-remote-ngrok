# dsh-remote — DSH 远程访问与 Antigravity Web 总控网关（`v0.0.6.5`）

> 通过 ngrok 让**手机/任意浏览器**访问本机 DSH Web（`:3080`）与 **Antigravity Web 总控台（`/ag`、`/hub`，`:3200`）**的完整方案：**一键启动脚本 + 反向代理 + FT 联邦多项目有界自治引擎 + 记忆系统 v2.1 + 完整手册**（全套 96 条零依赖单测全绿）。
> 可独立提交 git 仓库，作为子模块/子目录被其他项目引用。
> 适用场景：iOS 16.4 等旧浏览器（前端严格 ES5 兼容）、中国大陆网络环境（Tailscale/ngrok OAuth 等不可用）。

## 1. 架构总览

```
手机/电脑浏览器（任意设备）
   │  https://<ngrok-url>（公网，TLS 由 ngrok 提供）
   ▼
ngrok 隧道  (本机监控 http://127.0.0.1:4040)
   │  转发到 http://127.0.0.1:3200（仅本机，公网不可直连）
   ▼
dsh-proxy  (proxy/server.js，Node 反向代理)
   │  ① Cookie 会话认证（登录页 /__login，不再弹 basic 框）
   │  ② HTML 注入 polyfill（AbortSignal.any/timeout 等，兼容 iOS < 17.4）
   │  ③ 剥离 Origin 头（绕开 dsh web 的 browser-trust 严格同源校验）
   │  ④ WebSocket 握手转发（带 cookie → 放行；无 cookie → 403 应用层拒绝）
   │  ⑤ dsh 浏览器会话换票（见下表 #4：dsh 401 → 302 到 /?token=<启动token> → dsh 原生签发 cookie）
   │  ⑥ 上游 gzip/br 还原为明文后再注入（防压缩流注入损坏，见下表 #5）
   ▼
dsh web  (127.0.0.1:3080，`dsh web --trusted-host <ngrok域名>` 启动)
   ▼
mcp server → bridge_godot / bridge_unity
```

**为什么要 dsh-proxy 这一层？（三层理由）**

| # | 问题 | 解法 |
|---|---|---|
| 1 | ngrok basic-auth 对 **WebSocket 无效**（WS 握手协议禁止自定义 Authorization 头，只认 cookie）→ dsh 实时通道每次重连 401 → **手机反复弹 basic 登录框** | proxy 改 **cookie 会话**：登录一次，WS 带 cookie 全通，永不弹窗 |
| 2 | dsh 前端用 `AbortSignal.any()`（仅 iOS 17.4+）→ 老手机（iOS 16.4）启动/发消息崩溃 | proxy 在 HTML `</head>` 前**注入 polyfill**，不用改 dsh 任何文件 |
| 3 | dsh web 的 browser-trust fence 要求带 Origin 的请求 **Origin 与 Host 精确同源**；经代理后判定误伤 → 工作区/会话数据接口 403 | proxy **转发时剥离 Origin 头** → fence 走"无 Origin → 放行"分支；**Host 白名单校验仍生效，安全不降级** |
| 4 | 新版 dsh（≥ 0.1.2-rc.1）浏览器访问根页面要求**启动 token 换 signed cookie**（无 → 401 "dsh web authentication required"，手机上即"需要 dsh web 授权"） | proxy 已过认证的访问遇到 dsh 401 → **302 到 /?token=<dsh 启动 token>**，由 dsh **原生**换票（按 Host 签 domain 绑定 cookie，30 天）；token 由一键脚本启动 dsh 时自动捕获写入 proxy/dsh_token.txt（`DSH_PROXY_DSH_TOKEN` 可覆盖）——不复制 dsh 内部 cookie 格式，天然兼容版本升级 |
| 5 | dsh 上游在远程访问场景把 HTML 回成 **gzip/br**；polyfill 注入对压缩流做会**破坏响应**（手机表现为连接中断/"socket hang up"） | proxy 转发前剥离 Accept-Encoding + html 分支**防御性解压**（gzip/br/deflate → 明文）→ 注入 → 去掉 content-encoding/vary 后以 chunked 明文回包 |

## 2. 环境准备

| 依赖 | 说明 | Windows | macOS / Linux |
|---|---|---|---|
| **Node.js** | proxy 用 Node 运行（http-proxy） | https://nodejs.org/zh-cn/download **LTS 版**，勾选 "Add to PATH" | `brew install node`（macOS）或官网 pkg；`apt install nodejs`（Linux） |
| git | 拉取本模块 | https://git-scm.com/download/win | macOS 自带 / `brew install git` |
| ngrok | 公网隧道 **（v3.39+，一键脚本会自动下载对应系统二进制，无需手动装）** | — | — |
| npm 依赖 | proxy 的 http-proxy | 见 §5 步骤 ① | 同左 |
| **dsh CLI** | DSH 本体（npm 包 `@deepseek-ai/dsh`）。官方 README 只列 npx 与源码构建，本手册推荐 **npm 安装（固定目录、版本可钉）**，见 §5 步骤 ② | 见 §5 步骤 ② | 同左 |

> Node.js 安装后**需重开终端**（PATH 才生效）。proxy 兼容任意现代 Node（v14+ 即可，建议 LTS）。

## 3. 目录结构

| 文件 | 作用 |
|---|---|
| `README.md` | 本文件（完整手册：环境/部署/使用/验证/排障） |
| **`start_remote_all.bat/.ps1`** | **Windows 一键拉起全链路**（proxy+ngrok+dsh web；**proxy 与 dsh web 均强制重启**以应用最新配置/代码；**本窗口即 dsh web 宿主，关窗 = 关 dsh**） |
| **`start_remote_all.sh`** | **macOS/Linux 一键拉起**（同功能；自动检测系统架构并下载对应 ngrok 二进制；proxy 强制重启，自动捕获换票 token）——**日常用这个** |
| `proxy/server.js` | 反向代理：cookie 会话认证 + polyfill 注入 + Origin 剥离 + dsh 换票自愈 + gzip 还原 |
| `proxy/package.json` | proxy 依赖声明（`npm install http-proxy`） |
| `proxy/dsh_token.txt` | **运行时生成（git 忽略）**：当前 dsh web 启动 token（proxy 自愈换票用；脚本启动 dsh 时自动写入，也可手动粘贴） |
| `config.json.temp` | **配置模板**（git 提交）：复制为 `config.json` 后填 ngrok token / dsh 路径 / proxy 凭据（见 §4 ②） |
| `config.json` | **本机配置（git 忽略）**：`ngrok_token`、`dsh_install_dir`、`dsh_home`、`ngrok_host`、`proxy_user`、`proxy_password` |
| `ngrok/` | **运行目录（git 忽略，自动管理）**：脚本自动下载对应系统二进制；运行时生成日志 |

## 4. ngrok 域名与配置

> **authtoken 与 ngrok 二进制都不随仓库提交**。一键脚本（.bat/.ps1/.sh）都会**自动下载**当前系统的 ngrok 二进制（v3.39+，darwin/linux/windows × amd64/arm64 全支持），无需手动安装。
> ⚠ 不用 winget 渠道的 v3.3.1：**读不懂新版 `version:"3"` 配置文件，启动即秒退**。

**① 域名策略**（重要）：
- **ngrok_host（静态域名，推荐）**：**注册 ngrok 免费账号就送一个** `xxx.ngrok-free.dev` 静态域名（https://dashboard.ngrok.com → Domains）。填进 config.json 的 `ngrok_host` → URL 永久固定。免费版可用 1 个静态域名 + 每次会话可开 1 条隧道。
- **留空**：脚本用 ngrok 自动分配的**临时随机域名**（每次启动会变，但保证立刻能用），启动日志会打印真实 URL。

**② 配置 authtoken / 基本信息**（一键脚本启动时自动处理）：
- 复制 `config.json.temp` → 改名 `config.json` → 填：`ngrok_token`（https://dashboard.ngrok.com → Your Authtoken）、`dsh_install_dir`（DSH 安装目录，见 §5 ②）、`dsh_home`（DSH 数据目录）、推荐填 `ngrok_host`（你的静态域名，见 ①）、`proxy_user` / `proxy_password`（proxy 登录凭据，也可用环境变量）
- token 缺失/无效时运行脚本会**交互询问**，粘贴即写回 `config.json`
- token 通过 `NGROK_AUTHTOKEN` 环境变量传给 ngrok（优先于全局配置，**不改动你机器上的 ngrok.yml**）

## 5. 首次使用（部署）

**Windows**：
```powershell
# ① 安装 proxy 依赖（只需一次；前提：Node.js 已装）
cd proxy
npm install http-proxy

# ② 安装 DSH（推荐：npm 专用目录安装，该目录即 config.json 的 dsh_install_dir）
#    本机 harness 实例（如 H:/AI/dsh）就是这种装法——一个依赖 @deepseek-ai/dsh 的目录
mkdir D:\dsh
cd /d D:\dsh
npm init -y
npm install @deepseek-ai/dsh
#    升级：cd /d D:\dsh && npm update @deepseek-ai/dsh
#    可选全局安装：npm install -g @deepseek-ai/dsh（macOS/Linux 脚本有 PATH 兜底；Windows 仍建议专用目录）
#    为何不用 npx / git clone：见下文「DSH 安装方式对比」

# ③ 配置 proxy 登录密码（必做，否则 proxy 拒绝启动；环境变量持久化）
setx DSH_PROXY_USER "dsh"
setx DSH_PROXY_PASSWORD "换成你的强密码"

# ④ 复制 config.json.temp → config.json，填 ngrok_token / dsh_install_dir（= ② 的目录，如 D:/dsh）/ dsh_home（§4②）
#    推荐填 ngrok_host（你的静态域名，§4①）
# ⑤ 一键拉起
# 双击 start_remote_all.bat（窗口即 dsh web 宿主；关闭窗口 = 关闭 dsh）
```

**macOS / Linux**：
```bash
# ① 安装 proxy 依赖（只需一次；前提：Node.js 已装）
cd proxy && npm install http-proxy

# ② 安装 DSH（推荐：npm 专用目录安装，该目录即 config.json 的 dsh_install_dir）
mkdir -p ~/dsh && cd ~/dsh
npm init -y
npm install @deepseek-ai/dsh
#    升级：cd ~/dsh && npm update @deepseek-ai/dsh
#    为何不用 npx / git clone：见下文「DSH 安装方式对比」

# ③ 配置 proxy 登录密码（写入 shell 配置 ~/.zshrc 或 ~/.bashrc）
export DSH_PROXY_USER="dsh"
export DSH_PROXY_PASSWORD="换成你的强密码"

# ④ 复制 config.json.temp → config.json，填 ngrok_token / dsh_install_dir（= ② 的目录，如 ~/dsh）/ dsh_home（§4②）
#    推荐填 ngrok_host（你的静态域名，§4①）；ngrok 二进制脚本会自动下载
# ⑤ 一键拉起
bash start_remote_all.sh    # 终端即 dsh web 宿主；Ctrl+C / 关窗口 = 关 dsh
```

**DSH 安装方式对比（为什么用 npm install，而不是官方 README 的 npx / 源码构建）**

| 方式 | 官方 README | 对本工具集的适配 |
|---|---|---|
| `npx @deepseek-ai/dsh web` | 官方「Run from npm」 | ❌ npx 是**即取即跑**：包缓存在 npm `_npx` 缓存目录，路径随版本漂移 → 启动脚本无法得到稳定的 `dsh_install_dir`；默认拉 `latest`，而 DSH 处于 developer preview（官方明示会有 breaking changes）→ 版本不可控 |
| `git clone` + `pnpm install` + `pnpm build` | 官方「Run from source」 | ❌ 源码开发路径：需 pnpm + 整仓构建，对「只想远程访问 DSH」的终端用户过重、脆弱 |
| `npm install @deepseek-ai/dsh`（**本手册推荐**） | npm 包已发布（`@deepseek-ai/dsh`，bin: `dsh`），官方未单列 | ✅ 固定安装目录 → 填进 `dsh_install_dir`；版本可钉（`@0.1.x`）可平滑升级（`npm update`）；无需构建；一键脚本本就是按此布局定位 dsh（`<目录>/node_modules/@deepseek-ai/dsh/lib/bin.js`） |

> DSH 本体 harness 最常见的落地方式（含本机实例 `H:/AI/dsh`）就是一个纯 npm 依赖目录——`npm install` 就是稳定工作方式，官方 README 只是没把它列为独立安装项。
> 安装后可用 `node <目录>/node_modules/@deepseek-ai/dsh/lib/bin.js web` 快速自检；一键脚本内部调用的正是这个入口，参数与官方 `dsh web` 完全一致（`--port 3080 --trusted-host <域名> --no-open`）。

**登录**：浏览器打开脚本打印的 ngrok URL → 登录页输入 `DSH_PROXY_USER / DSH_PROXY_PASSWORD`。

> 💡 若浏览器**之前登录过**（cookie 或记住的 basic 凭据有效）→ 不弹登录页是正常现象，直接放行。
> 💡 调试旧状态干扰用**无痕窗口**测试：无痕不带任何缓存/凭据，必弹登录页，走全新流程。

## 6. 日常使用

| 操作 | Windows | macOS / Linux |
|---|---|---|
| 开机/断链后拉起 | 双击 `start_remote_all.bat` | `bash start_remote_all.sh` |
| 停止 dsh web | 关闭 bat 窗口（窗口即宿主） | 终端 Ctrl+C 或关窗口 |
| 查当前隧道 URL | `(Invoke-RestMethod http://127.0.0.1:4040/api/tunnels).tunnels[0].public_url` | `curl -s http://127.0.0.1:4040/api/tunnels` |
| 换静态域名 | 改 config.json 的 `ngrok_host` → 重跑 | 同左 |

> 首次运行都会自动下载对应系统的 ngrok 二进制到 `ngrok/`（之后不再下载）。运行日志在 `ngrok/ngrok.log`。

## 7. 验证命令（本机快速自检）

```powershell
# ① 无 cookie → 401（proxy 登录页）
curl.exe -s -o NUL -w "HTTP %{http_code}`n" https://<ngrok-url>

# ② 登录 → 302 + Set-Cookie
curl.exe -s -c $env:TEMP\c.txt -o NUL -X POST -d "u=<USER>&p=<PASSWORD>" https://<ngrok-url>/__login

# ③ 带 cookie 首页 → 自动完成 dsh 换票（302:/?token=... → 303+Set-Cookie → 200），且含 polyfill
curl.exe -s -L -b $env:TEMP\c.txt -c $env:TEMP\c.txt https://<ngrok-url> | Select-String 'AbortSignal\.any'

# ④ fence 放行验证（带 Origin 应不再 403）
curl.exe -s -b $env:TEMP\c.txt -H "Origin: https://<ngrok-url>" -w "`n%{http_code}`n" http://127.0.0.1:3200/api/status
```

## 8. 故障排查表

| 现象 | 根因 | 处理 |
|---|---|---|
| 浏览器反复弹 basic 登录框 | basic-auth 对 WS 无效 → WS 重连 401 | 已由 cookie 会话根治；老标签清缓存/关掉重开 |
| 输入框发消息报 `abortSignal.any` / 页面空白 | iOS < 17.4 缺 AbortSignal.any 等 API | polyfill 注入（§1 表 #2）；**确认走 proxy 而非直连 3080** |
| 页面能开但工作区/会话为空 | ① content-length bug：注入 polyfill 后 HTML 变长但旧 content-length 未更新 → 浏览器截断；② fence 403 拦带 Origin 的数据请求 | ① proxy 已修：注入后重算 content-length；② proxy 已修：剥离 Origin 头 |
| 添加工作区报 `transport failure for /api/host.pickDirectory: HTTP 403` | fence 要求 Origin 与 Host 精确同源，代理场景误判 | 已修（剥离 Origin 头）；Host 白名单校验仍在，安全保留 |
| ERR_NGROK_3200 / endpoint offline | ngrok 进程退出或被杀，或安装目录被删除 | 重跑一键脚本（自动拉起；二进制没了会自动重下） |
| 脚本提示 ngrok 二进制缺失/下载失败 | 网络无法访问 bin.equinox.io；或旧版 winget ngrok 冲突 | 手动下载对应平台 zip 解压到 `ngrok/`（见 §4）；确保 PATH 无 v3.3.1 旧版 |
| 本机能看、手机/远程看不到 | 浏览器旧缓存/旧凭据 | 无痕窗口测试；清该站点缓存 |
| 手机打开显示 **"需要 dsh web 授权"（dsh web authentication required）** | dsh ≥ 0.1.2-rc.1 的浏览器会话认证：缺启动 token 换的 signed cookie（proxy 已过认证但 dsh 侧无 cookie）——多因**手动重启过 dsh web**（token 已轮换）或 proxy 还是旧代码 | **重跑 start_remote_all(.bat/.ps1/.sh)**：脚本会重启 dsh 并自动捕获新 token 写入 proxy/dsh_token.txt → 手机**刷新页面即可**（proxy 自动完成换票，之后 30 天无需再弄）。应急：把 dsh 启动终端里打印的 `dsh web: http://127.0.0.1:3080/?token=xxx` 整行发给 proxy 端，将 `xxx` 粘贴到 proxy/dsh_token.txt 即可立即生效（无需重启任何进程） |
| 手机能登录但首页**一直转圈/连不上（socket hang up）** | 上游把 HTML 回成 gzip/br，旧 proxy 向压缩流注入 polyfill 损坏响应；或手机访问的是 ngrok 的 502/校验页 | 升级 proxy（v12 起剥离 Accept-Encoding + 解压后再注入）；确认手机 URL 是脚本打印的 ngrok 地址而非 127.0.0.1 |
| 手机 **4G 下"载入历史"/首开要 20-30s（WiFi 明显快）** | dsh **升级重建 dist → 合包 rev 全变** → 手机旧缓存作废，一次性重下 ~12MB 插件合包（gzip 4.48MB）；日常重启不升级则 rev 不变、`immutable` 缓存秒开 | **一次性代价**：升级后首次访问慢属正常，建议 WiFi 下打开一次完成下载（v15 起 proxy 对合包做 brotli（4.48MB→3.29MB，-27%）+ 启动预热，手机可再快 1/3）；之后日常访问秒开。若**每次**都慢（非升级后首开）→ 查 watchdog 是否频繁重启 dsh 或反复升级，见 §13.2 行 10 |
| 手机报 **`Failed to load plugins` / `bundle script ... failed to load`** | ①（v13 已修）0.1.5 的 PDF.js bundle 用 ES2024 `Iterator`，iOS<17.4 无此全局 → 解析失败；②（v14 已修）index 被浏览器/边缘缓存 → dsh 重启/升级后 bundle **指纹 rev 变了**，手机一直请求旧 rev → 上游回 404/238B 错误文本（非 JS）→ loader 报错 | **立即**：手机 Safari 清站点缓存/无痕/强制刷新（丢弃旧 index）。**根治**：v14 起 proxy 对 index 强制 `cache-control: no-store`（每次访问拿当前 rev）；静态 bundle 保留 `immutable` 缓存（rev 内容寻址天然安全） |
| 登录页不弹（进了 DSH） | 浏览器 cookie/basic 凭据仍有效——正常行为 | 无需处理；想强制重登：清站点数据或换无痕 |
| 随机域名下重启后 URL 变了 | 未填 `ngrok_host`，ngrok 每次分配临时域名 | 接受（日志会打印新 URL），或注册填静态域名（§4①） |

## 9. proxy 实现要点（server.js 设计备忘）

- **会话**：内存 Map（token→过期时间），Set-Cookie `dsh_session` HttpOnly SameSite=Lax，24h；>256 条时惰性清理过期（防无限增长）。
- **登录防爆破**：连续失败 >5 次 → 延迟 1s（每来源计数，5 分钟窗口自清）。来源取 `X-Forwarded-For`（ngrok 场景 socket 端恒为 127.0.0.1，XFF 才是真实客户端 ip）。
- **兼容 basic-auth**：`Authorization: Basic <user:pass>` 命中直接放行（浏览器记住的旧凭据也能进）；用 `crypto.timingSafeEqual` 恒定时间比较（防时序侧信道）。
- **响应注入**：`selfHandleResponse:true` 手动回写；HTML 缓冲 → **若上游带 `content-encoding: gzip/br/deflate` 先解压成明文**（转发前也已剥离 Accept-Encoding，双保险）→ `</head>` 前插 `<script>` polyfill（**无条件注入**——polyfill 幂等，勿用 `includes('AbortSignal')` 做 guard，页面含该字样会跳过注入）→ 去掉 content-length/TE/connection/content-encoding/vary 后以 **chunked 明文**回包（旧版曾写死 content-length，导致与上游 chunked 冲突报 Parse Error——v12 起统一不写长度，浏览器同样正确读全）；其他类型原样 pipe；上游流异常兜底销毁连接防挂起。
- **WS 转发**：`upgrade` 事件 → 校验 cookie（无 → 403 应用层拒绝，不带 WWW-Authenticate，不弹框）→ `proxy.ws` 转发；同样剥离 Origin。
- **polyfill 内容**：AbortSignal.any/timeout、Promise.withResolvers、URL.canParse、Object.hasOwn、Array.at/findLast/findLastIndex；v13 起追加 **Iterator**（含 `Iterator.prototype.join`/`[Symbol.iterator]`，并挂载到生成器与 Map/Set/Array 迭代器原型）、**URL.parse**、**Promise.try**——三者 iOS < 17.4/18 缺失，dsh 0.1.5 新增的 `dsh-client-ui-sidebar-documentpreview`（PDF.js）会引用 `Iterator`，缺则手机报 `Failed to load plugins`。
- **密码不硬编码**：`DSH_PROXY_USER` / `DSH_PROXY_PASSWORD` 环境变量读取，未设置则拒绝启动。

## 10. 安全提醒

- 密码**不要硬编码**：`server.js` 从环境变量读取；一键脚本不写死凭据（可填 config.json 的 proxy_user/proxy_password，或环境变量）；未配置则 proxy 拒绝启动。
- proxy 仅监听 127.0.0.1；公网唯一入口是 ngrok（TLS）。
- **不要在 ngrok 侧加 basic-auth**（traffic policy）——对 WebSocket 无效且会弹窗，认证统一由 proxy 的 cookie 会话负责。
- fence 的 **Host 白名单校验保留**（`--trusted-host` 只放行指定域名），剥离 Origin 不降低安全。
- DSH 环境含 API key 等敏感配置：仅给信任的人提供访问，URL 不要公开张贴。

## 11. 提交说明

- `.gitignore` 已忽略：`config.json`（含真 token/路径）、`ngrok/`（整个目录）、`proxy/node_modules/`。
- 提交的模板：`config.json.temp`（clone 后复制为 `config.json` 填自己的配置）。
- proxy 依赖由 `package.json` 声明，clone 后 `cd proxy && npm install http-proxy`。

## 12. 变更记录

- **v16.5（2026-09-24）**：修复 iPhone 首开插件和会话恢复慢。上游对 Accept-Encoding 同时含 gzip/br 时优先回 4.7MB gzip；proxy 现在在客户端支持 br 时转为约 3.5MB Brotli，并校验解压 SHA-256 一致。另移除 proxy 每 8 秒直接向裸 WebSocket TCP 流写入 0x89 的实验保活（存在握手/帧边界竞态），改用 TCP keepalive；DSH 网关自带标准 WebSocket ping/pong。
- **v16.4（2026-09-23）**：修复功能 8 的首个静态资源请求丢响应头问题。旧 brotli 冷缓存分支直接调用 res.write，没有先转发上游 status/MIME/encoding，可能把压缩字节当成普通 JS 返回；同时缓存范围过宽，可能触及 JSON/SSE/错误/304。现在仅缓存版本化 GET/200 JS/CSS，冷请求完整原样透传并异步填充，热请求才返回 br；已用真实 ngrok 资源验证首请求 740575 bytes、缓存请求 165070 bytes，解压 SHA-256 一致。
- **v16.3（2026-09-23）**：WS 保活——proxy 每 8s 向客户端发 WS ping（0x89 空帧），手机 WebKit 自动回 pong、pong 顺双向管道流到 dsh → 服务端不再因 ~15s 无响应关闭连接（4G/家宽丢包下手机 WS 每 14-18s 必死、触发 app 反复全量重同步的"20 秒才显示会话内容"）。注意：真因仍是 4G→东京 ngrok 机房的线路往返，保活只是稳住连接层；要家里/4G 达到公司 VPN 的 5s 需上中转（香港/内地 VPS + frp）。
- **v16.2（2026-09-23）**：修复 iPhone（iOS 16.4 Safari）"**历史加载失败：api gateway: Remote stream WebSocket failed（gateway/internal）**"。根因：dsh 客户端在网关 mux 握手路径调用 `AbortSignal.prototype.throwIfAborted` ~15 次，**Safari 17.2+/iOS 17.4 以下不支持**（安卓 Chrome 116 有原生所以正常）→ iPhone 上 ready 永不触发 → 连接层 `generationReadyTimeoutMs=15s` 超时中止 → 载入历史（session resume RPC → RemoteError("gateway/internal")）失败。polyfill 增加 `throwIfAborted`。
- **v16.1（2026-09-23）**：brotli 只作用于 **GET**（POST 响应随 body 变化，URL 相同会缓存串号——`/api/session/list` 等可能中毒）；排除 `text/event-stream`（SSE 长连接）。合包/main/vendor 等静态资源**补 cache-control**（上游 main.js 无缓存头 → Chrome 不缓存也不建 V8 字节码缓存 → 每次重解析；补后手机 HTTP 缓存 + 字节码缓存都生效，重复启动会越来越快）。
- **v16（2026-09-23）**：修复手机**"登录界面卡住 + 进入后一直转圈"**（WiFi/4G 都一样）。根因：**dsh_session 是 proxy 进程内存 token——proxy 一重启（重跑 start_remote_all / 看门狗拉起）所有已登录手机的会话全部作废** → 手机带旧 cookie 的请求全被拒（WS 升级 403、页面/接口 401）→ 应用连不上数据源 → 转圈。修复：**会话持久化**——登录即写 `proxy/sessions.json`（启动时恢复未过期会话，60s 周期落盘），proxy 重启不再踢手机；另加 **proxy.log 全量请求日志**（方法/URL/IP/状态/字节/耗时，慢请求标 SLOW、被中断标 ABORT、brotli 标 br-hit/br-miss），排查手机问题直接看日志。
- **v15（2026-09-23）**：修复手机 **4G 下"载入历史"20-30s**。根因：**dsh 升级重建前端 dist → 插件合包内容指纹（rev）全变**（本次 11:32 升到 0.1.5-rc.3，`dsh-web-frontend/dist` 重建）→ 手机旧缓存（旧 rev）作废 → 必须**一次性重下 ~12MB 合包**（gzip 4.48MB），4G+ngrok 下即 20-30s；升级完成后 bundle 有 `immutable` 缓存，日常重启（watchdog/手动，不升级）rev 不变，秒开。proxy 侧优化：**功能 8——大型文本资源 brotli-11→9 再压缩**（客户端支持 br 时，12MB 合包 gzip 4.48MB → **br 3.29MB，-27%**），按 rev URL 内存缓存，**启动时 loopback 换票后台预热**（首访即命中），未命中**立即透传不阻塞**+惰性预热（q9 线程池 ~0.8s，不卡事件循环）。
- **v14（2026-09-23）**：修复手机偶发 `Failed to load plugins`——**bundle 指纹（rev）过期**。dsh 前端按内容指纹 rev 内容寻址（index 里 `/plugins/??...&rev=<hash>`）：换票 303 后浏览器落在干净 `/`，而 index 无 cache-control → Safari 启发式缓存旧 index → dsh 重启/升级后 rev 变化（实测旧 rev 请求上游回 238B 文本/404，非 JS → loader 报 "bundle script ... failed to load"）。修复：**html 分支强制回 `cache-control: no-store`**，每次访问都拿当前 index/当前 rev；静态资源保留上游 `immutable` 缓存（rev 寻址天然安全）。根因排查：当前 rev 的 12.3MB 合包经隧道 gzip→4.7MB/5s 正常，代理与隧道均未破坏；唯一变量是 rev 过期。
- **v13（2026-09-16）**：适配 **dsh 0.1.5-rc.1/rc.2** 升级——手机（iOS 16.4 WebKit）报 `Failed to load plugins`。根因：0.1.5 新增的 `dsh-client-ui-sidebar-documentpreview`（PDF.js）在 bundle 顶层执行 `typeof Iterator.prototype.join !== 'function'` 引用了 **ES2024 `Iterator` 全局**，而 iOS < 17.4 无此对象 → ReferenceError → 插件 import 失败。① proxy polyfill 追加 **Iterator shim**（`Iterator` 构造 + `Iterator.prototype.join`/`[Symbol.iterator]`，并挂载到生成器与 Map/Set/Array 迭代器原型——iOS 16.4 上这些原生迭代器不共享 `Iterator.prototype`）、**URL.parse**、**Promise.try**（同为 PDF.js 用到的缺失 API），全部 typeof 守卫幂等；② 顺带验证：better-sidebar 0.18→0.19.1 不是本问题的成因（卸载/重装无影响）。
- **v12（2026-09-07）**：修复新版 dsh（≥ 0.1.2-rc.1）的**浏览器会话认证**——手机访问显示"需要 dsh web 授权"。① proxy 新增**换票自愈**：dsh 返回 401 时 302 到 `/?token=<dsh 启动 token>`，由 dsh 原生换 signed cookie（不再复制 dsh 内部 cookie 格式）；token 由一键脚本启动 dsh 时捕获写入 `proxy/dsh_token.txt`（`DSH_PROXY_DSH_TOKEN` 可覆盖，proxy 每请求读取，token 轮换无需重启）。② 修复**远程场景 gzip 破坏注入**：上游回 gzip/br 时旧代码向压缩流注入 polyfill 损坏响应（手机"socket hang up"）；v12 剥离 Accept-Encoding + html 分支防御性解压 → 明文注入 → chunked 明文回包（不再写死 content-length，消除此前 CL+TE 并存 Parse Error 隐患）。③ 一键脚本（.bat/.ps1 与 .sh 同步）：dsh web 启动输出逐行捕获 token 写入 proxy/dsh_token.txt；**proxy 也改为强制重启**（与应用代码更新）；proxy/dsh_token.txt 已加入 .gitignore（内含每进程随机 token，勿提交）。适配版本基线（0.1.2-rc.1）与升级再适配指引见 **§13**。
- **v10（2026-09-05）**：新增 **`start_ngrok.bat` / `start_ngrok.ps1`（只开 ngrok 隧道）**——双击即可：读 config.json 的 `ngrok_token`/`ngrok_host`（token 无效则交互询问写回）、只用本地 `ngrok\ngrok.exe`（避开 PATH 上 winget v3.3.1 旧版）、默认转发 3200（dsh-proxy，`-Port` 可改）、已在跑则直接打印现有 URL、前台同窗运行（关窗=停）。
- **v9（2026-08-24）**：新增 **DSH 的 npm 安装说明**——§2 依赖表加 dsh CLI 行；§5 步骤 ② 给出 npm 专用目录安装（mkdir + npm init + npm install @deepseek-ai/dsh，升级 npm update）与可选全局安装；新增「DSH 安装方式对比」表解释为何不用官方 README 的 npx / git clone（npx 缓存路径漂移、版本不可控；源码构建过重）；config.json.temp 的 dsh_install_dir 注释同步指向 §5 ②。
- **v8（2026-08-24）**：新增 **`start_remote_all.sh`（macOS/Linux 一键脚本）**——自动检测系统架构并下载对应 ngrok 二进制（darwin/linux × amd64/arm64）；ngrok 域名策略改为 **ngrok_host 静态域名优先（注册 ngrok 免费送 .ngrok-free.dev）+ 留空自动随机域名兜底**，trusted-host 以 ngrok API 拿到的真实公网域名为准；config.json.temp/README 全量同步。
- **v7（2026-08-24）**：提交前复查——polyfill 无条件注入（修 `AbortSignal` guard 隐患）、basic-auth 改用 timingSafeEqual、防爆破来源取 X-Forwarded-For（ngrok 下才有效）、删 ps1 死代码；proxy 逻辑单测通过（401/限速/502）。
- **v6**：config.json 字段改名对齐环境变量语义——`dshtmWebDir→dsh_install_dir`、`dshtmHome→dsh_home`、`ngrokHost→ngrok_host`、`proxyUser→proxy_user`、`proxyPassword→proxy_password`（见名知意，新用户友好）；config.json 补齐全部字段（proxy 凭据从 setx 环境变量同步）。
- **v5**：代码审查加固——dshtmHome 生效（DSH_HOME 环境变量）、ngrokHost/proxy 凭据纳入 config.json（去硬编码）、_Save-CfgToken 保留其他字段、前窗宿主语义（关窗=关 dsh）、proxy 加登录防爆破/会话清理/流错误兜底。
- **v4**：合并手册与 README 为单文档；补 Node.js 安装说明；`start_dsh_web_remote.*` 删除（并入一键脚本）；ngrok authtoken 走 config.json + 交互询问流程；`ngrok/` 整目录 git 忽略。
- v3：解决 content-length 截断 bug + 剥离 Origin 头绕开 fence 严格同源判定 + 扩展 polyfill → 手机/远程全功能验证通过。密码改环境变量配置。
- v2：ngrok basic-auth → proxy cookie 会话；polyfill 注入；修复 http-proxy selfHandleResponse 双写头崩溃。
- v1：初始方案探索（traffic policy basic-auth 语法 5 连踩坑；`--basic-auth` flag 已废弃）。
- 背景：iOS 16.4 无 `AbortSignal.any` + ngrok basic-auth 对 WS 弹窗 + Tailscale 中国大陆不可登录 → 自建 proxy 层解决全部三问题。

## 13. dsh 版本适配基线与升级再适配（必读）

> 本代理适配的是 **dsh 0.1.2-rc.1** 的行为。dsh 升级可能改掉下列行为，届时需要**按 §13.3 自查并小改**；
> 设计上已尽量把耦合降到最低（见 §13.2「刻意不耦合」），通常再适配只改一两处字符串/状态码，10 分钟以内。

### 13.1 本次适配基线（2026-09-07 实测）

| 包 | 版本 | 说明 |
|---|---|---|
| `@deepseek-ai/dsh` | **0.1.2-rc.1** | CLI / 启动器（`dsh web --trusted-host <域名> --port 3080`） |
| `@deepseek-ai/dsh-client-connection` | **0.1.2-rc.1** | 浏览器会话认证（token 换票 + signed cookie）在此实现 |
| `@deepseek-ai/dsh-web-frontend` | **0.1.2-rc.1** | 前端 dist（index HTML + JS bundle，polyfill 注入对象） |
| `@deepseek-ai/dsh-web-app` | **0.1.2-rc.1** | Web 服务主进程（渲染/静态服务） |
| （2026-09-16 实测）`@deepseek-ai/dsh` 全家桶 | **0.1.5-rc.1 / 0.1.5-rc.2** | 升级后仅需追加 v13 polyfill（Iterator/URL.parse/Promise.try），token 换票 / 401 文案 / gzip 行为均不变，见 §13.2 #8 |

适配依据直接取自安装包源码（`dsh-client-connection/lib/index.js`）与实测：

- `TOKEN_QUERY = "token"`（L199）；换票条件：`GET /` + 仅 1 个 token + `tokenMatches` + Host 可解析 → `303 + Location:/ + Set-Cookie(dsh-auth-*)`（L366-385）；
- 未换票/无有效 cookie → **401** + 正文 `dsh web authentication required; reopen the URL printed by dsh web.`（L419-424）——手机上看到的「需要 dsh web 授权」即此文案；
- cookie 按 Host 绑定、实测 30 天（`Max-Age=2592000`），**跨 dsh 重启有效**（密钥持久化，登录一次 30 天内无需再换）；
- Host 白名单 fence：非 `--trusted-host` 域名 → 403（代理链路只放行 ngrok 静态域名）；
- 远程访问路径（带 x-forwarded-*）上游会把 HTML 回成 **gzip/br**（实测 3658B gzip ≈ 26.5KB 明文），本地直连为明文。

### 13.2 耦合点清单（dsh 改了这里 → 我方要动）

| # | dsh 现在的行为（0.1.2-rc.1） | 我方的适配（文件位置） | 若 dsh 改了会怎样 / 怎么改 |
|---|---|---|---|
| 1 | 缺会话 cookie 时对 `/` 回 **401** | `server.js` heal 分支：dsh 401 且 pathname=`/` 且已过代理认证且无 `?token=` → 302 到 `/?token=<启动token>` | 状态码/判据变了 → 换票不触发（手机仍见授权页）。按新行为调整 heal 条件即可 |
| 2 | 换票入口 **`/?token=<启动token>`**（`TOKEN_QUERY="token"`），成功回 303+Set-Cookie | 依赖此入口做自愈换票（`dsh_token.txt` 由脚本捕获） | **若 dsh 删除/改名这个入口** → 需更换方案（回退到「读 `.credentials.yaml` 密钥复刻 cookie」——该方案已在独立实例验证过构造正确，见 SESSION_MEMORY，或跟随 dsh 新机制） |
| 3 | 启动时打印 `dsh web: http://127.0.0.1:3080/?token=xxx` | `start_remote_all.ps1/_Dsh-Line` 正则捕获写 `proxy/dsh_token.txt` | 输出格式变了 → 捕获失败（`dsh_token.txt` 无更新）。改正则即可；也可用 `DSH_PROXY_DSH_TOKEN` 环境变量兜底 |
| 4 | `--trusted-host <域名>` 白名单 fence（403） | 脚本以 ngrok 真实公网域名启动 dsh | 参数名/语义变了 → 远程 403。改脚本启动参数 |
| 5 | 远程路径 HTML 回 **gzip/br/deflate** | `server.js`：转发前剥 `Accept-Encoding` + html 分支防御性解压 → 明文注入 | 压缩算法变了 → 增加对应解压分支（现有 gzip/br/deflate 已覆盖主流） |
| 6 | WS 握手认 cookie 会话 | proxy cookie 会话（登录一次全通） | 握手鉴权方式变了 → 调整 upgrade 分支 |
| 7 | 前端（index bundle 或 client 插件）用 `AbortSignal.any` 等新 API | 无条件注入 polyfill（幂等，勿加 `includes` guard） | 页面用了更新的 API → 扩 polyfill 即可 |
| 8 | **0.1.5 新增** `dsh-client-ui-sidebar-documentpreview`（PDF.js）bundle 顶层引用 **ES2024 `Iterator` 全局**（`typeof Iterator.prototype.join !== 'function'`（这类检测在 iOS<17.4 上 ReferenceError → 插件 import 失败） | proxy polyfill 追加 **Iterator shim**（构造 + `Iterator.prototype.join`/`[Symbol.iterator]`，挂到生成器与 Map/Set/Array 迭代器原型）+ **URL.parse**/**Promise.try**（均为 typeof 守卫、幂等注入） | 前端又引入更新的 ES 全局 → 扩 polyfill 即可 |
| 9 | 前端 bundle 按**内容指纹 rev 内容寻址**：index 引用 `/plugins/??...&rev=<hash>`，dsh 重启/升级后 rev 变化，旧 index 引用旧 rev → 404/错误文本 | `server.js` html 分支强制回 **`cache-control: no-store`**（每次都拿当前 index/当前 rev）；静态 bundle 保留上游 `immutable` 缓存（rev 寻址安全） | 若 dsh 改用固定 URL（无 rev 寻址）可去掉 no-store；若 rev 变为进程内随机（每次重启都变）则 no-store 是必须项 |），且用 `URL.parse` / `Promise.try`；iOS < 17.4 无 `Iterator`、iOS < 17.4 无 `URL.parse`、Safari < 18 无 `Promise.try`，缺失时手机报 `Failed to load plugins` | v13 polyfill：注入 `Iterator`（`join` + `[Symbol.iterator]`，含生成器/Map/Set/Array 迭代器原型挂载）、`URL.parse`、`Promise.try` | 前端又引用更新的 ES 提案 API（如 `Object.groupBy`、`Array.fromAsync`、`RegExp.escape`）→ 按同样模式扩 polyfill（注意与语法差异不同：polyfill 只救 API 缺失，救不了新语法解析失败） |
| 10 | dsh **升级重建 dist → 所有 rev 全变**（实测 0.1.5-rc.2→rc.3，`dsh-web-frontend/dist` 重建）→ 手机一次性重下 ~12MB 合包；日常重启不升级 rev 不变 | proxy **功能 8**：仅版本化 JS/CSS 合包使用 brotli-6 缓存；冷请求先透传并异步填充，热请求返回 br；聊天 API、JSON、SSE、错误、Range 不进入缓存 | dsh 若改用固定 URL（无 rev 寻址）可去掉 br 缓存；若缩小合包体积则收益变小，代码无需改 |

### 13.3 刻意不耦合的部分（dsh 怎么改都不用动）

- **cookie 内部格式**：名字（`dsh-auth-<sha256(authority)>`）、载荷 (`v1.{...}.{hmac}`)、密钥存储（`.credentials.yaml` 的 `client-connection/browser-session`）。v12 改用「dsh 原生换票」，不复制这些格式——只要 `/?token=` 换票入口还在，dsh 随便改 cookie 细节都不影响本代理。
- **签名密钥读取**：曾实现「读密钥复刻 cookie」并验证构造正确，但 live 实例拒收（疑进程内存密钥≠磁盘记录，成因未决）→ 弃用密钥方案、改用 token 换票，顺带把这块耦合彻底去掉。

### 13.4 升级 dsh 后自查（runbook，约 10 分钟）

1. 升级：在 `dsh_install_dir` 执行 `npm update @deepseek-ai/dsh`（或官方升级方式）。
2. 重跑 `start_remote_all.bat`（脚本自动重启 dsh + 捕获新 token + 重启 proxy）。
3. 无痕窗口走完整链路（§7 验证命令 + 下面完整链路）：登录 proxy → `GET /`（302 换票）→ `/?token=`（303+Set-Cookie）→ `GET /` **200 且含 polyfill**。
4. 手机实测一遍；若出现「需要 dsh web 授权」→ 查 §8 对应行；若 401 文案/换票参数已变 → 对照 §13.2 表改 `server.js` 对应处。
5. 把新基线版本与改动补进 §13.1 与 §12 变更记录。

---

## 14. Antigravity Web 总控台（`/ag` & `/hub`）与 FT 联邦自治引擎（`v0.0.6.5` 基线）

自 `v0.0.4.0` 起，`proxy/server.js` 在保留全部 DSH 反向代理能力的基础上，内置完整的 **Antigravity（`agy`）Web 控制台与多项目有界自治引擎**（共享 Cookie 鉴权，零新增第三方 npm 依赖，前端严格 ES5 兼容 iOS 16.4 Safari）。

### 14.1 核心模块一览（`proxy/`）

| 文件 | 职责 |
|---|---|
| `proxy/antigravity.js` | `/ag` & `/hub` HTTP/SSE 主适配层、FT 联邦工作室发现（中台 `SimpleFileBrain/` + 项目内嵌 `<Project>/SimpleFileBrain/`）、会话状态机、文件树与持久化已读水位（`ag_read_state.json`） |
| `proxy/antigravity.html` + `proxy/web/antigravity.{css,js}` | 外置精简骨架（`<350` 行）+ 100% ES5 前端：3-Tab 左侧栏（项目/工作室/直达）、`112px` 精简折叠栏、左下角 Gemini 账号与实时额度卡片、消息底栏快捷复制/工单折叠、双层滑动窗口、右侧 Q&A 刻度轨、传图与文件停靠栏 |
| `proxy/agy-account.js` | **(`v0.0.6.4`)** 官方 `agy` CLI 账号与实时额度服务：`agy login --status`、`agy usage --json`（60s 缓存 + `?refresh=1` + 异常优雅降级零 500）、`agy login --no-browser`（单例防并发 `409` + 5min 超时 + `shutdown()` 清理）与 `agy logout`，内置日志脱敏 |
| `proxy/auto-driver.js` + `proxy/auto-driver-cli.mjs` | 多项目并行槽位有界自治调度器（中台默认分仓写域 `FTEngineMaster→code:ftengine` / `ToolsDev→code:tools` / `AssetDev→assets:sharedassets` / `WorldWriter→lore:worldlore`，支持工单 `write_domain:` 覆盖；同子项目同仓仍严格互斥）、中台/子项目停机自动上报（Step 6C `P-UP-CORE-*` / `R-UP-*`） |
| `proxy/retry-policy.js` | **(`v0.0.6.4`)** 有界自动重试与根因分类：瞬时故障支持 `15s→30s→60s` 递增退避与 3 次同因放弃；429 / `RESOURCE_EXHAUSTED` / `Individual quota reached` / `quota exceeded` 归类为 `QUOTA_EXHAUSTED`（`retryable: false`），保留 `Resets in ...` 提示并在**第 1 次失败即触发 `FUSE_TRIPPED` 秒停（0 无效重试）** |
| `proxy/atomic-file-store.js` + `proxy/post-receipt.mjs` | 按路径串行写队列 + `.tmp` 原子替换（Windows `EPERM/EBUSY/EACCES` 6 次退避重试）；`post-receipt.mjs` 原子投递工单回执并默认轻量唤醒（支持 `--no-wake` / `DSH_NO_WAKE=1`） |
| `proxy/idle-inbox-watcher.js` | 空闲态收件箱哨兵（方案 A）：30s 轮询 `P0`/`P1` 未处理单，单 ID 幂等唤醒、目标忙碌零打断转空闲补醒、`auto-driver` 运行态让位 |
| `proxy/flow-logger.js` | 每日零 Token 单行流程运行日志（`FlowLogs/流程日志-YYYY-MM-DD.md`，子项目双写），支持 `GET /ag/api/flow-log/today` 只读查询 |
| `proxy/memory-archive.js` | **(`v0.0.6.3` → `v0.0.6.5`)** 每日 00:05 / 停机零 Token 联邦记忆归档、48h 收件箱与 `board.md` 零删除滚存瘦身、派生摘要防套娃过滤，以及归档后**自动链式触发 `summarize-memory.mjs --scope all`** 刷新日/周/月摘要与 `_ACTIVE_MEMORY_VIEW.md`（故障静默降级） |

### 14.2 关键新增 API 与 CLI 速查（`v0.0.6.0` ~ `v0.0.6.5`）

- **账号与实时额度（`v0.0.6.4` · 均受 Cookie 鉴权保护）**：
  - `GET /ag/api/account/status[?refresh=1]`：读取 `agy login --status` 与 `agy usage --json`（含 `Gemini Models` / `Claude and GPT models` 的 `5h` & `weekly` 百分比与重置倒计时）
  - `POST /ag/api/account/login/start` / `POST /ag/api/account/login/code` / `POST /ag/api/account/login/cancel` / `POST /ag/api/account/logout`：无浏览器 3 步 OAuth 远程登录/切号与安全退出
- **记忆系统 v2.1 与流程日志（`v0.0.6.1` ~ `v0.0.6.5`）**：
  - `POST /ag/api/memory/refresh-view`：按需 0 Token 重算滑动视图与日/周/月摘要，接受 `{ scope: "daily|weekly|monthly|view|all", date: "YYYY-MM-DD", week: "YYYY-MM_Wx", month: "YYYY-MM", project: "all|<Prj>", dryRun }`（非法入参返回 `400`）
  - `GET /ag/api/memory/status` / `POST /ag/api/memory/archive` / `POST /ag/api/memory/remind-weekly`
  - `GET /ag/api/flow-log/today[?date=YYYY-MM-DD&project=<Prj>]`
  - Web AG「🧠 按身份找回记忆」（`recoveryPrompt`）已统一引导中台与子项目 Agent 优先阅读 `<brain>/MemoryArchive/_ACTIVE_MEMORY_VIEW.md`
- **自治驱动器 CLI（`proxy/auto-driver-cli.mjs`）**：
  ```powershell
  node proxy/auto-driver-cli.mjs status [--project <Prj>]
  node proxy/auto-driver-cli.mjs start --mission "..." [--project <Prj>] [--initiator PM|PM_Ops|HUMAN] [--review-role PM_Ops|PM] [--mode auto|day|night] [--priority ALL|P0_ONLY|P0_P1] [--tickets T-1,T-2] [--roles R1,R2] [--max-total 8] [--max-retry 2] [--max-conc 2]
  node proxy/auto-driver-cli.mjs add --run <runId> --tickets T-3,T-4 [--project <Prj>]
  node proxy/auto-driver-cli.mjs signal --run <runId> --status GOAL_SATISFIED|REDLINE_STOP [--summary "..."] [--project <Prj>]
  node proxy/auto-driver-cli.mjs stop [--reason "..."] [--project <Prj>]
  ```
- **家里 WiFi 局域网直连（可选 `listen_lan: true`）**：默认仅监听 `127.0.0.1:3200`；在 `config.json` 中将 `"listen_lan": true`（或设置 `DSH_PROXY_LISTEN_LAN=1`）后监听 `0.0.0.0:3200`（仍严格受代理登录密码与 Cookie 鉴权保护），同局域网手机可直接访问 `http://<电脑局域网IP>:3200/ag` 实现 `<5ms` 秒开，避开 ngrok 双程出国绕路与 Visit 拦截页；出门仍继续使用 ngrok 域名。
- **优雅空闲重载**：向 `tmp/reload-proxy.flag` 写入 JSON 或文本即可安排 `3200` 等待全部会话自然 `idle` 后安全退出由看门狗拉起（严禁在并发自治驱动运行中强杀 `3200`）。

### 14.3 全量自动化验证（98/98 PASS）

```powershell
# 运行 proxy 下全部零依赖单元测试（覆盖代理、Brotli、Web AG、账号与 OAuth、429 秒停、原子写、哨兵、FlowLogs、48h 瘦身与记忆 v2.1）
node --test proxy\*.test.cjs
```