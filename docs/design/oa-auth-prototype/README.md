# OA 登录 / 找回密码 参考实现

`qx-contract-workbench` 的设计参考原型，零依赖静态演示，双击 `index.html` 即可运行。用于参照「OA 系统登录 + 找回密码」的完整页面与交互流程，不接后端，账号数据存在浏览器 localStorage。

> 本目录只是界面与流程参考，不参与桌面端构建，也不包含任何真实客户信息。演示用账号、手机号、案件名称均为虚构。

## 一、演示账号

| 项目 | 值 |
|---|---|
| 工号 / 密码 | `admin` / `123456`（系统管理员） |
| 工号 / 密码 | `lawyer01` / `123456`（普通用户） |
| 绑定手机号 | `13800138000`、`13900139000` |
| 登录短信验证码 | `8888` |
| 找回密码验证码 | `888888` |

图形验证码随机生成，点击图片可刷新。

## 二、页面与流程

```
index.html               登录（三条登录通道）
├─ 账号密码登录          工号/手机号 + 密码 + 图形验证码 + 记住登录
├─ 短信验证码登录        手机号 + 60 秒倒计时验证码，校验手机号是否已绑定
└─ 扫码登录              Canvas 绘制二维码，90 秒失效 + 遮罩刷新
forgot-password.html     找回密码（三步向导）
├─ 第 1 步 验证身份      手机号 / 企业邮箱二选一，校验账号是否存在
├─ 第 2 步 输入验证码    6 格分格输入，自动跳格、退格回退、支持整段粘贴
└─ 第 3 步 设置新密码    实时密码强度条，校验长度/字母数字/两次一致/不得与原密码相同
register.html            申请开通账号（工号、姓名、手机号、部门、密码、协议）
dashboard.html           登录成功后的工作台，含登录守卫与退出登录
```

演示参数（方便直接跳到某一屏看效果）：

- `index.html?tab=sms`、`index.html?tab=qr`
- `forgot-password.html?step=2`、`?step=3`
- `index.html?reset=ok`（重置成功提示）、`index.html?logout=1`（已退出提示）

## 三、文件结构

```
docs/design/oa-auth-prototype/
├─ README.md                  本说明
├─ index.html                 登录
├─ forgot-password.html       找回密码
├─ register.html              开通账号
├─ dashboard.html             工作台
└─ assets/
   ├─ app.css                 全部样式（含响应式，980px 以下隐藏左栏）
   └─ auth.js                 全部交互（数据层 + 各页面初始化）
```

## 四、接后端要改哪里

`assets/auth.js` 顶部 `DB` 对象就是数据层，把下面 5 个函数换成 `fetch` 即可，其余交互不用动：

| 函数 | 对应接口 |
|---|---|
| `DB.login(account, pwd)` | `POST /api/auth/login` |
| `DB.byPhone(phone)` | `GET /api/auth/phone-check` |
| `DB.setSession(user)` | 登录成功后写 token（建议 httpOnly Cookie，不要存 localStorage） |
| `DB.clearSession()` | `POST /api/auth/logout` |
| `DB.users() / save()` | `POST /api/auth/register`、`POST /api/auth/reset-password` |

配套还需要四个接口：发送短信验证码、校验验证码、提交开通申请、提交重置密码。验证码一律服务端生成并校验，前端那两个常量只是演示占位。

## 五、实现时容易踩的坑

1. **不要照搬「邮箱发重置链接」**：内网 OA 员工多半没有可用企业邮箱，实际落地是「短信验证码自助重置 + 管理员后台强制重置」两条路，页面上必须给出「联系管理员」的兜底说明，否则一线用不了。
2. **账号是否存在要不要提示**：内部系统可以明确提示「该手机号未开通账号」，方便用户自查；一旦对外网开放，应改成「若账号存在将发送验证码」，避免被用来枚举工号。
3. **验证码倒计时放前端只是体验**：真正的频率限制、错误次数锁定必须在服务端做，否则改个 JS 就能绕过。
4. **重置成功后要让旧会话失效**：本演示未做，真实系统里重置密码后应吊销该账号所有 refresh token，并给用户发一条安全提醒。
5. **密码强度只是提示**：前端强度条不能替代服务端校验，服务端仍要独立校验长度与字符类型。

## 六、参考来源

结构与交互参考了以下开源项目（GitHub 路径已核对存在）：

- `vbenjs/vue-vben-admin` → `apps/web-antd/src/views/_core/authentication/`（login、forget-password、register、code-login、qrcode-login 五个页面齐全）
- `soybeanjs/soybean-admin` → `src/views/_builtin/login/modules/`（pwd-login、reset-pwd、code-login、register、bind-wechat）
- `tabler/tabler` → `preview/pages/sign-in*.astro`、`forgot-password.astro`、`auth-lock.astro`（纯 HTML 版式参考）
- `ant-design/ant-design-pro` → `src/pages/user/login/index.tsx`（账户/手机号双 Tab + 忘记密码入口的布局范式）
