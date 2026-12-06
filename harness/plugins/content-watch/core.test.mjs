import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm,utimes,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createContentWatch,CACHE_TTL_MS} from './core.mjs';
import {createJustOneClient} from './justone.mjs';

const item={id:'note-1',title:'企业用工常见问题',author:'合成作者',publishedAt:'2026-11-05T00:00:00Z',likes:100,comments:null,collected:20,shares:null,url:'https://www.xiaohongshu.com/explore/note-1',text:'合成正文：企业调整劳动岗位，应先了解合同约定和证据。',textCoverage:'正文',keywords:['企业用工']};
async function fixture(t,overrides={}){
  const stateDir=await mkdtemp(join(tmpdir(),'qx-content-watch-'));t.after(()=>rm(stateDir,{recursive:true,force:true}));
  let at=Date.parse('2026-11-05T04:00:00Z'),collects=0,deliveries=0,loggedIn=true;
  const client={checkLogin:async()=>({loggedIn}),loginQr:async()=>({img:'data:image/png;base64,eA=='}),collect:async()=>{collects++;return {items:[item,item],warnings:[]};}};
  const deliver=async report=>{deliveries++;return {sessionId:'qx-content-watch',content:'合成模型摘要：关注用工调整的程序与证据。'};};
  const service=await createContentWatch({stateDir,client,deliver,clock:()=>at,...overrides});
  return {service,stateDir,client,counts:()=>({collects,deliveries}),setTime:value=>{at=value;},time:()=>at,login:value=>{loggedIn=value;}};
}
const profile={practice:'劳动用工',targetClients:'中小企业负责人',enabled:true};

test('API credential and budget errors halt scheduled calls without asking for a QR scan',async t=>{
  for(const [code,status] of [['TOKEN_REQUIRED','token_required'],['TOKEN_INVALID','token_invalid'],['BUDGET_EXCEEDED','budget_exceeded'],['RATE_LIMIT','rate_limited'],['QUOTA_EXCEEDED','quota_exceeded'],['API_PERMISSION','provider_unavailable']]){
    let calls=0;const f=await fixture(t,{client:{checkLogin:async()=>{calls++;throw Object.assign(Error('secret upstream text'),{code});}}});
    await f.service.saveProfile(profile);await f.service.run();await f.service.tick();
    assert.equal(f.service.status().status,status);assert.equal(calls,1);assert.doesNotMatch(f.service.status().message,/扫码|secret/);
  }
});
test('API local credential check is not presented as a verified remote login',async t=>{
  const f=await fixture(t,{client:{checkLogin:async()=>({loggedIn:true,verified:false})}});
  await f.service.checkLogin();assert.equal(f.service.status().login.verified,false);
  assert.match(f.service.status().message,/首次整理/);
});

test('JustOneAPI collection failure is saved with code 301 and stops scheduled retries',async t=>{
  let requests=0;
  const client=createJustOneClient({token:'synthetic',fetchImpl:async()=>{
    requests++;
    return Response.json({code:301,message:'secret upstream text'});
  }});
  const f=await fixture(t,{client});
  await f.service.saveProfile(profile);await f.service.run();await f.service.tick();
  const saved=JSON.parse(await readFile(join(f.stateDir,'state.json'),'utf8'));
  assert.equal(requests,1);
  assert.equal(saved.status,'provider_unavailable');
  assert.match(saved.message,/小红书.*采集失败.*301/);
  assert.doesNotMatch(saved.message,/secret|无法连接/);
});
test('collection receives seen IDs before selecting paid detail calls',async t=>{
  const f=await fixture(t);await f.service.saveProfile(profile);await f.service.run();
  let options;f.client.collect=async(_p,o)=>{options=o;return {items:[]};};f.setTime(f.time()+CACHE_TTL_MS);await f.service.run();
  assert.deepEqual(options.seenIds,[item.id]);
});
test('selected report topic drafts once, persists submission before queueing and rejects foreign IDs',async t=>{
  let submissions=0,observed;
  const f=await fixture(t,{draft:async(report,selected)=>{
    submissions++;assert.equal(selected.id,item.id);await report.onSubmitting({messageId:'synthetic-draft-message'});
    observed=JSON.parse(await readFile(join(f.stateDir,'state.json'),'utf8'));
    return {pending:true};
  }});
  await f.service.saveProfile(profile);await f.service.run();const report=f.service.status().lastReport;
  assert.equal(report.items[0].id,item.id);
  await assert.rejects(f.service.draft({reportId:report.id,itemId:'../../other'}),/选题/);
  await f.service.draft({reportId:report.id,itemId:item.id});
  assert.equal(Object.values(observed.drafts)[0].messageId,'synthetic-draft-message');
  await f.service.draft({reportId:report.id,itemId:item.id});assert.equal(submissions,1);
  assert.equal(f.service.status().scriptPending,false);
  const reopened=await createContentWatch({stateDir:f.stateDir,client:f.client,deliver:async()=>{},draft:async()=>{throw Error('duplicate');}});
  await reopened.draft({reportId:report.id,itemId:item.id});assert.equal(submissions,1);
});

