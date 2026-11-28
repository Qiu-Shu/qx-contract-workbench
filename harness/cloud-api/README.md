# 庭序 律师 AI · 个人身份服务

服务向获邀邮箱提供注册、验证、登录、重置密码和注销入口。网页和 API 共用一个来源。账号与平台额度保存在 PostgreSQL。平台模型默认关闭。启用后，请求中的当前上下文会发送给已配置的供应商，服务端只持久化请求摘要、计量和结算记录。

## 本地开发

使用 Node.js 24.9 以上、npm 和 PostgreSQL 17。云包独立安装，不把服务端依赖分发到桌面。

```sh
npm ci
npm run typecheck
npm run build
npm test
```

默认测试在临时目录创建一个只监听回环地址的 PostgreSQL，迁移由临时所有者执行，HTTP 请求使用只有表读写权限的账号。邮件保存在测试进程内。测试结束后关闭实例。无需设置任何生产连接串。请以普通系统用户运行 PostgreSQL 测试。

`npm run test:browser` 使用单独的 Chrome 用户目录验证注册、邮件验证、登录、退出和重置。先构建并用 `CHROME_PATH` 指向可用的 Chrome。`npm run test:electron` 还需用 `TEST_ELECTRON` 指向通用 Electron 可执行文件，安装相邻桌面源码及本包，验证正式桌面账号模块。测试用 IPC 代替操作系统分派深链。默认测试不启动浏览器。

## 运行一个实例

将迁移所有者和运行账号分别注入为 `MIGRATION_DATABASE_URL`、`DATABASE_URL`。运行账号只需访问本服务独占数据库中的账号表。首次部署在该数据库准备以下角色和授权。凭据由部署环境另外设置。

```sql
-- 管理员在本服务数据库执行，表由迁移账号创建
CREATE ROLE tingxu_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO tingxu_api;
-- 运行 npm run migrate 后由迁移所有者执行
GRANT SELECT, INSERT, UPDATE, DELETE ON
  "user", "session", account, verification, "rateLimit" TO tingxu_api;
-- 仅在启用平台模型前追加。开户、增加额度和人工核对使用单独受控的管理连接。
GRANT SELECT, UPDATE(balance,held) ON platform_wallet TO tingxu_api;
GRANT SELECT, INSERT, UPDATE ON platform_request TO tingxu_api;
GRANT INSERT ON platform_ledger TO tingxu_api;
```

1. 配置迁移所有者连接，执行 `npm run migrate`。迁移在事务及咨询锁内执行，重复执行检查已应用文件的 SHA-256。服务启动不会迁移数据库。
2. 为服务设置下列环境变量。开发测试如需本地收件，使用只监听回环地址的 SMTP 接收器。首次真实发送前需有自己的发件配置与授权。
3. 执行 `npm start`，打开 `AUTH_ORIGIN/sign-in`。生产环境由 TLS 反向代理提供同源页面与 API。容器构建上下文为此目录，Dockerfile 的运行阶段只保留运行依赖、编译代码和迁移。

| 配置 | 用途 |
| --- | --- |
| `AUTH_ORIGIN` | 对外完整 HTTPS 来源，无结尾斜杠。开发环境允许 `http://127.0.0.1:4100`。 |
| `BETTER_AUTH_SECRET` | 服务密钥，使用至少 32 个随机字节生成。 |
| `DATABASE_URL` | 运行账号 PG 连接串。托管数据库按供应商配置验证证书和 TLS。 |
| `INVITED_EMAILS` | 逗号分隔的获邀邮箱，小写匹配。空值关闭新注册，重启加载变更。移除邀请不自动停用既有账号。 |
| `MAIL_FROM`、`SMTP_HOST` | 发件地址与 SMTP 主机。 |
| `SMTP_PORT`、`SMTP_TLS` | 默认端口 465、隐式 TLS。显式指定 465 时设置 `SMTP_TLS=implicit`。STARTTLS 通常使用 587，生产要求 TLS。 |
| `SMTP_USER`、`SMTP_PASSWORD` | SMTP 认证，仅注入服务进程。 |
| `PORT`、`BIND_HOST` | 默认 `127.0.0.1:4100`。容器内监听全部接口，部署时只允许反向代理连接。 |
| `TRUSTED_PROXY_IP` | 确切代理地址或受控网段。代理须重写客户端来源头。直连时留空，限流使用实际连接地址。 |

