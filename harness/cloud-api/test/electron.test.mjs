import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdtemp, realpath, mkdir, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { testDatabase } from './database.mjs';
import { migrate } from '../src/db.ts';
import { buildApp } from '../src/app.ts';

const cloud = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const requireCloud = createRequire(join(cloud, 'package.json'));
const {stagePersonalAuth} = requireCloud('../desktop/stage-personal-auth.cjs');

async function desktop(scratch, origin) {
  const env = {...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(process.env.TEST_ELECTRON, [join(cloud,'test','electron-main.cjs'),scratch,origin],
    {windowsHide:true, stdio:['ignore','ignore','ignore','ipc'], env});
  const exited = once(child,'exit');
  async function receive() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const next = once(child,'message',{signal:controller.signal});
      const [result] = await Promise.race([next, exited.then(() => { throw new Error('Electron 已退出'); })]);
      if (result.error) throw new Error(result.error);
      return result;
    } finally { clearTimeout(timer); controller.abort(); }
  }
  try {
    assert.ok((await receive()).ready);
    return {
      async call(operation, input) { const answer=receive(); child.send({operation,input}); return (await answer).value; },
      async close() {
        if (child.exitCode === null && child.connected) child.send({operation:'quit'});
        await exited;
      }
    };
  } catch (err) { child.kill(); throw err; }
}

test('真实 Electron 匹配系统浏览器事务，退出和冷启动遵守本机空间归属', {timeout:100_000}, async t => {
  assert.ok(process.env.TEST_ELECTRON, '设置隔离通用 Electron 可执行文件 TEST_ELECTRON');
  const pg = await testDatabase();
  const scratch = await mkdtemp(join(tmpdir(),'tingxu-electron-pg-'));
  const listener = createServer().listen(0,'127.0.0.1');
  await once(listener,'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const origin = 'http://127.0.0.1:'+port;
  const email='native@example.test', password='synthetic-desktop-password';
  let mail, app, browser, instance;
  const configuration = {db:pg.owner,origin,secret:randomBytes(32).toString('hex'),invited:new Set([email]),
    sendMail: async m => { mail=m; }};
  t.after(async () => {
    await instance?.close(); await browser?.close(); await app?.close(); await pg.close();
    await rm(scratch,{recursive:true,force:true});
  });
  await migrate(pg.owner);
  app = buildApp(configuration);
  await app.listen({host:'127.0.0.1',port});
  const signup=await app.inject({method:'POST',url:'/api/auth/sign-up/email',headers:{origin},
    payload:{email,password,name:'端到端律师'}});
  const expected=signup.json().user.id;
  const link=new URL(mail.url);
  assert.equal((await app.inject({url:link.pathname+link.search})).statusCode,302);
  await stagePersonalAuth(scratch,[],{origin});
  await mkdir(join(scratch,'local-case'));
  await writeFile(join(scratch,'local-case','synthetic-opinion.txt'),'合成已存意见');
  instance = await desktop(scratch,origin);
  const url=await instance.call('begin');
  assert.equal(new URL(url).origin,origin);
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
  const page=await browser.newPage();
  await page.goto(url);
  // Relay just the browser cookie that the official proxy would open as a system URL.
  // The click-to-OS boundary is replaced here so the test never invokes a registered app.
  const token=await page.evaluate(async ({email,password})=>{
    const response=await fetch('/api/auth/sign-in/email'+location.search,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({email,password})});
    if (!response.ok) throw new Error('合成账号未能登录');
    const redirectCookie=document.cookie.split('; ').find(c=>c.startsWith('better-auth.electron='));
    if (!redirectCookie) throw new Error('缺少官方回调 cookie');
    return redirectCookie.slice('better-auth.electron='.length);
  },{email,password});
  const callback='cn.tingxu.lawyer://auth/callback#token='+token;
  assert.equal(await instance.call('finish',callback),true);
  assert.equal(await instance.call('finish',callback),false);
  await instance.close(); instance=undefined;
  instance=await desktop(scratch,origin);
  assert.deepEqual(await instance.call('view'),{status:'authenticated',user:{id:expected,displayName:'端到端律师'},platformModelEnabled:false});
  await instance.close(); instance=undefined;
  await app.close(); app=undefined;
  instance=await desktop(scratch,origin);
  assert.equal((await instance.call('view')).status,'expired');
  assert.equal(await instance.call('saved'),'合成已存意见');
  app=buildApp(configuration); await app.listen({host:'127.0.0.1',port});
  assert.equal((await instance.call('exitAccount')).revoked,true);
  await instance.close(); instance=undefined;
  instance=await desktop(scratch,origin);
  assert.equal((await instance.call('view')).status,'local');
  assert.equal(await instance.call('saved'),null);
  assert.equal((await pg.owner.query('SELECT count(*)::int AS n FROM "session" WHERE "userId"=$1',[expected])).rows[0].n,1);
});
