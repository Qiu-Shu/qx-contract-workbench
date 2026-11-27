import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { testDatabase } from './database.mjs';
import pg from 'pg';
import { buildApp } from '../src/app.ts';
import { migrate } from '../src/db.ts';
import { closeAccount } from '../src/account.ts';

const origin = 'http://localhost:4100';
const email = 'synthetic-lawyer@example.test';
const password = 'synthetic-password-143109';
const cookieHeader = response => response.cookies.map(c => c.name + '=' + c.value).join('; ');

test('个人身份、会话和注销使用一次性 PostgreSQL', async t => {
  const cluster = await testDatabase();
  const {owner, config} = cluster;
  const dbPassword = config.password;
  let db, app;
  t.after(async () => { await app?.close(); await db?.end(); await cluster.close(); });
  await migrate(owner);
  await migrate(owner);
  await owner.query("CREATE ROLE api_test LOGIN PASSWORD '" + dbPassword + "'");
  await owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON "user", "session", account, verification, "rateLimit" TO api_test');
  db = new pg.Pool({ ...config, user: 'api_test' });

  const mail = [];
  const logs = [];
  app = buildApp({ db, origin, secret: randomBytes(32).toString('hex'), invited: new Set([email]),
    sendMail: async message => { mail.push(message); }, diagnostic: entry => logs.push(entry) });

  const post = (path, payload, cookie = '', remoteAddress = '127.0.0.1') => app.inject({ method: 'POST', url: path,
    headers: { origin, cookie }, remoteAddress, payload });
  const me = cookie => app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
  const signUp = addr => post('/api/auth/sign-up/email', { email: addr, name: '合成律师', password });
  const signIn = pass => post('/api/auth/sign-in/email', { email, password: pass });
  let id, cookie, resetToken;
  await t.test('服务端邀请，验证邮箱，平台入口关闭', async () => {
    assert.equal((await signUp('uninvited@example.test')).statusCode, 200);
    assert.equal((await owner.query('SELECT id FROM "user"')).rowCount, 0);
    assert.equal(mail.length, 0);
    assert.equal((await signUp(email)).statusCode, 200);
    assert.equal((await signIn(password)).statusCode, 403);
    const link = new URL(mail.find(m => m.kind === 'verify').url);
    assert.equal((await app.inject({ url: link.pathname + link.search })).statusCode, 302);
    const login = await signIn(password);
    assert.equal(login.statusCode, 200);
    cookie = cookieHeader(login);
    const response = await me(cookie);
    id = response.json().user.id;
    assert.deepEqual(response.json(), { status: 'authenticated', user: { id, displayName: '合成律师' }, platformModelEnabled: false });
    assert.equal((await post('/v1/chat/completions', {model:'unused'}, cookie)).statusCode, 503);
    assert.equal((await me('')).statusCode, 401);
  });
  await t.test('Electron 官方交换按客户端来源接收一次性登录结果', async () => {
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(16).toString('hex');
    const query = new URLSearchParams({ client_id: 'electron', state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url') });
    const transfer = await post('/api/auth/electron/transfer-user?' + query, {}, cookie);
    assert.equal(transfer.statusCode, 200);
    const authorization = transfer.json().electron_authorization_code;
    const exchange = () => app.inject({ url:'/api/auth/electron/token', method:'POST',
      headers:{ origin:'cn.tingxu.lawyer:/' }, payload:{ token:authorization, code_verifier:verifier, state } });
    const result = await exchange();
    assert.equal(result.statusCode, 200);
    assert.equal((await me(cookieHeader(result))).json().user.id, id);
    assert.equal((await exchange()).statusCode, 404);
  });
  await t.test('注销会话、过期会话及找回密码', async () => {
    assert.equal((await post('/api/auth/sign-out', {}, cookie)).statusCode, 200);
    assert.equal((await me(cookie)).statusCode, 401);
    cookie = cookieHeader(await signIn(password));
    await db.query('UPDATE "session" SET "expiresAt" = now() - interval \'1 day\' WHERE "userId"=$1', [id]);
    assert.equal((await me(cookie)).statusCode, 401);
    assert.equal((await post('/api/auth/request-password-reset', { email, redirectTo: origin + '/reset' })).statusCode, 200);
    const link = new URL(mail.find(m => m.kind === 'reset').url);
    const callback = await app.inject({ url: link.pathname + link.search });
    resetToken = new URL(callback.headers.location).searchParams.get('token');
    assert.ok(resetToken);
    assert.equal((await post('/api/auth/reset-password', { token: resetToken, newPassword: password + '2' })).statusCode, 200);
    assert.equal((await post('/api/auth/reset-password', { token: resetToken, newPassword: password })).statusCode, 400);
    const login = await post('/api/auth/sign-in/email', { email, password: password+'2' }, '', '127.0.0.2');
    assert.equal(login.statusCode, 200);
    cookie = cookieHeader(login);
  });
  await t.test('只有当前本人能请求注销，停用后全部会话失效', async () => {
    assert.equal((await post('/api/account/deletion-request', {confirm: true})).statusCode, 401);
    assert.equal((await post('/api/account/deletion-request', {confirm: true}, cookie)).statusCode, 202);
    assert.equal((await me(cookie)).statusCode, 401);
    assert.equal((await post('/api/auth/sign-in/email', {email,password:password+'2'}, '', '127.0.0.3')).statusCode, 403);
    const state = await db.query('SELECT "accountStatus" FROM "user" WHERE id=$1',[id]);
    assert.equal(state.rows[0].accountStatus, 'deletion_requested');
    await closeAccount(owner, id, 'purge-request');
    assert.equal((await db.query('SELECT id FROM account WHERE "userId"=$1',[id])).rowCount, 0);
  });
  await t.test('认证库限制过量尝试，诊断无密码或邮件链接', async () => {
    let status;
    for (let i=0; i<7; i++) status = (await post('/api/auth/sign-in/email', {email,password}, '', '127.0.0.4')).statusCode;
    assert.equal(status, 429);
    const text = JSON.stringify(logs);
    for (const value of [password, email, cookie, resetToken]) assert.ok(value && !text.includes(value));
    assert.ok(logs.some(x => x.status === 429));
  });
});