应用拒绝其他网页来源。Better Auth 的 Electron 插件使用单斜杠 Origin `cn.tingxu.lawyer:/`，系统回调为 `cn.tingxu.lawyer://auth/callback`。主进程使用官方一次性验证码与 PKCE 交换会话。云端开户不能自动关联本机卷宗。

## 接口和账号生命周期

- `/api/auth/*` 使用锁定版本的 Better Auth；邮箱验证后才能获得会话。注册邀请在服务端创建用户的入口检查。库可能为未获邀注册返回通用响应；数据库不会创建用户，也不会发出验证邮件。
- `GET /api/me` 返回状态、用户 ID、展示名和平台资格。服务启用且本人已开通时，另返回固定的 `platformModel`。缺少有效会话时返回 401。桌面的原生协议使用 `POST /v1/messages`。`POST /v1/chat/completions` 保留关闭响应。
- 网页中点击“确认申请注销”会调用 `POST /api/account/deletion-request`。需本人在五分钟内登录并明确确认。请求成功后账号进入待注销状态，所有云会话被撤销。
- 管理操作通过下列命令执行。停用会撤销云会话。清除须先确认本人的注销请求并结清全部未决预占，然后从邀请名单移除邮箱。清除后用户与钱包的绑定解除，账号凭据和会话随用户删除。余额流水、去除账号关联的钱包以及管理操作留作核对，保留期由部署者明确。短期认证记录按有效期失效，备份按部署保留期清除。本机卷宗由本人管理。
- 服务日志记录请求 ID、路由模板、状态码和耗时。代理、邮件服务和托管数据库也需单独限制访问日志字段、访问者和保留期。代理不得记录带 token 的查询串或认证请求体。

## 平台模型与试用额度

服务默认不发起供应商调用。仅在完成定价核验、授权的真实技能验收并决定上线后设置 `PLATFORM_MODEL_ENABLED=1`。所有配置只进入云进程。生产端只接受固定的 DeepSeek HTTPS Messages 接口，开发实例可使用回环 HTTP 的 `/v1/messages`。

| 环境变量 | 含义 |
| --- | --- |
| `PLATFORM_MODEL`、`PLATFORM_API_KEY` | 单个批准的模型与供应商密钥。真实端只接受锁定 Harness 目录中的 `deepseek-flash` 或 `deepseek-v4-pro`。 |
| `PLATFORM_ENDPOINT` | 默认 `https://api.deepseek.com/anthropic/v1/messages`。桌面请求不能选择上游。 |
| `PLATFORM_RATE_VERSION` | 已核准费率版本。更改费率时更换版本，旧请求继续使用其保存的费率。 |
| `PLATFORM_INPUT_RATE`、`PLATFORM_CACHE_READ_RATE`、`PLATFORM_CACHE_WRITE_RATE`、`PLATFORM_OUTPUT_RATE` | 每 token 的正整数额度单位 `microcredit`。上线前将实际计费换算成可精确表示的整数单位，确认四项用量的含义。 |
| `PLATFORM_MAX_INPUT_TOKENS`、`PLATFORM_MAX_OUTPUT_TOKENS` | 输入配置须覆盖供应商实际硬上限，含系统、工具与缓存。真实端最低为所附目录的完整 1,048,576 token 上下文。输出受请求及服务配置共同限制。 |
| `PLATFORM_MAX_REQUEST_BYTES`、`PLATFORM_MAX_CHARGE`、`PLATFORM_TIMEOUT_MS` | JSON 输入字节上限、单次预占上限和供应商硬超时。没有可用费率默认值。 |

`POST /v1/messages` 需要有效 Better Auth Cookie、JSON 请求、`stream:true` 和 UUID 格式的 `Idempotency-Key`，支持文本与工具调用。预占等于完整输入上限乘三类输入的最高单价，加上本次输出上限乘输出单价。预占不足返回 402，未开通返回 403。同键同内容重试返回 409 并给出原状态，同键换内容返回 `IDEMPOTENCY_CONFLICT`。供应商只收到服务器构造的头。可信最终用量完成结算后才转发 SSE 的 `message_stop`。

