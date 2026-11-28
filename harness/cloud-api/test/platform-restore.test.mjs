import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {Pool} from 'pg';
import {migrate} from '../src/db.ts';
import {buildApp} from '../src/app.ts';
import {closeAccount} from '../src/account.ts';
import {administer,verifyLedger} from '../src/platform-admin.ts';
import {admit,status} from '../src/usage-ledger.ts';
import {prepare,settings} from '../src/platform-policy.ts';
import {testDatabase} from './database.mjs';
import {session,request,tariff,upstream} from './platform-fixtures.mjs';

function archive(tool,pg,args){
  const executable=process.env.PG_BIN?join(process.env.PG_BIN,tool):tool;
  execFileSync(executable,args,{stdio:'pipe',windowsHide:true,env:{...process.env,PGHOST:pg.host,PGUSER:pg.user,
    PGDATABASE:pg.database,PGPORT:String(pg.port),PGPASSWORD:pg.password}});
}
test('两个独立 PostgreSQL 恢复余额和结算，未决请求跨进程先核对',async t=>{
  const original=await testDatabase(),fresh=await testDatabase(),provider=upstream();
  provider.server.listen(0,'127.0.0.1');await once(provider.server,'listening');
  const dir=await mkdtemp(join(tmpdir(),'tingxu-ledger-restore-')),dump=join(dir,'trial.dump');
  const platform={...tariff,endpoint:'http://127.0.0.1:'+provider.server.address().port+'/v1/messages'};
  const secret=randomBytes(32).toString('hex'),origin='http://localhost:4100',mail=[];
  const options={platform,origin,secret,invited:new Set(['restore@example.test']),sendMail:async m=>mail.push(m)};
  const first=buildApp({...options,db:original.owner}),second=buildApp({...options,db:fresh.owner});
  t.after(async()=>{await first.close();await second.close();provider.server.closeAllConnections();
    await new Promise(r=>provider.server.close(r));await original.close();await fresh.close();await rm(dump,{force:true});await rm(dir,{recursive:true});});
  await migrate(original.owner);
  const a=await session(first,origin,'restore@example.test',mail),grantId=randomUUID();
  await administer(original.owner,['grant',a.user,grantId,'operator','trial','2000']);
  const post=(app,id,payload=request())=>app.inject({method:'POST',url:'/v1/messages',headers:{cookie:a.cookie,'idempotency-key':id},payload});
  const settled=randomUUID(),pending=randomUUID(),body=request('pending');
  const result=await post(first,settled);assert.equal(result.statusCode,200);assert.match(result.body,/event: message_stop/);
  const prepared=prepare(body,platform);
  await admit(original.owner,a.user,pending,prepared.digest,platform.model,platform.rateVersion,prepared.tariff,prepared.reserve,platform.timeoutMs);
  await original.owner.query("UPDATE platform_request SET deadline=now()-interval '1 minute' WHERE request_id=$1",[pending]);
  assert.deepEqual(await verifyLedger(original.owner),{verified:true,wallets:1,requests:2});
  archive('pg_dump',original.config,['--format=custom','--file',dump,'--no-owner','--no-acl']);
  archive('pg_restore',fresh.config,['--exit-on-error','--single-transaction','--no-owner','--no-acl','--dbname',fresh.config.database,dump]);
  await migrate(fresh.owner);await second.ready();
  assert.deepEqual(await verifyLedger(fresh.owner),{verified:true,wallets:1,requests:2});
  assert.equal((await post(second,settled)).json().status,'settled');
  assert.equal((await post(second,pending,body)).json().status,'reconciliation_required');
  assert.equal(provider.count,1);
  const inbox=await administer(fresh.owner,['pending']);assert.equal(inbox.items.length,1);
  assert.equal(inbox.items[0].request_id,pending);assert.equal(inbox.nextCursor,null);
  await closeAccount(fresh.owner,a.user,'request');
  const purge=['purge-request',a.user,randomUUID(),'operator','confirmed_deletion'];
  await assert.rejects(administer(fresh.owner,purge)); // Would strand the provider's unresolved hold.
  const adjust=['settle',a.user,randomUUID(),'auditor','confirmed_provider_invoice',pending,'2','4','1','0'];
  const final=await administer(fresh.owner,adjust);assert.equal(final.charged,'21');
  assert.deepEqual(await administer(fresh.owner,adjust),final);
  await assert.rejects(administer(fresh.owner,[...adjust.slice(0,-1),'1']));
  const wallet=(await fresh.owner.query('SELECT balance,held FROM platform_wallet')).rows[0];
  assert.deepEqual(wallet,{balance:'1960',held:'0'});
  await administer(fresh.owner,purge);await administer(fresh.owner,purge);
  assert.equal((await fresh.owner.query('SELECT user_id FROM platform_wallet')).rows[0].user_id,null);
  assert.deepEqual(await verifyLedger(fresh.owner),{verified:true,wallets:1,requests:2});
  await fresh.owner.query('UPDATE platform_wallet SET balance=balance+1');
  await assert.rejects(verifyLedger(fresh.owner),/LEDGER_MISMATCH/);

  // This request was accepted in the live database strictly AFTER the saved dump.
  const later=randomUUID(),lost=request('accepted-no-response');
  const lostReply=await post(first,later,lost);
  assert.equal(lostReply.statusCode,502);assert.equal(lostReply.json().code,'UPSTREAM_OUTCOME_UNKNOWN');
  assert.equal((await status(original.owner,a.user,later)).status,'reconciliation_required');
  const accepted=()=>provider.incoming.filter(r=>r.acceptedBeforeHeaders).length;
  assert.equal(accepted(),1);

  // Restore that earlier dump into a separate, never-enabled database. A consistent dump can still lack newer charges.
  const recoveryDb='older_snapshot';
  await fresh.owner.query('CREATE DATABASE '+recoveryDb);
  const config={...fresh.config,database:recoveryDb};
  archive('pg_restore',config,['--exit-on-error','--single-transaction','--no-owner','--no-acl','--dbname',recoveryDb,dump]);
  const older=new Pool(config);
  const gated=buildApp({...options,platform:settings({}),db:older});
  try{
    assert.deepEqual(await verifyLedger(older),{verified:true,wallets:1,requests:2});
    assert.equal(await status(older,a.user,later),null);
    assert.equal((await gated.inject({url:'/api/me',headers:{cookie:a.cookie}})).json().platformModelEnabled,false);
    const lookup=await gated.inject({url:'/api/model-requests/'+later,headers:{cookie:a.cookie}});
    assert.equal(lookup.statusCode,503);assert.equal(lookup.json().code,'PLATFORM_MODEL_DISABLED');
    const replay=await post(gated,later,lost);
    assert.equal(replay.statusCode,503);assert.equal(replay.json().code,'PLATFORM_MODEL_DISABLED');
    assert.equal(await status(older,a.user,later),null);
    assert.equal(accepted(),1);assert.equal(provider.count,2);
  }finally{await gated.close();await older.end();}
});

