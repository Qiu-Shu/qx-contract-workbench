import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../src/app.ts';
import { migrate } from '../src/db.ts';
import { closeAccount } from '../src/account.ts';
import { testDatabase } from './database.mjs';

function postgresTool(name, db, archiveArgs) {
  const binary = process.env.PG_BIN ? join(process.env.PG_BIN, name) : name;
  const env = { ...process.env, PGHOST:db.host, PGPORT:String(db.port), PGDATABASE:db.database,
    PGUSER:db.user, PGPASSWORD:db.password };
  execFileSync(binary, archiveArgs, {env, windowsHide: true, stdio:'pipe'});
}

test('从 pg_dump 恢复到独立 PostgreSQL，核验账号、登录和停用状态', async t => {
  const original = await testDatabase();
  const fresh = await testDatabase();
  const scratch = await mkdtemp(join(tmpdir(), 'tingxu-restore-'));
  const archive = join(scratch, 'synthetic.pgdump');
  const mail = [];
  const origin = 'http://localhost:4100';
  const accounts = ['active@example.test', 'disabled@example.test'];
  const pass = 'synthetic-pg-restore';
  const opts = {origin, secret:randomBytes(32).toString('hex'), invited: new Set(accounts),
    sendMail: async m => { mail.push(m); }};
  const app = buildApp({...opts,db:original.owner});
  const restored = buildApp({...opts,db:fresh.owner});
  t.after(async () => {
    await app.close(); await restored.close(); await original.close(); await fresh.close();
    await rm(archive, {force:true}); await rm(scratch, {recursive:true});
  });
  await migrate(original.owner);
  const identities = [];
  for (const email of accounts) {
    const reg = await app.inject({method:'POST', url:'/api/auth/sign-up/email', headers:{origin},
      payload:{email,password:pass,name:'律师'}});
    identities.push(reg.json().user.id);
    const link = new URL(mail.at(-1).url);
    assert.equal((await app.inject({url:link.pathname+link.search})).statusCode, 302);
  }
  await closeAccount(original.owner, identities[1], 'disable');
  postgresTool('pg_dump', original.config, ['--format=custom','--file',archive,'--no-owner','--no-acl']);
  postgresTool('pg_restore', fresh.config, ['--exit-on-error','--single-transaction','--no-owner','--no-acl','--dbname',fresh.config.database,archive]);
  assert.deepEqual((await original.owner.query('SELECT id, "accountStatus" FROM "user" ORDER BY id')).rows,
    (await fresh.owner.query('SELECT id, "accountStatus" FROM "user" ORDER BY id')).rows);
  assert.equal((await fresh.owner.query('SELECT count(*)::int AS n FROM account a JOIN "user" u ON u.id=a."userId"')).rows[0].n, 2);
  for (const [i,email] of accounts.entries()) {
    const login = await restored.inject({ method:'POST', url:'/api/auth/sign-in/email', headers:{origin}, payload:{email,password:pass} });
    assert.equal(login.statusCode, i === 0 ? 200 : 403);
    if (i === 0) assert.equal(login.json().user.id, identities[0]);
  }
});
