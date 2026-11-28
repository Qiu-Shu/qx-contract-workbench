import nodemailer from 'nodemailer';
import { buildApp } from './app.ts';
import { openPool } from './db.ts';
import { settings } from './platform-policy.ts';

const env = process.env;
function required(key: string) {
  if (!env[key]) throw new Error('缺少 ' + key);
  return env[key];
}
const base = new URL(required('AUTH_ORIGIN'));
if (base.origin !== env.AUTH_ORIGIN || !(base.protocol === 'https:' ||
    (['localhost', '127.0.0.1'].includes(base.hostname) && base.protocol === 'http:' && env.NODE_ENV !== 'production'))) {
  throw new Error('AUTH_ORIGIN 必须是固定 HTTPS 来源，本机开发可使用回环 HTTP');
}
const secret = required('BETTER_AUTH_SECRET');
if (Buffer.byteLength(secret) < 32) throw new Error('BETTER_AUTH_SECRET 至少 32 字节');
const smtpHost = required('SMTP_HOST');
const sender = required('MAIL_FROM');
const localMail = env.NODE_ENV !== 'production' && ['localhost','127.0.0.1'].includes(smtpHost);
const smtp = nodemailer.createTransport({
  host: smtpHost, port: Number(env.SMTP_PORT || 465), secure: env.SMTP_TLS === 'implicit' || !env.SMTP_PORT,
  requireTLS: !localMail, auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: required('SMTP_PASSWORD') } : undefined
});
const db = openPool('DATABASE_URL');
const app = buildApp({ db, origin: base.origin, secret, platform:settings(env),
  invited: new Set((env.INVITED_EMAILS || '').split(',').map(e => e.trim().toLowerCase()).filter(Boolean)),
  trustedProxy: env.TRUSTED_PROXY_IP,
  sendMail: async ({ kind, to, url }) => {
    const title = kind === 'verify' ? '验证邮箱' : '重置密码';
    await smtp.sendMail({ from: sender, to, subject: '庭序 律师 AI · ' + title,
      text: title + '请打开以下链接。\n\n' + url });
  },
  diagnostic: entry => process.stdout.write(JSON.stringify(entry) + '\n')
});
app.addHook('onClose', async () => { smtp.close(); await db.end(); });
for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => { void app.close(); });
try {
  await db.query('SELECT id FROM "user" LIMIT 0');
  await app.listen({port: Number(env.PORT || 4100), host: env.BIND_HOST || '127.0.0.1'});
} catch {
  process.stderr.write('个人身份服务启动失败，请检查数据库迁移、地址和监听端口。\n');
  await app.close();
  process.exitCode = 1;
}
