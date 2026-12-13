import test from 'node:test';import assert from 'node:assert/strict';
import {KnowledgeStore} from './knowledge-store.mjs';
import {KnowledgeRunner,splitMessages,weekKey,validateExtraction,createSessionSource} from './knowledge-runtime.mjs';
const messages=[{seq:1,role:'user',text:'请核对付款条件',offset:0}];
const answer={items:[{kind:'summary',title:'付款核对',content:'需核对付款条件',sources:[{seq:1,quote:'核对付款条件',offset:0}]}]};
function fixture(model=async()=>answer){const store=new KnowledgeStore(':memory:');store.setting('settings',{summaryMode:'model'});let version='1',exists=true;const source={list:async()=>exists?[{id:'cold'}]:[],describe:async()=>({version,records:[{seq:1}],route:{provider:'synthetic',model:'test'}}),messages:async function*(){yield*messages;},current:async()=>exists?version:null};const runner=new KnowledgeRunner({store,source,model});return {store,runner,change:()=>version='2',remove:()=>exists=false};}
test('冷会话可处理，重试不重复，源删除清理',async()=>{let calls=0;const f=fixture(async()=>{calls++;return answer;});await f.runner.run();await f.runner.run();assert.equal(calls,1);assert.equal(f.store.list(f.store.binding('cold')).length,1);f.remove();await f.runner.run();assert.equal(f.store.list(f.store.binding('cold'))[0].content,'');f.store.close();});
test('处理期间来源变化拒绝保存',async()=>{let f;f=fixture(async()=>{f.change();return answer;});const r=await f.runner.run();assert.equal(r.failed,1);assert.equal(f.store.list(f.store.binding('cold')).length,0);f.store.close();});
test('失败保留状态、预算计数先落盘，不虚报完成',async()=>{const f=fixture(async()=>{throw Error('不可用');});await f.runner.run();assert.equal(f.store.setting('report').state,'partial');assert.equal(f.store.setting('budget').calls,1);assert.equal(f.store.setting('completedWeek'),null);f.store.close();});
test('超长中文消息分片完整且单批不超过24000',async()=>{let all=[];async function* input(){yield {seq:1,role:'user',text:'甲'.repeat(60000)}}for await(const b of splitMessages(input())){assert.ok(JSON.stringify(b).length<=24000);all.push(...b)}assert.equal(all.map(x=>x.text).join(''),'甲'.repeat(60000));});
test('伪造引用拒绝；assistant话不能成为规则来源',()=>{assert.throws(()=>validateExtraction({items:[{...answer.items[0],sources:[{seq:9,quote:'伪造'}]}]},messages));assert.throws(()=>validateExtraction({items:[{...answer.items[0],kind:'rule'}]},messages.map(x=>({...x,role:'assistant'}))));});
test('周日20点按北京时间计算，不受主机时区影响',()=>{assert.equal(weekKey(Date.parse('2026-11-08T11:59:00Z')),'2026-11-01');assert.equal(weekKey(Date.parse('2026-11-08T12:00:00Z')),'2026-11-08');});
test('会话适配只读取user/assistant文本，过滤工具与影子事件',async()=>{const events=[{seq:1,type:'user/message',data:{content:[{type:'text',text:'正文'},{type:'image',url:'secret'}]}},{seq:2,type:'tool/result',data:{message:{content:[{type:'text',text:'不应读取'}]}}}];const ctx={sessionQuery:{listSessions:async()=>[{header:{id:'cold'}}],listEvents:async()=>events.map(x=>({...x,data:undefined,surface:'current'})),readEvent:async({seq})=>({target:events.find(x=>x.seq===seq)})}};const source=createSessionSource(ctx),d=await source.describe('cold');let result=[];for await(const m of source.messages('cold',d))result.push(m);assert.equal(result.length,1);assert.equal(result[0].text,'正文');});
test('追加消息不使旧来源失效，也不重跑已完成批次',async()=>{const f=fixture();await f.runner.run();const before=f.store.list(f.store.binding('cold'))[0];f.store.setting('source-meta:cold',[{seq:1}]);f.runner.source.describe=async()=>({version:'new',records:[{seq:1},{seq:2}]});f.runner.source.current=async()=>'new';assert.equal(await f.runner.fresh('cold'),true);assert.equal(f.store.list(f.store.binding('cold'))[0].state,before.state);f.store.close();});
test('周增量仅发送新增消息，不把上周末批再次送模型',async()=>{const sent=[];const f=fixture(async r=>{sent.push(r.batch);return {items:[]}});await f.runner.run();f.runner.source.describe=async()=>({version:'2',records:[{seq:1},{seq:2}]});f.runner.source.current=async()=>'2';f.runner.source.messages=async function*(){yield* messages;yield {seq:2,role:'user',text:'新增回复',offset:0}};await f.runner.run();assert.equal(sent.length,2);assert.deepEqual(sent[1].map(x=>x.seq),[2]);f.store.close();});
test('压缩checkpoint不能当用户原话，压缩遮蔽的真实历史仍可整理',async()=>{const events=[{seq:1,type:'user/message',surface:'shadowed',data:{content:[{type:'text',text:'律师原话'}]}},{seq:2,type:'user/message',surface:'current',data:{source:{kind:'compact-checkpoint'},content:[{type:'text',text:'模型压缩摘要'}]}}];const ctx={sessionQuery:{listSessions:async()=>[{header:{id:'chat'}}],listEvents:async()=>events.map(({data,...r})=>r),readEvent:async({seq})=>({target:events.find(e=>e.seq===seq)}),traceEvent:async()=>({replacementChain:[2]})}};const source=createSessionSource(ctx),d=await source.describe('chat');let result=[];for await(const m of source.messages('chat',d))result.push(m);assert.equal(result[0].text,'律师原话');assert.ok(!result.some(m=>m.text==='模型压缩摘要'&&m.role==='user'));});
test('达到调用上限后保留批次进度，手动重试不超支',async()=>{let calls=0;const f=fixture(async()=>{calls++;return {items:[]}});f.store.setting('settings',{enabled:true,maxCalls:1,summaryMode:'model'});f.runner.source.messages=async function*(){yield {seq:1,role:'user',text:'甲'.repeat(60000),offset:0}};await f.runner.run();assert.equal(f.store.setting('report').state,'budget');await f.runner.run();assert.equal(calls,1);assert.ok(f.store.setting('source-progress:cold').offset>0);f.store.close();});