`GET /api/model-requests/<UUID>` 只返回本人的请求。余额、预占和消费以整数字符串传输。最终消费未知时 `charged` 为 null。其他用户和未知请求均返回 404 / `UNKNOWN_REQUEST`。客户端重启或传输故障先查原键。已接收请求不会重放正文。开通用户可从 `GET /api/usage` 查看余额、在途预占及可用额度，`GET /models` 只返回本实例开放的模型。

使用受控的 `ACCOUNT_ADMIN_DATABASE_URL`。每次动作生成独立操作 UUID，重试复用同一个。操作者填受控身份标识，原因填简短代码，勿包含案情。单次授额和消费核对示例使用参数占位符。

```sh
node dist/platform-admin.js grant USER_ID OP_UUID OPERATOR REASON AMOUNT
node dist/platform-admin.js adjust USER_ID OP_UUID OPERATOR REASON SIGNED_AMOUNT
node dist/platform-admin.js disable USER_ID OP_UUID OPERATOR REASON
node dist/platform-admin.js pending [NEXT_CURSOR]
node dist/platform-admin.js release USER_ID OP_UUID OPERATOR REASON REQUEST_UUID
node dist/platform-admin.js settle USER_ID OP_UUID OPERATOR REASON REQUEST_UUID INPUT OUTPUT CACHE_READ CACHE_WRITE
node dist/platform-admin.js purge-request USER_ID OP_UUID OPERATOR REASON
node dist/platform-admin.js verify
```

客户端关闭后，服务尽量继续接收供应商回执。已派发但没有可信终态的请求保留预占并进入 `reconciliation_required`。服务重启会识别已过期限的派发。值班人员按 `pending` 中的请求与供应商编号查账，确认未计费后执行 `release`，取得可信用量后执行 `settle`。运维需为待核对时长设定检查周期和告警。服务不会自行按零结算。

## 恢复演练

`npm run test:restore` 使用两个独立 PostgreSQL 实例，调用系统 PATH 或 `PG_BIN` 目录中的同一大版本 `pg_dump` 和 `pg_restore`。合成账号包括一个已停用用户。测试验证外键关联、身份 ID、密码登录和停用状态。

生产备份和恢复由部署方在实际托管实例启用并演练。将备份恢复到新实例，校验迁移摘要与认证表关系，核对恢复点之后的停用和注销请求。切流前撤销恢复出来的历史会话和临时验证记录，避免恢复已撤销的会话。生产保留期、PITR 窗口、告警与邮件送达仍需实际配置。

平台恢复命令为 `node test/run-postgres.mjs platformRestore`。测试使用两个独立 PG，对已结算请求、未决预占、管理员核对和清除后的流水逐项对账。普通网关验收为 `node test/run-postgres.mjs platform`，桌面联调为 `node test/run-postgres.mjs desktop-platform`。均使用本地合成供应商。恢复到新环境时先保持平台关闭，运行 `node dist/platform-admin.js verify` 核验各钱包、预占、流水以及实际费率。用 WAL 和独立的最新可信记录补齐快照之后的交易与停用操作，逐笔核对供应商账单。在不能确认恢复点之后的收支和请求标识时保持停止派发，以免再次提交已计费调用。

恢复门禁由部署者保持 `PLATFORM_MODEL_ENABLED` 关闭。恢复演练还在备份后模拟供应商已接收请求、首个响应头发出前断线，随后把旧快照恢复到另一库。旧库账目内部一致，但没有这一请求；关闭状态下查询和重发均返回 503，模拟供应商接收次数始终为一次。程序当前不能自动识别被误配为启用的旧恢复库。

管理员的 `pending` 按进入队列的时间、钱包和请求编号返回最多 100 项。将回执的 `nextCursor` 传给下一次调用，直至其为 null。已核对的行退出队列，同一时刻新增的行按钱包与请求编号区分。新一轮巡查从第一页开始。

## 依赖依据

SQL 第一份迁移由锁文件中的 Better Auth 生成，可用 `node test/run-postgres.mjs schema` 对空临时实例重新输出对照。新增迁移保留已执行脚本，文件顺序为三位数字前缀。桌面浏览器 SDK 构建使用同一锁文件。服务器依赖不嵌入 Electron。集成依据见 [Fastify](https://better-auth.com/docs/integrations/fastify)、[Electron](https://better-auth.com/docs/integrations/electron) 和 [数据库](https://better-auth.com/docs/concepts/database)。
