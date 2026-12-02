# 法律工作 Agent 登录入口

基于开源 dsh 做的法律工作 Agent 登录原型，零依赖静态站点，双击 `index.html` 即可跑。

## 页面流程

```
index.html            登录（账号密码 / 验证码 / 扫码）
forgot-password.html  找回密码（三步向导）
register.html         申请开通工作区
dashboard.html        登录成功后的 DSH 风格工作区
```

登录与注册都只认邮箱或手机号，模型由服务端内置，用户无需自行配置。登录成功后统一走 `DSH.buildEntryUrl(user)` 决定落点：填了 `entryUrl` 跳真实 DSH，留空进本地演示工作区。

## 演示账号

| 项目 | 值 |
|---|---|
| 邮箱 | `admin@dsh.local`（管理员）、`lawyer01@dsh.local` |
| 手机号 | `13800138000`、`13900139000` |
| 密码 | `123456` |
| 登录 / 注册验证码 | `8888` |
| 找回密码验证码 | `888888` |

图形验证码随机生成，点图片可刷新。

演示参数（直接跳到某一屏看效果）：

- `index.html?tab=sms`、`index.html?tab=qr`
- `forgot-password.html?step=2`、`?step=3`
- `index.html?reset=ok`（重置成功提示）、`?logout=1`（已退出）、`?need=1`（未登录拦截）

## 三种登录方式

1. **账号密码**：邮箱或手机号 + 密码 + 图形验证码，可勾选保持登录。
2. **验证码**：邮箱或手机号 + 4 位验证码，60 秒倒计时；未开通的账号会提示先申请。
3. **扫码**：Canvas 绘制二维码，90 秒失效后遮罩并支持刷新（演示占位，真实场景接企业微信或自建扫码轮询）。

## 找回密码三步

验证身份（手机号 / 邮箱二选一）→ 6 位分格验证码（自动跳格、退格回退、支持整段粘贴）→ 设置新密码（实时强度条，校验长度、字母数字、两次一致、不得与原密码相同）。重置成功后带账号回到登录页并提示。

## 后续接 DSH 后端：只改一个地方

`assets/auth.js` 里的 `DSH` 对象就是对接口。页面所有登录、会话、发消息都走它，替换方法体即可，不用改 HTML 和 CSS。

```js
const DSH = {
  baseUrl: '',                         // 填你们自己的服务地址
  entryUrl: '',                        // 登录成功后跳转的真实 DSH 地址，留空则进本地演示工作区

  async login(account, password) {},   // -> { ok, user | msg }
  session() {},                        // -> { account, name, dept, role, at } | null
  setSession(user) {},
  clearSession() {},

  byAccount(val) {},                   // 演示账号用，接后端后可留空
  byPhone(phone) {},
  byEmail(email) {},
  users() {},
  save(users) {},

  async sendMessage(payload) {}        // -> { ok, reply }
};
```

- `entryUrl`：登录成功后的落点。要带 token 或单点登录参数，改 `buildEntryUrl(user)` 这一个方法。
- `login`：登录入口，成功后 `setSession` 写入会话，再按 `buildEntryUrl` 跳转。
- `session` / `setSession` / `clearSession`：登录态，现在是 localStorage，生产建议换成 httpOnly Cookie。
- `sendMessage`：工作区输入框提交时调用，`payload` 形如 `{ message, workspaceId }`。现在返回「尚未接入 DSH 后端」的占位回复，接好后界面不用动。

## 文件结构

```
├─ index.html                 登录（三通道）
├─ forgot-password.html       找回密码
├─ register.html              申请开通
├─ dashboard.html             DSH 风格工作区
└─ assets/
   ├─ app.css                 全部样式（认证页 + 工作区）
   └─ auth.js                 数据层、DSH 对接层、各页面交互
```

`app.css` 里保留了 `.app/.side/.topbar` 一套企业工作台样式，当前页面没用到，方便以后要换成后台式工作区时直接取用。

## 安全提醒

验证码、图形验证码、密码强度目前都是前端演示，真实系统里必须在服务端校验并做频率限制、错误次数锁定和会话吊销。重置密码后要吊销该账号所有旧会话，并给用户发一条安全提醒。
