import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {realpathSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {buildApp} from '../src/app.ts';
import {migrate} from '../src/db.ts';
import {administer} from '../src/platform-admin.ts';
import {testDatabase} from './database.mjs';
import {tariff,request,session,upstream} from './platform-fixtures.mjs';
// On Windows the database runner loads this file through an ASCII-only junction.
const source=pathToFileURL(realpathSync(fileURLToPath(import.meta.url)));
const {openProfiles}=await import(new URL('../../desktop/personal-profiles.cjs',source));
const {personalAuth}=await import(new URL('../../desktop/personal-auth.cjs',source));
const {listPlatformCalls}=await import(new URL('../../desktop/integration/personal-platform-calls.cjs',source));
const {withPlatformHarness}=await import(new URL('../../desktop/testing/personal-platform-harness.mjs',source));

test('desktop account and relay preserve the billing identity across a restart and account switch',async t=>{
  const pg=await testDatabase();
  const service=upstream();
  service.server.listen(0,'127.0.0.1');await once(service.server,'listening');
  const endpoint='http://127.0.0.1:'+service.server.address().port+'/v1/messages';
  const address=createServer().listen(0,'127.0.0.1');await once(address,'listening');
  const port=address.address().port;
  await new Promise(resolve=>address.close(resolve));
  const origin='http://127.0.0.1:'+port,mail=[],accounts=['desktop-a@example.test','desktop-b@example.test'];
  const app=buildApp({db:pg.owner,origin,secret:randomBytes(32).toString('hex'),invited:new Set(accounts),
    sendMail:async m=>mail.push(m),platform:{...tariff,endpoint,maxOutputTokens:4096,maxCharge:20000,maxRequestBytes:2000000}});
  const scratch=await mkdtemp(join(tmpdir(),'qx-desktop-ledger-')),root=join(scratch,'anchor');
  const handles=[];
  t.after(async()=>{
    for(const h of handles)await h.closeRelay();
    await app.close();service.server.closeAllConnections();await new Promise(r=>service.server.close(r));
    await pg.close();await rm(scratch,{recursive:true,force:true});
  });
  await migrate(pg.owner);
  const base=await app.listen({host:'127.0.0.1',port});
  const userA=await session(app,origin,accounts[0],mail);
  const userB=await session(app,origin,accounts[1],mail);
  await administer(pg.owner,['grant',userA.user,randomUUID(),'local_operator','synthetic_credit','20000']);
  const seals=new Map();
  const open=()=>{
    const profiles=openProfiles(root);
    const auth=personalAuth({origin:base,profiles,
      readCalls:()=>listPlatformCalls(join(profiles.active().root,'.local/dsh-home')),
      sessionCipher:{unseal:async cipher=>seals.get(cipher.toString('hex'))},stop:async()=>{},restart:async()=>{}});
    handles.push(auth);return {profiles,auth};
  };
  async function bind(profile,account){
    const cipher=randomBytes(32);seals.set(cipher.toString('hex'),account.cookie);
    await profile.signIn({id:account.user},cipher.toString('base64'),false,async()=>{},async()=>{});
  }
  await bind(open().profiles,userA);
  await open().auth.setModel(tariff.model);
  const id=randomUUID(),desktop=open(),env=await desktop.auth.modelEnvironment();
  assert.deepEqual(await desktop.auth.quota(),{available:'20000',reserved:'0'});
  const headers={authorization:'Bearer '+env.QX_PLATFORM_RELAY_TOKEN,'content-type':'application/json','idempotency-key':id};
  const send=()=>fetch(env.QX_PLATFORM_RELAY_URL+'/v1/messages',{method:'POST',headers,body:JSON.stringify(request())});
  const check=async env=>fetch(env.QX_PLATFORM_RELAY_URL+'/api/model-requests/'+id,
    {headers:{authorization:'Bearer '+env.QX_PLATFORM_RELAY_TOKEN}});
  const missing=await check(env);assert.equal(missing.status,404);assert.equal((await missing.json()).code,'UNKNOWN_REQUEST');
  const answer=await send();assert.equal(answer.status,200);assert.match(await answer.text(),/input_json_delta/);
  assert.equal((await send()).status,409);
  await desktop.auth.closeRelay();
  const reopened=open(),env2=await reopened.auth.modelEnvironment();
  assert.notEqual(env2.QX_PLATFORM_RELAY_TOKEN,env.QX_PLATFORM_RELAY_TOKEN);
  const receipt=await (await check(env2)).json();
  assert.deepEqual(receipt,{requestId:id,status:'settled',charged:'19',reserved:'340'});
  await withPlatformHarness({relayUrl:env2.QX_PLATFORM_RELAY_URL,relayToken:env2.QX_PLATFORM_RELAY_TOKEN,
    model:env2.QX_PLATFORM_MODEL,contractSkill:true,dshHome:join(reopened.profiles.active().root,'.local/dsh-home')},
    async({prompt,reopenAndReplay})=>{
    const text='qx-desktop-platform-skill 请使用合同审查技能核对合成合同。';
    const turn=await prompt(text);
    assert.equal(turn.text,'平台合同合成核对完成');
    const result=turn.events.find(e=>e.type==='tool/result' && e.data.message.toolCallId==='qx-stage-skill')?.data.message;
    assert.ok(result && !result.isError && JSON.stringify(result.content).includes('合同审查'));
    const replay=await reopenAndReplay(turn,text);
    assert.equal(replay.filter(event=>event.type==='step/start').length,2);
    assert.ok(replay.some(event=>event.type==='assistant/message' &&
      event.data.message.content.some(block=>block.type==='text' && block.text===turn.text)));
  });
  assert.deepEqual(service.incoming.map(r=>r.skillReceipt).filter(Boolean),['requested','success']);
  const requests=(await pg.owner.query('SELECT request_id,status,charged FROM platform_request ORDER BY created_at')).rows;
  assert.equal(requests.length,3);
  assert.equal(new Set(requests.map(r=>r.request_id)).size,3);
  assert.ok(requests.every(r=>r.status==='settled' && r.charged==='19'));
  assert.deepEqual(await reopened.auth.quota(),{available:'19943',reserved:'0'});
  const history=await open().auth.recentCalls();
  assert.equal(history.length,2);
  assert.ok(history.every(r=>r.status==='settled' && r.charged==='19' && requests.some(q=>q.request_id===r.requestId)));

  // The provider took the request and has sent no response headers. Restart the
  // real Harness before settlement and use the same view that backs the account menu.
  const received=Promise.withResolvers();
  let attempts=0,connection;
  service.server.removeAllListeners('request');
  service.server.on('request',async req=>{
    for await(const chunk of req){ /* consume the synthetic request before recording acceptance */ }
    attempts++;connection=req.socket;received.resolve();
  });
  await withPlatformHarness({relayUrl:env2.QX_PLATFORM_RELAY_URL,relayToken:env2.QX_PLATFORM_RELAY_TOKEN,
    model:env2.QX_PLATFORM_MODEL,dshHome:join(reopened.profiles.active().root,'.local/dsh-home')},async({submit,reopenAndReplay})=>{
    const text='收单后断线的合成请求。',turn=await submit(text);
    const limit=AbortSignal.timeout(12000);
    await Promise.race([received.promise,new Promise((_,reject)=>limit.addEventListener('abort',()=>reject(Error('No request arrived')),{once:true}))]);
    const sent=(await open().auth.recentCalls()).find(r=>r.sessionId===turn.sessionId);
    assert.equal(sent?.status,'dispatching');
    const restarting=reopenAndReplay(turn,text);
    connection.destroy();await restarting;
    let live;
    for(let i=0;i<50;i++){
      live=(await open().auth.recentCalls()).find(r=>r.requestId===sent.requestId);
      if(live?.status==='reconciliation_required')break;
      await delay(50);
    }
    assert.equal(live?.status,'reconciliation_required');
    assert.equal(live.charged,null);assert.equal(attempts,1);
  });
  await bind(reopened.profiles,userB);
  assert.equal((await check(env2)).status,403);
  assert.equal(await open().auth.modelEnvironment(),null);
  assert.deepEqual(await open().auth.recentCalls(),[]);
  assert.equal(service.count,3);
  const outcomes=await pg.owner.query('SELECT status,count(*)::int AS count,sum(charged) AS charged FROM platform_request GROUP BY status ORDER BY status');
  t.diagnostic(JSON.stringify({suite:'desktop-platform',skill:'qx-contract-review',
    skillReceipts:service.incoming.map(r=>r.skillReceipt).filter(Boolean),cloud:outcomes.rows,
    requestsAcceptedBeforeFirstResponse:attempts,otherProfileLocalRecords:0,upstream:'synthetic-loopback'}));
});