test('first install is inactive; profile requires two bounded fields and persists trimmed values',async t=>{
  const f=await fixture(t);assert.equal(f.service.status().status,'unconfigured');
  await f.service.tick();assert.deepEqual(f.counts(),{collects:0,deliveries:0});
  await assert.rejects(f.service.saveProfile({...profile,practice:' '}),/业务方向/);
  await assert.rejects(f.service.saveProfile({...profile,targetClients:'x'.repeat(501)}),/目标客户/);
  await f.service.saveProfile({...profile,practice:' 劳动用工 '});
  const saved=JSON.parse(await readFile(join(f.stateDir,'state.json'),'utf8'));
  assert.equal(saved.profile.practice,'劳动用工');assert.equal(saved.enabled,false);assert.equal(saved.nextRunAt,null);
});

test('concurrent manual requests share one collection and preserve the archived sources',async t=>{
  const f=await fixture(t);await f.service.saveProfile(profile);
  await Promise.all([f.service.run(),f.service.run(),f.service.tick()]);
  assert.deepEqual(f.counts(),{collects:1,deliveries:1});
  assert.match(f.service.status().lastReport.content,/合成模型摘要/);
  assert.equal(f.service.status().nextRunAt,null);
});
test('login expiry pauses attempts, publishes a rescan hint and resumes without consuming unseen content',async t=>{
  const f=await fixture(t);f.login(false);await f.service.saveProfile(profile);await f.service.run();
  assert.equal(f.service.status().status,'login_required');assert.match(f.service.status().message,/扫码/);
  await f.service.tick();assert.deepEqual(f.counts(),{collects:0,deliveries:0});
  f.login(true);await f.service.checkLogin();await f.service.run();assert.deepEqual(f.counts(),{collects:1,deliveries:1});
});

test('expiry during collection is not an empty success or marked seen',async t=>{
  const f=await fixture(t);let first=true;
  f.client.collect=async()=>{if(first){first=false;throw Object.assign(Error('expired'),{code:'LOGIN_REQUIRED'});}return {items:[item],warnings:[]};};
  await f.service.saveProfile(profile);await f.service.run();assert.equal(f.service.status().status,'login_required');
  assert.equal(f.counts().deliveries,0);await f.service.checkLogin();await f.service.run();assert.equal(f.counts().deliveries,1);
});

test('paused schedules stay paused across restart; explicit manual run still works',async t=>{
  const f=await fixture(t);await f.service.saveProfile(profile);await f.service.pause();
  const reopened=await createContentWatch({stateDir:f.stateDir,client:f.client,deliver:async()=>({content:'合成摘要'}),clock:f.time});
  await reopened.tick();assert.equal(f.counts().collects,0);assert.equal(reopened.status().enabled,false);
  await reopened.run();assert.equal(f.counts().collects,1);assert.equal(reopened.status().enabled,false);
});

test('sleep recovery waits for an explicit request',async t=>{
  const f=await fixture(t);await f.service.saveProfile(profile);f.setTime(f.time()+10*CACHE_TTL_MS);
  f.client.collect=async()=>({items:[{...item,publishedAt:new Date(f.time()).toISOString()}]});await f.service.tick();
  assert.equal(f.counts().deliveries,0);await f.service.run();assert.equal(f.counts().deliveries,1);assert.equal(f.service.status().nextRunAt,null);
});

test('known old notes are excluded even when a collector returns them as recent search results',async t=>{
  const f=await fixture(t);f.client.collect=async()=>({items:[{...item,publishedAt:'2020-01-01T00:00:00Z'}]});
  await f.service.saveProfile(profile);await f.service.run();assert.equal(f.counts().deliveries,0);assert.equal(f.service.status().lastReport,null);
});

test('an incomplete lock gets a visible grace period then recovers instead of silently blocking forever',async t=>{
  const f=await fixture(t);await f.service.saveProfile(profile);
  const path=join(f.stateDir,'run.lock');await writeFile(path,'');
  await f.service.run();assert.equal(f.counts().collects,0);assert.match(f.service.status().message,/任务锁|稍后/);
  assert.equal(await readFile(path,'utf8'),'','do not steal a just-created lock');
  const old=new Date(Date.now()-120000);await utimes(path,old,old);
  await f.service.run();assert.equal(f.counts().collects,1);assert.equal(f.service.status().status,'ready');
  await assert.rejects(stat(path),{code:'ENOENT'});
});

test('collection failure remains visible and does not deliver invented empty results',async t=>{
  const f=await fixture(t);f.client.collect=async()=>{throw Error('temporary network failure');};
  await f.service.saveProfile(profile);await f.service.run();assert.equal(f.service.status().status,'error');
  assert.equal(f.counts().deliveries,0);assert.equal(f.service.status().lastReport,null);
});

test('persisted deduplication survives restart and preserves prior report on no new content',async t=>{
  const f=await fixture(t);await f.service.saveProfile(profile);await f.service.run();const before=f.service.status().lastReport.id;
  let sent=0;const reopened=await createContentWatch({stateDir:f.stateDir,client:f.client,deliver:async()=>{sent++;},clock:f.time});
  await reopened.run();assert.equal(sent,0);assert.equal(reopened.status().lastReport.id,before);assert.match(reopened.status().message,/复用/);
});

