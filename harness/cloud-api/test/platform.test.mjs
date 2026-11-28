import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { Pool } from 'pg';
import { tariff, request, session, upstream } from './platform-fixtures.mjs';
import { buildApp } from '../src/app.ts';
import { migrate } from '../src/db.ts';
import { administer } from '../src/platform-admin.ts';
import { admit, finish } from '../src/usage-ledger.ts';
import { prepare } from '../src/platform-policy.ts';
import { testDatabase } from './database.mjs';

test('真实 HTTP/SSE、鉴权、并发额度、故障和人工核对',async t=>{
  const pg=await testDatabase(),provider=upstream(),log=[],mail=[];
  provider.server.listen(0,'127.0.0.1');await once(provider.server,'listening');
  const platform={...tariff,endpoint:'http://127.0.0.1:'+provider.server.address().port+'/v1/messages'};
  await migrate(pg.owner);
  await pg.owner.query("CREATE ROLE platform_api_test LOGIN PASSWORD '"+pg.config.password+"'");
  await pg.owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON "user","session",account,verification,"rateLimit" TO platform_api_test');
  await pg.owner.query('GRANT SELECT,UPDATE(balance,held) ON platform_wallet TO platform_api_test');
  await pg.owner.query('GRANT SELECT,INSERT,UPDATE ON platform_request TO platform_api_test');
  await pg.owner.query('GRANT INSERT ON platform_ledger TO platform_api_test');
  const apiDb=new Pool({...pg.config,user:'platform_api_test'});
  const origin='http://localhost:4100',options={db:apiDb,origin,secret:randomBytes(32).toString('hex'),
    invited:new Set(['a@example.test','b@example.test']),sendMail:async m=>mail.push(m),diagnostic:e=>log.push(e)};
  const app=buildApp({...options,platform});
  const base=await app.listen({host:'127.0.0.1',port:0});
  t.after(async()=>{await app.close();provider.server.closeAllConnections();await new Promise(r=>provider.server.close(r));await apiDb.end();await pg.close();});
  const a=await session(app,origin,'a@example.test',mail),b=await session(app,origin,'b@example.test',mail);
  const read=(cookie,path)=>app.inject({url:path,headers:{cookie}});
  const send=(cookie,op,body=request())=>fetch(base+'/v1/messages',{method:'POST',headers:{cookie,
    'content-type':'application/json','idempotency-key':op,'authorization':'Bearer client-side-marker'},body:JSON.stringify(body)});
  const grant=(u,n,op=randomUUID())=>administer(pg.owner,['grant',u,op,'operator-1','trial_grant',String(n)]);
  const state=(op,cookie=a.cookie)=>read(cookie,'/api/model-requests/'+op);
  const off=buildApp(options);
  try{
    assert.equal((await off.inject({method:'POST',url:'/v1/messages',payload:request()})).statusCode,503);
    assert.equal((await off.inject('/api/usage')).statusCode,503);
  }finally{await off.close();}
  assert.equal((await send('',randomUUID())).status,401);
  assert.equal((await send(b.cookie,randomUUID())).status,403);
  assert.equal((await read(b.cookie,'/api/me')).json().platformModelEnabled,false);
  const funding=randomUUID();await grant(a.user,340,funding);await grant(a.user,340,funding);
  await assert.rejects(grant(a.user,341,funding));
  const me=(await read(a.cookie,'/api/me')).json();assert.equal(me.platformModelEnabled,true);assert.equal(me.platformModel,tariff.model);
  assert.equal((await read(a.cookie,'/api/usage')).json().balance,'340');
  assert.equal((await send(a.cookie,'wrong-key')).status,400);
  assert.equal((await send(a.cookie,randomUUID(),{...request(),max_tokens:9999999})).status,400);
  assert.equal((await send(a.cookie,randomUUID(),{...request(),upstream:'http://client-supplied.invalid'})).status,400);
  assert.equal(provider.count,0);
  const op=randomUUID(),gate=provider.block('hold'),answer=send(a.cookie,op,request('hold'));
  await gate.arrived.promise;
  assert.equal((await send(a.cookie,randomUUID())).status,402);
  const duplicate=await send(a.cookie,op,request('hold'));assert.equal(duplicate.status,409);assert.equal((await duplicate.json()).status,'dispatching');
  assert.equal((await send(a.cookie,op,request('different'))).status,409);
  assert.equal((await state(op,b.cookie)).statusCode,404);
  assert.equal((await state(randomUUID())).statusCode,404);
  assert.equal((await read(a.cookie,'/api/usage')).json().available,'0');
  await assert.rejects(administer(pg.owner,['adjust',a.user,randomUUID(),'auditor','trial_correction','-1']),/ADJUSTMENT_EXCEEDS_AVAILABLE/);
  gate.allow.resolve();const reply=await answer;assert.equal(reply.status,200);const data=await reply.text();
  assert.match(data,/input_json_delta/);assert.match(data,/message_stop/);assert.ok(!data.includes(platform.apiKey));
  assert.equal(provider.count,1);assert.equal(provider.incoming[0].headers['x-api-key'],platform.apiKey);
  for(const v of ['authorization','cookie','idempotency-key'])assert.equal(provider.incoming[0].headers[v],undefined);
  const completed=(await state(op)).json();assert.deepEqual(completed,{requestId:op,status:'settled',reserved:'340',charged:'19'});
  assert.equal((await send(a.cookie,op,request('hold'))).status,409);assert.equal(provider.count,1);
  const correction=['adjust',a.user,randomUUID(),'auditor','trial_correction','-1'];
  await administer(pg.owner,correction);await administer(pg.owner,correction);
  assert.equal((await read(a.cookie,'/api/usage')).json().available,'320');
  await grant(a.user,3000);
  for(const [mode,outcome,code] of [['maximum','settled',200],['cr-stream','settled',200],['reject','released',422],
    ['500','reconciliation_required',502],['timeout','reconciliation_required',200],['over-cap','reconciliation_required',200],
    ['truncated','reconciliation_required',200],['no-usage','reconciliation_required',200]]){
    const id=randomUUID(),res=await send(a.cookie,id,request(mode));assert.equal(res.status,code);const text=await res.text();
    const receipt=(await state(id)).json();assert.equal(receipt.status,outcome);
    if(mode==='maximum')assert.equal(receipt.charged,'340');
    if(outcome==='released')assert.equal(receipt.charged,'0');
    if(outcome==='reconciliation_required'){
      assert.equal(receipt.charged,null);assert.ok(!text.includes('event: message_stop'));
      const command=['release',a.user,randomUUID(),'auditor','verified_no_charge',id];
      await administer(pg.owner,command);await administer(pg.owner,command);
      assert.equal((await state(id)).json().status,'released');
    }
  }
  const abandonId=randomUUID(),disconnect=provider.block('disconnect'),response=await send(a.cookie,abandonId,request('disconnect'));
  await disconnect.arrived.promise;await response.body.cancel();disconnect.allow.resolve();
  for(let i=0;i<100&&(await state(abandonId)).json().status==='dispatching';i++)await new Promise(r=>setTimeout(r,20));
  assert.equal((await state(abandonId)).json().charged,'19');
  await administer(pg.owner,['disable',a.user,randomUUID(),'operator-1','account_disabled']);
  const calls=provider.count;assert.equal((await send(a.cookie,randomUUID())).status,401);assert.equal(provider.count,calls);
  const rows=(await pg.owner.query('SELECT * FROM platform_request')).rows;
  const durable=JSON.stringify([rows,log,(await pg.owner.query('SELECT * FROM platform_ledger')).rows]);
  for(const marker of ['synthetic-brief-marker',platform.apiKey,'client-side-marker','DOC-1',a.cookie])assert.ok(!durable.includes(marker));
});

