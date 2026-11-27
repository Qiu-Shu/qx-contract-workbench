# 庭序 律师 AI · 个人身份服务

服务向获邀邮箱提供注册、验证、登录、重置密码和注销入口。网页和 API 共用一个来源。账号状态保存在 PostgreSQL，桌面卷宗不进入服务端。平台模型入口固定返回 503。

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
- `GET /api/me` 只返回状态、用户 ID、展示名和关闭的平台开关。缺少有效会话时返回 401。`POST /v1/chat/completions` 固定返回 `PLATFORM_MODEL_DISABLED`，不访问模型。
- 网页中点击“确认申请注销”会调用 `POST /api/account/deletion-request`。需本人在五分钟内登录并明确确认。请求成功后账号进入待注销状态，所有云会话被撤销。
- 管理员可在受控主机以 `ACCOUNT_ADMIN_DATABASE_URL` 执行 `npm run account:disable -- <user_id>` 停用账号；确认本人注销请求后执行 `npm run account:purge-request -- <user_id>`，同时从邀请名单移除邮箱。该命令只处理待注销账号。凭据与会话随用户删除，短期认证验证记录按有效期失效。已生成的备份按部署保留期到期清除。此服务无法删除本地卷宗或已导出的文件。
- 服务日志记录请求 ID、路由模板、状态码和耗时。代理、邮件服务和托管数据库也需单独限制访问日志字段、访问者和保留期。代理不得记录带 token 的查询串或认证请求体。

## 恢复演练

`npm run test:restore` 使用两个独立 PostgreSQL 实例，调用系统 PATH 或 `PG_BIN` 目录中的同一大版本 `pg_dump` 和 `pg_restore`。合成账号包括一个已停用用户。测试验证外键关联、身份 ID、密码登录和停用状态。

生产备份和恢复由部署方在实际托管实例启用并演练。将备份恢复到新实例，校验迁移摘要与认证表关系，核对恢复点之后的停用和注销请求。切流前撤销恢复出来的历史会话和临时验证记录，避免恢复已撤销的会话。生产保留期、PITR 窗口、告警与邮件送达仍需实际配置。

## 依赖依据

SQL 第一份迁移由锁文件中的 Better Auth 生成，可用 `node test/run-postgres.mjs schema` 对空临时实例重新输出对照。新增迁移保留已执行脚本，文件顺序为三位数字前缀。桌面浏览器 SDK 构建使用同一锁文件。服务器依赖不嵌入 Electron。集成依据见 [Fastify](https://better-auth.com/docs/integrations/fastify)、[Electron](https://better-auth.com/docs/integrations/electron) 和 [数据库](https://better-auth.com/docs/concepts/database)。