test('an interrupted dispatch retains its report and does not automatically repeat a paid message',async t=>{
  const f=await fixture(t);await f.service.saveProfile(profile);await f.service.run();
  const path=join(f.stateDir,'state.json'),saved=JSON.parse(await readFile(path,'utf8'));
  saved.active={id:'uncertain-run',phase:'submitting',startedAt:f.time()};await writeFile(path,JSON.stringify(saved));
  const reopened=await createContentWatch({stateDir:f.stateDir,client:f.client,deliver:async()=>{throw Error('must not resubmit');},clock:f.time});
  assert.equal(reopened.status().enabled,false);assert.ok(reopened.status().lastReport);assert.match(reopened.status().message,/中断|核对/);
  await reopened.tick();assert.equal(reopened.status().lastReport.id,saved.lastReport.id);
});

test('pending model result is kept with sources and is never blindly re-dispatched',async t=>{
  let sent=0;const f=await fixture(t,{deliver:async()=>{sent++;return {sessionId:'qx-content-watch',pending:true,content:''};}});
  await f.service.saveProfile(profile);await f.service.run();assert.match(f.service.status().lastReport.content,/企业用工常见问题/);
  assert.match(f.service.status().message,/会话/);await f.service.run();assert.equal(sent,1);
});

test('corrupt persistent state is reported instead of silently overwriting history',async t=>{
  const f=await fixture(t);await writeFile(join(f.stateDir,'state.json'),'not json');
  await assert.rejects(createContentWatch({stateDir:f.stateDir,client:f.client,deliver:async()=>{}}),/记录/);
  assert.equal(await readFile(join(f.stateDir,'state.json'),'utf8'),'not json');
});

test('two loaded instances re-read durable due state under the process lock',async t=>{
  const f=await fixture(t);await f.service.saveProfile(profile);let otherSent=0;
  const other=await createContentWatch({stateDir:f.stateDir,client:f.client,deliver:async()=>{otherSent++;return {content:'重复摘要'};},clock:f.time});
  await f.service.run();await other.run();assert.equal(otherSent,0);
});

test('failure before session admission leaves content available for a manual retry',async t=>{
  let attempts=0;const f=await fixture(t,{deliver:async report=>{
    attempts++;if(attempts===1)throw Error('workspace not ready');
    await report.onSubmitting({messageId:'synthetic'});return {content:'重试摘要'};
  }});
  await f.service.saveProfile(profile);await f.service.run();await f.service.run();assert.equal(attempts,2);
  assert.match(f.service.status().lastReport.content,/重试摘要/);
});

test('delivery preparation fails before collection and can be retried without consuming an API call',async t=>{
  let preparations=0;
  const f=await fixture(t,{prepareDelivery:async()=>{if(++preparations===1)throw Error('model not ready');}});
  await f.service.saveProfile(profile);await f.service.run();
  assert.equal(f.service.status().status,'error');assert.equal(f.service.status().lastReport,null);
  assert.deepEqual(f.counts(),{collects:0,deliveries:0});
  await f.service.run();assert.equal(preparations,2);assert.deepEqual(f.counts(),{collects:1,deliveries:1});
});

test('a saved unsubmitted report survives restart and retries delivery without another collection or token check',async t=>{
  const f=await fixture(t,{deliver:async()=>{throw Error('session disappeared before submission');}});
  await f.service.saveProfile(profile);await f.service.run();
  const original=f.service.status().lastReport;
  assert.equal(original.submitted,false);assert.equal(original.pending,true);assert.equal(f.counts().collects,1);
  f.client.checkLogin=async()=>{throw Error('a cached report does not need API credentials');};
  let retried,preparations=0;
  const reopened=await createContentWatch({stateDir:f.stateDir,client:f.client,clock:f.time,
    prepareDelivery:async()=>{preparations++;},deliver:async report=>{
      retried=report;await report.onSubmitting({messageId:'cached-report-message'});return {content:'缓存报告重投摘要'};
    }});
  t.after(()=>reopened.dispose());await reopened.run();
  assert.equal(preparations,1);assert.equal(f.counts().collects,1);
  assert.equal(retried.id,original.id);assert.equal(retried.createdAt,original.createdAt);
  assert.match(retried.content,/企业用工常见问题/);
  assert.equal(reopened.status().lastReport.id,original.id);assert.equal(reopened.status().lastReport.submitted,true);
  assert.match(reopened.status().lastReport.content,/缓存报告重投摘要/);
  assert.equal(reopened.status().nextRunAt,null);
});

test('a changed lawyer profile collects afresh instead of delivering an old unsubmitted report',async t=>{
  let attempts=0,delivered;
  const f=await fixture(t,{deliver:async report=>{if(++attempts===1)throw Error('session not ready');delivered=report;await report.onSubmitting({messageId:'changed-profile'});return {content:'新方向摘要'};}});
  await f.service.saveProfile(profile);await f.service.run();const previous=f.service.status().lastReport.id;
  await f.service.saveProfile({...profile,practice:'婚姻家事',targetClients:'家庭客户'});await f.service.run();
  assert.equal(f.counts().collects,2);assert.notEqual(delivered.id,previous);
  assert.deepEqual(delivered.profile,{practice:'婚姻家事',targetClients:'家庭客户',platform:'xiaohongshu'});
  assert.equal(JSON.parse(await readFile(join(f.stateDir,'reports',previous+'.json'),'utf8')).profile.practice,profile.practice);
});

