import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {installContentWatch} from './index.mjs';

async function fixture(t,{rotate=false}={}){
  const stateDir=await mkdtemp(join(tmpdir(),'qx-watch-route-')),routes=new Map(),effects=[];
  const calls={start:0,prepare:0,collect:0,deliver:0,draft:0,preflight:0};
  const ctx={connection:{fetch:{register:r=>routes.set(r.path,r)}},effect:fn=>effects.push(fn())};
  const item={id:'synthetic-note',title:'合成劳动争议选题',url:'https://www.xiaohongshu.com/explore/synthetic-note',text:'合成资料',textCoverage:'正文'};
  const watcher=await installContentWatch(ctx,{stateDir,workspace:join(stateDir,'workspace')},{schedule:false,
    client:{checkLogin:async()=>({loggedIn:true,verified:false}),collect:async()=>{calls.collect++;return {items:[rotate?{...item,id:item.id+'-'+calls.collect}:item]};}},
    runtime:{ensureStarted:async()=>{calls.start++;},stop:async()=>{}},prepareComponent:async()=>{calls.prepare++;},
    sessionDelivery:{prepare:async()=>{calls.preflight++;},deliver:async report=>{calls.deliver++;await report.onSubmitting({messageId:'report-message'});return {content:'合成摘要'};},
      draft:async report=>{calls.draft++;await report.onSubmitting({messageId:'draft-message'});return {content:'合成口播与拍摄稿'};},dispose(){}}});
  t.after(async()=>{await watcher.dispose();await rm(stateDir,{recursive:true,force:true});});
  async function request(path,data,headers={}){
    const request=new Request('http://dsh.internal/api/qx-content-watch/'+path,{method:data===undefined?'GET':'POST',
      headers:{host:'127.0.0.1:9999','x-qx-content-watch':'1','content-type':'application/json',...headers},...(data===undefined?{}:{body:typeof data==='string'?data:JSON.stringify(data)})});
    const response=await routes.get('/api/qx-content-watch/'+path).fetch(request);return {status:response.status,value:await response.json()};
  }
  return {stateDir,watcher,request,calls,routes};
}
test('registration stays idle; rejects cross-site and malformed writes without echoing credentials',async t=>{
  const f=await fixture(t);assert.equal(f.calls.collect,0);
  assert.equal((await f.request('status')).value.connection.provider,'justone');
  assert.equal((await f.request('connection',{provider:'justone',token:'synthetic-secret'},{origin:'https://unrelated.invalid'})).status,403);
  assert.equal((await f.request('connection','{"token":"synthetic-secret"')).status,400);
  assert.equal((await f.request('connection','x'.repeat(17000))).status,413);
  const assets=await f.routes.get('/api/qx-content-watch/client.js').fetch(new Request('http://dsh.internal/api/qx-content-watch/client.js'));
  assert.match(assets.headers.get('content-type'),/javascript/);
});
test('profile, API credential, collection, source report and selected draft form one synthetic flow',async t=>{
  const f=await fixture(t);
  const saved=await f.request('connection',{provider:'justone',token:'synthetic-secret'});
  assert.equal(saved.status,200);assert.equal(saved.value.connection.tokenConfigured,true);assert.doesNotMatch(JSON.stringify(saved.value),/synthetic-secret/);
  await f.request('profile',{practice:'劳动用工',targetClients:'企业负责人',enabled:true});
  assert.equal((await f.request('action',{action:'run'})).status,202);await f.watcher.whenIdle();
  let state=(await f.request('status')).value;assert.match(state.lastReport.content,/合成摘要/);assert.equal(state.lastReport.items.length,1);
  assert.equal(f.calls.start,0);assert.equal(f.calls.prepare,0);assert.equal(f.calls.deliver,1);assert.equal(f.calls.preflight,1);
  const selection={action:'draft',reportId:state.lastReport.id,itemId:state.lastReport.items[0].id};
  await f.request('action',selection);await f.watcher.whenIdle();await f.request('action',selection);await f.watcher.whenIdle();
  assert.equal(f.calls.draft,1);assert.doesNotMatch(await readFile(join(f.stateDir,'state.json'),'utf8'),/synthetic-secret/);
  assert.equal((await f.request('action',{action:'login'})).status,400,'API never starts QR flow');
  await f.request('connection',{provider:'local-xhs'});await f.request('action',{action:'prepare'});await f.watcher.whenIdle();
  assert.equal(f.calls.prepare,1);assert.ok(f.calls.start>0);
});
test('task start rejects missing profile and unrecognized selections before accepting background work',async t=>{
  const f=await fixture(t);
  assert.equal((await f.request('action',{action:'run'})).status,400);
  assert.equal((await f.request('action',{action:'draft',reportId:'../private',itemId:'x'})).status,400);
  assert.equal((await f.request('action',{action:'unknown'})).status,400);
  assert.equal(f.calls.collect,0);assert.equal(f.calls.draft,0);
});
test('cached retry route validates its id and never falls back to paid collection',async t=>{
  const f=await fixture(t);
  await f.request('profile',{practice:'劳动争议',targetClients:'企业负责人',enabled:true});
  for(const retryReportId of ['',42,'x'.repeat(129)])assert.equal((await f.request('action',{action:'run',retryReportId})).status,400);
  assert.equal((await f.request('action',{action:'run',retryReportId:'stale-report'})).status,202);
  await f.watcher.whenIdle();
  assert.equal((await f.request('status')).value.status,'error');
  assert.equal(f.calls.collect,0);assert.equal(f.calls.preflight,0);assert.equal(f.calls.deliver,0);
});

