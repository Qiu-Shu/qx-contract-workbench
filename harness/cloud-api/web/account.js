import { createAuthClient } from 'better-auth/client';
import { electronProxyClient } from '@better-auth/electron/proxy';

const client = createAuthClient({
  baseURL: location.origin,
  plugins: [electronProxyClient({protocol: 'cn.tingxu.lawyer'})]
});
const params = new URLSearchParams(location.search);
const query = {};
for (const key of ['client_id', 'state', 'code_challenge']) {
  if (params.has(key)) query[key] = params.get(key);
}
const isDesktop = query.client_id === 'electron' && !!query.state && !!query.code_challenge;
const resetToken = params.get('token');
if (location.pathname === '/reset') history.replaceState({}, '', '/reset');
const byId = id => document.getElementById(id);
const form = byId('account');
const email = form.elements.email;
const password = form.elements.password;
const message = byId('message');
const labels = {
  login: ['个人账号登录', '登录'], register: ['注册个人账号', '发送验证邮件'],
  forgot: ['找回密码', '发送重置链接'], reset: ['设置新密码', '保存新密码']
};
let mode;
function switchMode(next) {
  mode = next;
  const loggedIn = next === 'session';
  byId('heading').textContent = loggedIn ? '当前账号' : labels[next][0];
  byId('session').hidden = !loggedIn;
  form.hidden = loggedIn;
  byId('register').hidden = next !== 'login';
  byId('forgot').hidden = next !== 'login';
  byId('back').hidden = loggedIn || next === 'login';
  byId('continue').hidden = !isDesktop;
  password.value = '';
  message.textContent = '';
  if (loggedIn) return;
  byId('email-label').hidden = email.disabled = next === 'reset';
  byId('password-label').hidden = password.disabled = next === 'forgot';
  password.minLength = next === 'login' ? 1 : 8;
  password.autocomplete = next === 'login' ? 'current-password' : 'new-password';
  byId('password-title').textContent = next === 'reset' ? '新密码（至少 8 个字符）' : '密码';
  byId('submit').textContent = labels[next][1];
  byId('submit').disabled = false;
}
async function showAccount() {
  const response = await fetch('/api/me');
  if (!response.ok) return false;
  const {user} = await response.json();
  switchMode('session');
  byId('identity').textContent = user.displayName;
  return true;
}
function report(error) {
  const localized = {
    EMAIL_NOT_VERIFIED:'请先打开验证邮件，再登录。',
    INVALID_EMAIL_OR_PASSWORD:'邮箱或密码有误，请重新输入。',
    INVALID_TOKEN:'链接已失效，请重新申请。',
    TOO_MANY_REQUESTS:'操作过于频繁，请稍后重试。'
  };
  message.textContent = localized[error?.code] || (error?.status === 429 ? '操作过于频繁，请稍后重试。' :
    error?.status === 403 ? '请核对邀请邮箱和账号状态。' : '操作未完成，请检查网络或重新尝试。');
}
for (const [id, next] of [['register','register'],['forgot','forgot'],['back','login']]) {
  byId(id).onclick = () => { switchMode(next); email.focus(); };
}
form.onsubmit = async event => {
  event.preventDefault();
  byId('submit').disabled = true;
  try {
    const addr = email.value.trim();
    let result;
    if (mode === 'login') {
      result = await client.signIn.email({email:addr, password:password.value, fetchOptions:{query}});
    } else if (mode === 'register') {
      result = await client.signUp.email({email:addr, password:password.value, name:addr.split('@')[0]});
    } else if (mode === 'forgot') {
      result = await client.requestPasswordReset({email:addr, redirectTo:location.origin+'/reset'});
    } else {
      result = await client.resetPassword({token:resetToken, newPassword:password.value});
    }
    if (result.error) return report(result.error);
    if (mode === 'login') {
      await showAccount();
      if (isDesktop) client.ensureElectronRedirect();
    } else {
      const done = mode;
      switchMode('login');
      message.textContent = done === 'register' ? '请打开验证邮件，再用此邮箱登录。' :
        done === 'forgot' ? '如果邮箱已注册，重置链接将发送到该邮箱。' : '密码已更新，请重新登录。';
    }
  } catch (error) { report(error); }
  finally { byId('submit').disabled = false; }
};
byId('continue').onclick = async () => {
  try {
    const {error} = await client.electron.transferUser({fetchOptions:{query}});
    if (error) return report(error);
    client.ensureElectronRedirect();
  } catch (error) { report(error); }
};
byId('sign-out').onclick = async () => {
  try {
    const {error} = await client.signOut();
    if (error) return report(error);
    switchMode('login');
  } catch (error) { report(error); }
};
byId('request-deletion').onclick = async () => {
  try {
    const res = await fetch('/api/account/deletion-request', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({confirm:true})});
    if (!res.ok) { message.textContent = '请退出后重新登录，再确认注销。'; return; }
    switchMode('login');
    message.textContent = '已登记注销申请，全部云会话已关闭。';
  } catch (error) { report(error); }
};
if (location.pathname === '/reset') {
  switchMode(resetToken ? 'reset' : 'forgot');
  if (!resetToken) message.textContent = '链接已失效，请重新申请。';
} else {
  switchMode('login');
  showAccount().catch(report);
}