test('submission intent prevents a failed or uncertain report from being blindly delivered again',async t=>{
  let attempts=0;
  const f=await fixture(t,{deliver:async report=>{attempts++;await report.onSubmitting({messageId:'uncertain-report'});throw Error('queue outcome unknown');}});
  await f.service.saveProfile(profile);await f.service.run();const report=f.service.status().lastReport;
  assert.equal(report.submitted,true);assert.equal(report.pending,true);
  const reopened=await createContentWatch({stateDir:f.stateDir,client:f.client,clock:f.time,deliver:async()=>{attempts++;throw Error('must not redeliver');}});
  t.after(()=>reopened.dispose());await reopened.run();
  assert.equal(attempts,1);assert.equal(reopened.status().lastReport.id,report.id);
});

test('an interrupted unsubmitted report stays paused until explicitly resumed, then reuses its saved sources',async t=>{
  const f=await fixture(t,{deliver:async()=>{throw Error('not submitted');}});
  await f.service.saveProfile(profile);await f.service.run();
  const path=join(f.stateDir,'state.json'),saved=JSON.parse(await readFile(path,'utf8'));
  saved.active={id:saved.lastReport.id,phase:'preparing-session',startedAt:f.time()};await writeFile(path,JSON.stringify(saved));
  let deliveries=0;
  const reopened=await createContentWatch({stateDir:f.stateDir,client:f.client,clock:f.time,deliver:async report=>{deliveries++;await report.onSubmitting({messageId:'recovered-report'});return {content:'恢复摘要'};}});
  t.after(()=>reopened.dispose());assert.equal(reopened.status().enabled,false);
  await reopened.tick();assert.equal(deliveries,0);assert.equal(f.counts().collects,1);
  await reopened.resume();await reopened.tick();assert.equal(deliveries,0);await reopened.run();
  assert.equal(deliveries,1);assert.equal(f.counts().collects,1);assert.equal(reopened.status().lastReport.id,saved.lastReport.id);
});

test('a missing summary model blocks manual panel collection until an explicit retry',async t=>{
  let ready=false,preparations=0;
  const f=await fixture(t,{prepareDelivery:async()=>{preparations++;if(!ready)throw Object.assign(Error('private provider diagnostic'),{code:'MODEL_REQUIRED'});}});
  await f.service.saveProfile(profile);await f.service.run();await f.service.tick();
  assert.equal(f.service.status().status,'model_required');assert.match(f.service.status().message,/选择.*配置.*模型/);
  assert.doesNotMatch(f.service.status().message,/private provider/);assert.equal(preparations,1);assert.equal(f.counts().collects,0);
  ready=true;await f.service.run();assert.equal(f.counts().collects,1);
  assert.equal(f.service.status().status,'ready');
});

test('an explicit saved-report retry never falls back to collection after the saved profile changes',async t=>{
  const f=await fixture(t,{deliver:async()=>{throw Error('not submitted');}});
  await f.service.saveProfile(profile);await f.service.run();const report=f.service.status().lastReport;
  await f.service.saveProfile({...profile,practice:'婚姻家事'});await f.service.run({retryReportId:report.id});
  assert.equal(f.counts().collects,1);assert.equal(f.service.status().status,'error');
  assert.equal(f.service.status().lastReport.id,report.id);
  assert.deepEqual(report.profile,{practice:profile.practice,targetClients:profile.targetClients,platform:'xiaohongshu'});
});

test('private topic lookup requires a persisted click and an intact saved report',async t=>{
  const f=await fixture(t,{draft:async report=>{await report.onSubmitting({messageId:'selected'});return {content:'draft'};}});
  await f.service.saveProfile(profile);await f.service.run();
  const reportId=f.service.status().lastReport.id;
  await f.service.draft({reportId,itemId:item.id});
  const lookup=f.service.selectedTopic;
  assert.deepEqual(await lookup('qx-content-watch','selected'),{reportId,itemId:item.id,messageId:'selected',title:item.title,audience:profile.targetClients});
  assert.equal(await lookup('foreign','selected'),null);
  assert.equal(await lookup('qx-content-watch','unknown'),null);
  await writeFile(join(f.stateDir,'reports',reportId+'.json'),JSON.stringify({id:reportId,items:[]}));
  await assert.rejects(lookup('qx-content-watch','selected'),/INVALID_SELECTED_REPORT/);
});