test('默认本机摘录不调用模型，自动独立归属且保留原话',async()=>{let calls=0;const f=fixture(async()=>{calls++;throw Error('不应调用模型')});f.store.setting('settings',{});await f.runner.run();assert.equal(calls,0);assert.notEqual(f.store.binding('cold'),'inbox');assert.equal(f.store.list('inbox').length,0);assert.ok(f.store.list(f.store.binding('cold'))[0].content.includes('请核对付款条件'));f.store.close();});

test('a derived paraphrase keeps private source grants on capture, migration, rebind, lookup and backup',async()=>{
  const {mkdtempSync,mkdirSync,rmSync}=await import('node:fs'),{tmpdir}=await import('node:os');
  const {join}=await import('node:path'),{DatabaseSync}=await import('node:sqlite');
  const workspace=mkdtempSync(join(tmpdir(),'qx-note-acl-')),dir=join(workspace,'knowledge','.qx-materials');mkdirSync(dir,{recursive:true});
  const library=new DatabaseSync(join(dir,'index.sqlite')),store=new KnowledgeStore(':memory:',workspace);
  const doc='82797e8d-c8d8-499e-9ae4-c12feadcd194',phrase='甲方保密段落数值十五';
  const project=store.ensureSession('chat'),other=store.project({title:'其他合成案件'}).id;
  library.exec('CREATE TABLE kb_access(document_id TEXT,project TEXT)');
  library.exec('CREATE TABLE kb_documents(id TEXT PRIMARY KEY,archived INTEGER NOT NULL)');
  library.prepare('INSERT INTO kb_documents VALUES(?,0)').run(doc);
  library.prepare('INSERT INTO kb_access VALUES(?,?)').run(doc,project);
  const linked={kind:'summary',title:'数值摘要',content:phrase,sources:[{seq:5,quote:'十五'}]};
  try{
    store.source('chat','v1');
    const [old]=store.upsertBatch('chat','v1','old',[linked]);
    const source={current:async()=> 'v1',list:async()=>[{id:'chat'}],describe:async()=>({version:'v1',records:[{seq:5}]}),
      libraryDocuments:async()=>new Map([[5,new Set([doc])]]),
      messages:async function*(){yield {seq:5,role:'assistant',text:phrase,offset:0}}};
    const runner=new KnowledgeRunner({source,store});
    await runner.fresh('chat');assert.deepEqual(store.entry(old,project).sources[0].documents,[doc]);
    store.review(old,{revision:1,action:'share',shared:true,project});
    assert.equal(store.search(other,'十五',8,{history:true}).length,0);
    await runner.run();assert.equal(store.search(project,'十五').length,2);
    store.resource(project,{document:doc,title:'合成私有范本'});
    library.prepare('UPDATE kb_documents SET archived=1 WHERE id=?').run(doc);
    assert.equal(store.search(project,'十五').length,0);
    assert.ok(!store.context(project,'十五').includes(phrase));
    assert.throws(()=>store.entry(old,project));
    assert.deepEqual(store.resources(project),[]);
    assert.ok(JSON.stringify(store.export()).includes(phrase));
    assert.ok(JSON.stringify(store.exportPage()).includes(phrase));
    assert.equal(store.exportPage().resources[0].document,doc);
    library.prepare('UPDATE kb_documents SET archived=0 WHERE id=?').run(doc);
    assert.equal(store.entry(old,project).content,phrase);
    assert.equal(store.search(project,'十五').length,2);
    assert.equal(store.resources(project).length,1);
    store.bind('chat',other);assert.equal(store.list(other).length,0);
    assert.throws(()=>store.entry(old,other));assert.throws(()=>store.history(old,other));
    assert.ok(!store.context(other,'十五').includes(phrase));assert.ok(!JSON.stringify(store.exportPage()).includes(phrase));
    assert.equal(store.db.prepare('SELECT content FROM entries WHERE id=?').get(old).content,phrase);
    library.prepare('INSERT INTO kb_access VALUES(?,?)').run(doc,other);
    assert.equal(store.search(other,'十五').length,2);assert.equal(store.entry(old,other).content,phrase);
    for(let n=0;n<50;n++)store.resource(other,{document:'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),title:'无权访问的旧索引'});
    store.resource(other,{document:doc,title:'可读资料'});
    assert.deepEqual(store.resources(other).map(r=>r.document),[doc]);
    assert.deepEqual(store.resources(other,1),[]);
  }finally{store.close();library.close();rmSync(workspace,{recursive:true,force:true});}
});

test('an empty segmented query is not a SQL expression or a request for all summaries',()=>{
  const store=new KnowledgeStore(':memory:');
  try{
    const project=store.ensureSession('punctuation');
    assert.deepEqual(store.search(project,'，。；、!?'),[]);
  }finally{store.close();}
});