test('人工待核对队列按微秒与联合主键翻页，跨越 100 行且可在页间处理',async t=>{
  const pg=await testDatabase();t.after(()=>pg.close());await migrate(pg.owner);
  const user=randomUUID();
  await pg.owner.query(`INSERT INTO "user"(id,name,email,"emailVerified","createdAt","updatedAt","accountStatus")
    VALUES($1,'合成分页账号','queue@example.test',true,now(),now(),'active')`,[user]);
  await administer(pg.owner,['grant',user,randomUUID(),'operator','trial','100000']);
  const expected=new Set(),input=prepare(request(),tariff);
  for(let i=0;i<105;i++){
    const key=randomUUID();expected.add(key);
    const {wallet}=await admit(pg.owner,user,key,input.digest,tariff.model,tariff.rateVersion,input.tariff,input.reserve,1000);
    await finish(pg.owner,wallet,key,'reconciliation_required','receipt_missing');
  }
  await pg.owner.query("UPDATE platform_request SET updated_at='2026-01-01 00:00:00.123456+00'");
  const first=await administer(pg.owner,['pending']);
  assert.equal(first.items.length,100);assert.ok(first.nextCursor);
  assert.ok(first.items.every(r=>r.updated_at==='2026-01-01T00:00:00.123456Z'));
  await administer(pg.owner,['release',user,randomUUID(),'auditor','verified_no_charge',first.items[99].request_id]);
  const second=await administer(pg.owner,['pending',first.nextCursor]);
  assert.equal(second.items.length,5);assert.equal(second.nextCursor,null);
  assert.deepEqual(new Set([...first.items,...second.items].map(r=>r.request_id)),expected);
  await assert.rejects(administer(pg.owner,['pending','not-a-cursor']),/INVALID_PENDING_CURSOR/);
  assert.equal((await administer(pg.owner,['verify'])).requests,105);
});