test('admitted route survives restart and history eviction; late completion cannot reset a new selection',async t=>{
  let nextMessage='one';
  const draft=async report=>{await report.onSubmitting({messageId:nextMessage});return {content:'draft'};};
  const f=await fixture(t,{draft});
  f.client.collect=async()=>({items:[item,{...item,id:'new-item'}],warnings:[]});
  await f.service.saveProfile(profile);await f.service.run();
  const session='qx-content-watch',reportId=f.service.status().lastReport.id;
  await f.service.draft({reportId,itemId:item.id});
  await assert.rejects(f.service.activeTopic(session),/SELECTED_TOPIC_PENDING/);
  await f.service.selectedTopic(session,'one');
  const statePath=join(f.stateDir,'state.json');
  const saved=JSON.parse(await readFile(statePath,'utf8'));saved.drafts={};
  await writeFile(statePath,JSON.stringify(saved));
  const reopened=await createContentWatch({stateDir:f.stateDir,client:f.client,draft,deliver:async()=>({content:'report'})});
  assert.equal((await reopened.activeTopic(session)).messageId,'one');
  nextMessage='two';
  await reopened.draft({reportId:reopened.status().lastReport.id,itemId:'new-item'});
  assert.equal(await reopened.selectedTopic(session,'one'),null);
  await assert.rejects(reopened.detachTopic(session,'one'),/SELECTED_TOPIC_CHANGED/);
  await reopened.selectedTopic(session,'two');
  await assert.rejects(reopened.detachTopic(session,'one'),/SELECTED_TOPIC_CHANGED/);
  assert.equal((await reopened.activeTopic(session)).messageId,'two');
  await reopened.detachTopic(session,'two');assert.equal(await reopened.activeTopic(session),null);
  assert.deepEqual(JSON.parse(await readFile(statePath,'utf8')).selectedTopic,{phase:'detached'});
});

test('0.2.19 historical clicks keep genuine read/new/resume on the ordinary conversation after upgrade',async t=>{
  const f=await fixture(t);
  await f.service.saveProfile(profile);await f.service.run();
  const statePath=join(f.stateDir,'state.json'),saved=JSON.parse(await readFile(statePath,'utf8'));
  const oldId='historical-submission';
  saved.drafts={[saved.lastReport.id+':'+item.id]:{messageId:oldId,submittedAt:f.time()}};
  await writeFile(statePath,JSON.stringify(saved));
  const core=await createContentWatch({stateDir:f.stateDir,client:f.client,deliver:async()=>assert.fail('automatic redelivery')});
  const session='qx-content-watch';
  assert.equal(await core.selectedTopic(session,oldId),null);
  assert.equal(await core.activeTopic(session),null);
  const {registerConversation}=await import('../media/conversation.mjs');
  const hooks=new Map(),tools=new Map(),requests=[];
  const message={id:'genuine-user',source:{kind:'user'},content:[{type:'text',text:'continue'}]};
  registerConversation({effect:()=>{},on:(name,handler)=>hooks.set(name,handler),tools:{register:tool=>tools.set(tool.name,tool)},
    get:()=>({active:core.activeTopic}),sessionQuery:{listEvents:async()=>[{seq:7,surface:'current',type:'user/message'}],
      readEvent:async()=>({target:{type:'user/message',data:message}})}},async(_action,request)=>{requests.push(request);return {ok:true};});
  const agent={session:{id:session}};
  hooks.get('agent/inbox/claimed')({agent,message,turn:1});
  for(const op of ['read','new','resume']){
    hooks.get('session/event')({id:session},{type:'tool/call',data:{turn:1,callId:op,name:'media_context'}});
    const args={operation:op,...op==='resume'?{data:'{"project_id":"explicit-user-choice"}'}:{}};
    const result=await tools.get('media_context').execute(args,{agent,callId:op});
    assert.equal(JSON.parse(result).ok,true);
    assert.equal(requests.at(-1).session_id,session);
    assert.ok(!Object.hasOwn(requests.at(-1),'host_topic'));
  }
  for(const malformed of [null,{},'broken',{phase:'pending',messageId:oldId},{phase:'detached',itemId:'tampered'}]){
    saved.selectedTopic=malformed;await writeFile(statePath,JSON.stringify(saved));
    const newer=await createContentWatch({stateDir:f.stateDir,client:f.client,deliver:async()=>{}});
    await assert.rejects(newer.activeTopic(session),/SELECTED_TOPIC_UNAVAILABLE/);
  }
});