test('a second plugin cannot write the same directory until the old plugin has disposed',async t=>{
  const f=await fixture(t);
  const ctx={connection:{fetch:{register(){}}},effect(){}};
  const config={stateDir:f.stateDir,workspace:join(f.stateDir,'workspace')};
  const deps={schedule:false,client:{},runtime:{stop:async()=>{}},sessionDelivery:{dispose(){}}};
  await f.request('profile',{practice:'合同',targetClients:'企业',enabled:false});
  const pending=installContentWatch(ctx,config,deps);
  await assert.rejects(pending,/已被另一个/);
  await f.watcher.dispose();
  const reopened=await installContentWatch(ctx,config,deps);
  try{assert.equal(reopened.status().profile.practice,'合同');assert.equal(reopened.status().enabled,false);}
  finally{await reopened.dispose();}
});

test('plugin shutdown cancels an incomplete settings request before releasing the writer',async t=>{
  const f=await fixture(t);let cancelled=false;
  const body=new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{'));},cancel(){cancelled=true;}});
  const req=new Request('http://localhost/api/qx-content-watch/profile',{method:'POST',headers:{'x-qx-content-watch':'1','content-type':'application/json'},body,duplex:'half'});
  const writing=f.routes.get('/api/qx-content-watch/profile').fetch(req);
  await f.watcher.dispose();
  assert.equal((await writing).status,503);assert.equal(cancelled,true);assert.equal(f.watcher.status().profile,null);
});

test('recovery action uses the saved original report after report rotation and rejects stale buttons',async t=>{
  const f=await fixture(t,{rotate:true});
  await f.request('profile',{practice:'劳动用工',targetClients:'企业负责人',enabled:true});
  await f.request('action',{action:'run'});await f.watcher.whenIdle();
  const first=(await f.request('status')).value.lastReport;
  await f.request('action',{action:'draft',reportId:first.id,itemId:first.items[0].id});await f.watcher.whenIdle();
  const token=(await f.request('status')).value.topicRecovery;
  assert.ok(token);assert.notEqual(token,'draft-message');
  await f.request('profile',{practice:'合同争议',targetClients:'企业负责人'});
  await f.request('action',{action:'run'});await f.watcher.whenIdle();
  const rotated=(await f.request('status')).value;assert.notEqual(rotated.lastReport.id,first.id);
  assert.equal(rotated.topicRecovery,token);
  assert.equal((await f.request('action',{action:'recover-topic',token:'old'})).status,409);
  const recovered=await f.request('action',{action:'recover-topic',token});
  assert.equal(recovered.status,200);assert.equal(recovered.value.topicRecovery,undefined);
  assert.equal((await f.watcher.service.activeTopic('qx-content-watch')).reportId,first.id);
  assert.equal(await f.watcher.service.selectedTopic('qx-content-watch','draft-message'),null);
  assert.equal((await f.request('action',{action:'recover-topic',token})).status,409);
  assert.equal(f.calls.draft,1);
});

test('panel saves the selected platform, preserves it for legacy writes and blocks local QR for Douyin',async t=>{
  const f=await fixture(t);const profile={practice:'合成业务',targetClients:'合成客户'};
  assert.equal((await f.request('profile',{...profile,platform:'unknown'})).status,400);
  assert.equal((await f.request('profile',{...profile,platform:'douyin'})).value.profile.platform,'douyin');
  assert.equal((await f.request('profile',profile)).value.profile.platform,'douyin');
  await f.request('connection',{provider:'local-xhs'});
  for(const action of ['login','prepare'])assert.match((await f.request('action',{action})).value.error,/抖音.*JustOneAPI/);
  const checked=await f.request('action',{action:'check-login'});assert.match(checked.value.message,/抖音.*JustOneAPI/);
  assert.equal(f.calls.start,0);assert.equal(f.calls.prepare,0);
});