test('backed-up pending selection recovers by a second click without submitting or authorizing the old message',async t=>{
  const {inspectScope}=await import('../../desktop/backup-preparation.cjs');
  const {mkdir,cp,copyFile}=await import('node:fs/promises');
  const {dirname}=await import('node:path');
  let dispatches=0;
  const draft=async report=>{dispatches++;await report.onSubmitting({messageId:'lost-enqueue'});throw Error('stopped before followup');};
  const f=await fixture(t,{draft});await f.service.saveProfile(profile);await f.service.run();
  const reportId=f.service.status().lastReport.id,session='qx-content-watch';
  await f.service.draft({reportId,itemId:item.id});
  const saved=JSON.parse(await readFile(join(f.stateDir,'state.json'),'utf8'));
  assert.equal(saved.drafts[reportId+':'+item.id].messageId,saved.selectedTopic.messageId);
  const root=await mkdtemp(join(tmpdir(),'watch-backup-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const location='.local/content-watch';await mkdir(join(root,'.local'));await cp(f.stateDir,join(root,location),{recursive:true});
  const plan=inspectScope(root);assert.ok(plan.files.some(f=>f.path===location+'/state.json'));
  assert.ok(!plan.scopes.some(s=>s.policy==='unclassified'));
  const restored=await mkdtemp(join(tmpdir(),'watch-restored-'));t.after(()=>rm(restored,{recursive:true,force:true}));
  for(const file of plan.files){
    await mkdir(dirname(join(restored,file.path)),{recursive:true});
    await copyFile(join(root,file.path),join(restored,file.path));
  }
  const core=await createContentWatch({stateDir:join(restored,location),client:f.client,draft,deliver:async()=>assert.fail('unexpected report')});
  await assert.rejects(core.activeTopic(session),/SELECTED_TOPIC_PENDING/);
  await core.draft({reportId,itemId:item.id});
  assert.equal(dispatches,1);
  assert.equal((await core.activeTopic(session)).itemId,item.id);
  assert.equal(await core.selectedTopic(session,'lost-enqueue'),null);
  await assert.rejects(core.recoverTopic('stale'),/选题状态已更新/);
});

test('pending tools consistently point to the recovery button, including an explicit new/resume request',async t=>{
  const {registerConversation}=await import('../media/conversation.mjs');
  for(const op of ['new','resume']){
    const f=await fixture(t,{draft:async report=>{await report.onSubmitting({messageId:'uncertain'});throw Error('interrupted');}});
    await f.service.saveProfile(profile);await f.service.run();await f.service.draft({reportId:f.service.status().lastReport.id,itemId:item.id});
    const session='qx-content-watch',agent={session:{id:session}},hooks=new Map(),registered=new Map(),calls=[];
    let seq=1,msg;
    registerConversation({effect:()=>{},on:(n,fn)=>hooks.set(n,fn),tools:{register:t=>registered.set(t.name,t)},
      get:()=>({active:f.service.activeTopic,detach:f.service.detachTopic,resolve:f.service.selectedTopic}),
      sessionQuery:{listEvents:async()=>[{seq,surface:'current',type:'user/message'}],readEvent:async()=>({target:{type:'user/message',data:msg}})}},
      async(_,req)=>{calls.push(req);assert.equal(req.session_id,session);assert.equal(req.host_topic,undefined);return {ok:true,revision:8};});
    function claim(text){seq++;msg={id:'human-'+seq,source:{kind:'user'},content:[{type:'text',text}]};
      hooks.get('agent/inbox/claimed')({agent,message:msg,turn:seq});}
    async function invoke(operation){
      hooks.get('session/event')({id:session},{type:'tool/call',data:{turn:seq,callId:operation,name:'media_context'}});
      return JSON.parse(await registered.get('media_context').execute({operation,...operation==='resume'?{data:'{"project_id":"chosen"}'}:{}},{agent,callId:operation}));
    }
    claim('继续写正文');
    for(const ordinary of ['read','update',op])assert.ok((await invoke(ordinary)).error);
    claim(op==='new'?'不要新建选题':'不要续接之前的项目');assert.ok((await invoke(op)).error);
    assert.equal(calls.length,0);
    claim(op==='new'?'新建一个选题':'续接之前的项目');
    const blocked=await invoke(op);
    assert.equal(blocked.error,'SELECTED_TOPIC_PENDING');assert.match(blocked.notice,/继续上次选题/);
    assert.equal(calls.length,0);
  }
});

test('manual search shares seven-day sources across chat, panel, profiles, providers and restart',async t=>{
  let provider='justone',collected=0,prepared=0,dispatched=0,at=Date.parse('2026-11-05T04:00:00Z');
  const client={checkLogin:async()=>({loggedIn:true}),collect:async p=>{
    collected++;return {items:p.practice==='空'?[]:[{...item,id:p.practice+provider,publishedAt:new Date(at).toISOString()}],warnings:[]};
  }};
  const options={client,provider:()=>provider,clock:()=>at,prepareDelivery:async()=>{prepared++;},deliver:async()=>{dispatched++;return {content:'专用会话摘要'};}};
  const f=await fixture(t,options);let service=f.service;
  await service.saveProfile(profile);await service.tick();assert.equal(collected,0);
  const first=await service.collectForChat({});assert.equal(first.items.length,1);assert.equal(first.reused,false);
  assert.equal(prepared,0);assert.equal(dispatched,0);
  await service.run();assert.equal(collected,1);assert.equal(dispatched,0);assert.equal(service.status().lastReport.items[0].id,first.items[0].id);
  assert.equal(first.expiresAt-first.collectedAt,7*24*3600000);
  const empty=await service.collectForChat({practice:'空'});assert.deepEqual(empty.items,[]);assert.equal(collected,2);
  assert.equal((await service.collectForChat({practice:'空'})).reused,true);assert.equal(collected,2);
  assert.equal(service.status().profile.practice,profile.practice);
  provider='local-xhs';await service.collectForChat({});assert.equal(collected,3);provider='justone';
  at=first.expiresAt-1;await service.dispose();service=await createContentWatch({stateDir:f.stateDir,...options});t.after(()=>service.dispose());
  assert.equal((await service.collectForChat({})).reused,true);assert.equal(collected,3);assert.equal(prepared,0);
  at=first.expiresAt;const next=await service.collectForChat({});assert.equal(next.reused,false);assert.equal(collected,4);
});

test('legacy enabled schedule stays dormant across start, time jump and old API calls',async t=>{
  const f=await fixture(t);await f.service.saveProfile(profile);
  const path=join(f.stateDir,'state.json'),old=JSON.parse(await readFile(path));old.enabled=true;old.nextRunAt=0;
  await writeFile(path,JSON.stringify(old));const watcher=await createContentWatch({stateDir:f.stateDir,client:f.client,clock:f.time,deliver:async()=>assert.fail('unexpected delivery')});
  await watcher.tick();await watcher.run({scheduled:true});await watcher.resume();await watcher.tick();
  assert.equal(watcher.status().enabled,false);assert.equal(watcher.status().nextRunAt,null);assert.equal(f.counts().collects,0);
});

test('chat failures use safe diagnostics and never reuse unrelated or expired material',async t=>{
  const f=await fixture(t);await f.service.saveProfile(profile);await f.service.run();
  const last=f.service.status().lastReport;
  f.client.collect=async()=>{throw Error('do-not-echo');};
  await assert.rejects(f.service.collectForChat({practice:'新方向'}),e=>Boolean(e.safeMessage)&&!e.message.includes('do-not-echo'));
  assert.equal(f.service.status().lastReport.id,last.id);
  const saved=await f.service.collectForChat({});assert.equal(saved.reused,true);assert.equal(saved.items[0].id,item.id);
  f.setTime(saved.expiresAt);await assert.rejects(f.service.collectForChat({}),e=>Boolean(e.safeMessage));
  assert.equal(f.service.status().lastReport.id,last.id);
});

test('upgrade reuses a proven recent report only for its original provider',async t=>{
  for(const [evidence,expected] of [['本期为近一周关键词搜索的精选样本，不代表全平台完整榜单；互动指标为采集时快照。',true],['来源不详',false]]){
    const f=await fixture(t);await f.service.saveProfile(profile);await f.service.run();
    const file=join(f.stateDir,'state.json'),state=JSON.parse(await readFile(file)),archive=join(f.stateDir,'reports',state.lastReport.id+'.json');
    const raw=JSON.parse(await readFile(archive));delete raw.provider;raw.warnings=[evidence];await writeFile(archive,JSON.stringify(raw));
    delete state.cacheEntries;delete state.lastReport.provider;state.enabled=true;await writeFile(file,JSON.stringify(state));
    const reopened=await createContentWatch({stateDir:f.stateDir,client:f.client,deliver:async()=>assert.fail('no redelivery'),clock:f.time});
    const result=await reopened.collectForChat({});assert.equal(result.reused,expected);assert.equal(f.counts().collects,expected?1:2);
  }
});

test('different profiles and a cached empty period label the previous panel report as historical',async t=>{
  const f=await fixture(t);await f.service.saveProfile(profile);await f.service.run();const last=f.service.status().lastReport;
  assert.equal(f.service.status().lastReportHistorical,false);
  await f.service.saveProfile({...profile,practice:'新方向'});assert.equal(f.service.status().lastReportHistorical,true);
  f.client.collect=async()=>({items:[]});await f.service.run();
  assert.equal(f.service.status().lastReport.id,last.id);assert.equal(f.service.status().lastReportHistorical,true);
  assert.equal(f.service.status().cache.empty,true);
});

test('matching simultaneous chat requests share acquisition while different profiles never share results',async t=>{
 const f=await fixture(t);await f.service.saveProfile(profile);
 let unblock,calls=0;const gate=new Promise(resolve=>{unblock=resolve;});
 f.client.collect=async()=>{calls++;await gate;return {items:[item]};};
 const first=f.service.collectForChat({}),second=Promise.resolve().then(()=>f.service.collectForChat({...profile}));
 const foreign=Promise.resolve().then(()=>f.service.collectForChat({practice:'另一业务方向'}));
 unblock();const [a,b,c]=await Promise.allSettled([first,second,foreign]);
 assert.equal(a.status,'fulfilled');assert.equal(b.status,'fulfilled');assert.deepEqual(a.value,b.value);
 assert.equal(c.status,'rejected');assert.ok(c.reason.safeMessage);assert.equal(calls,1);
});

test('chat follow-ups reuse only that conversation’s last profile after restart',async t=>{
  const f=await fixture(t);
  const first=await f.service.collectForChat({practice:'劳动',targetClients:'企业'},'alpha');
  await f.service.collectForChat({practice:'婚姻',targetClients:'家庭'},'beta');
  await f.service.dispose();
  const reopened=await createContentWatch({stateDir:f.stateDir,client:f.client,deliver:async()=>assert.fail('no summary delivery'),clock:f.time});
  await assert.rejects(Promise.resolve().then(()=>reopened.collectForChat({},'new')),error=>error.code==='PROFILE_REQUIRED');
  await reopened.saveProfile({practice:'面板方向',targetClients:'面板客户'});
  const reply=await reopened.collectForChat({},'alpha');assert.equal(reply.reused,true);assert.deepEqual(reply.profile,first.profile);
  const other=await reopened.collectForChat({},'beta');assert.equal(other.reused,true);assert.equal(other.profile.practice,'婚姻');
  const changed=await reopened.collectForChat({targetClients:'新客户'},'alpha');assert.equal(changed.profile.practice,'劳动');
  assert.deepEqual(reopened.status().profile,{practice:'面板方向',targetClients:'面板客户',platform:'xiaohongshu'});
});

test('legacy undelivered sources from a different known provider cannot satisfy a new manual search',async t=>{
  const f=await fixture(t,{deliver:async()=>{throw Error('before submission');}});await f.service.saveProfile(profile);await f.service.run();
  const file=join(f.stateDir,'state.json'),state=JSON.parse(await readFile(file)),archive=join(f.stateDir,'reports',state.lastReport.id+'.json');
  const raw=JSON.parse(await readFile(archive));delete raw.provider;raw.warnings=['本期为近期搜索结果的精选样本，不代表全平台完整榜单。'];await writeFile(archive,JSON.stringify(raw));
  delete state.cacheEntries;delete state.lastReport.provider;await writeFile(file,JSON.stringify(state));
  const reopened=await createContentWatch({stateDir:f.stateDir,provider:()=>'justone',client:f.client,deliver:async()=>({content:'新采集'}),clock:f.time});
  await reopened.run({retryReportId:state.lastReport.id});assert.equal(reopened.status().status,'error');assert.equal(f.counts().collects,1);
  await reopened.run();assert.equal(f.counts().collects,2);assert.notEqual(reopened.status().lastReport.id,state.lastReport.id);
});

test('platform-specific archives coexist with original Xiaohongshu cache keys and chat remembers both after restart',async t=>{
  const calls=[],client={checkLogin:async()=>({loggedIn:true}),collect:async p=>{calls.push(p.platform);return {items:[{...item,id:'same-note-id',title:p.platform+'样本'}]};}};
  const f=await fixture(t,{client});await f.service.saveProfile({...profile,platform:'xiaohongshu'});await f.service.run();
  const path=join(f.stateDir,'state.json'),old=JSON.parse(await readFile(path));delete old.profile.platform;delete old.lastReport.profile.platform;
  const oldKey=createHash('sha256').update(JSON.stringify(['justone',profile.practice,profile.targetClients])).digest('hex');assert.deepEqual(Object.keys(old.cacheEntries),[oldKey]);
  const archive=join(f.stateDir,'reports',old.lastReport.id+'.json'),raw=JSON.parse(await readFile(archive));delete raw.profile.platform;
  await writeFile(archive,JSON.stringify(raw));await writeFile(path,JSON.stringify(old));await f.service.dispose();
  const open=()=>createContentWatch({stateDir:f.stateDir,client,clock:f.time,deliver:async()=>assert.fail('chat should not enqueue')});
  let core=await open();const pair=await core.collectForChat({platforms:['xiaohongshu','douyin']},'s');
  assert.deepEqual(calls,['xiaohongshu','douyin']);assert.deepEqual(pair.results.map(r=>[r.platform,r.ok,r.reused]),[['xiaohongshu',true,true],['douyin',true,false]]);
  assert.match(pair.results[1].content,/抖音/);assert.match(pair.results[1].items[0].title,/douyin/);
  await core.dispose();core=await open();const both=await core.collectForChat({},'s');assert.ok(both.results.every(r=>r.reused));
  await core.collectForChat({platform:'douyin'},'s');assert.equal((await core.collectForChat({},'s')).profile.platform,'douyin');
  await core.collectForChat({platform:'xiaohongshu'},'s');assert.equal((await core.collectForChat({},'s')).profile.platform,'xiaohongshu');
  const switched=await core.saveProfile({...profile,platform:'douyin'});assert.equal(switched.profile.platform,'douyin');
  await core.run();assert.match(core.status().lastReport.title,/抖音/);assert.deepEqual(calls,['xiaohongshu','douyin']);
});

test('Douyin rejects local QR without contacting Xiaohongshu and reports a platform-specific partial failure',async t=>{
  let provider='local-xhs',checks=0;const client={checkLogin:async()=>{checks++;return {loggedIn:true};},collect:async p=>{
    if(p.platform==='douyin')throw Object.assign(Error('secret 301'),{code:'COLLECTION_FAILED'});
    return {items:[]};
  }};
  const f=await fixture(t,{provider:()=>provider,client});await f.service.saveProfile(profile);
  await assert.rejects(f.service.collectForChat({platform:'douyin'}),e=>e.safeMessage.includes('抖音')&&e.safeMessage.includes('JustOneAPI'));
  assert.equal(checks,0);
  provider='justone';const outcome=await f.service.collectForChat({platforms:['xiaohongshu','douyin']},'a');
  assert.deepEqual(outcome.results.map(r=>r.ok),[true,false]);assert.match(outcome.results[0].content,/小红书/);
  assert.equal(f.service.status().status,'ready');assert.doesNotMatch(f.service.status().message,/抖音/);
  assert.match(outcome.results[1].error,/抖音.*301/);assert.doesNotMatch(outcome.results[1].error,/secret|小红书/);
  await assert.rejects(f.service.collectForChat({platform:'weibo'}),e=>e.code==='INVALID_PLATFORM');
});
