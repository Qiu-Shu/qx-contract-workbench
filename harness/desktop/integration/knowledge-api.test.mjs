import test from 'node:test';import assert from 'node:assert/strict';import {KnowledgeStore} from './knowledge-store.mjs';import {installKnowledge} from './knowledge-api.mjs';

test('step-specific knowledge guidance follows the visible tools of the calling agent',()=>{
  const f=fixture(), agent={session:{id:'chat'}};
  try{
    const writer='mcp__qx_materials__generate_document_from_template', read='mcp__qx_legal__read_case_material';
    let names=new Set([writer,read]);
    f.ctx.tools.get=(name,scope,step)=>{assert.equal(scope,agent);return (step?.tools??names).has(name);};
    const prompt=toolSet=>f.ctx.prompt.text({agent,toolSet});
    for(const surface of [undefined,{tools:new Set([writer,read])}]){
      const before=prompt(surface);
      assert.doesNotMatch(before,/knowledge_start|list_knowledge|search_knowledge/);
      assert.match(before,/当前案件/);
    }
    names=new Set([writer]);
    const ready=prompt();
    assert.match(ready,/本步直接调用 mcp__qx_materials__generate_document_from_template/);
    assert.doesNotMatch(ready,/knowledge_start|list_knowledge|search_knowledge/);
    assert.match(prompt({tools:new Set(['knowledge_start'])}),/先调用 knowledge_start/);
    names.clear();
    assert.doesNotMatch(prompt(),/knowledge_start|generate_document_from_template/);
  }finally{f.close();}
});

test('the server keeps the original identity and project of a stored answer check',()=>{
  const f=fixture();
  try{
    const load=f.hooks.get('qx/knowledge/load-answer-check'),save=f.hooks.get('qx/knowledge/save-answer-check');
    const key={session:'chat',messageSeq:12};
    const row={...key,turn:1,answer:'saved',project:'case-a',matched:[],missing:[]};
    assert.equal(load(key),null);save(row);assert.deepEqual(load(key),row);
    save({...row,missing:[{reason:'已失效'}]});assert.equal(load(key).project,'case-a');
    for(const patch of [{project:'case-b'},{turn:2},{answer:'other'}])assert.throws(()=>save({...row,...patch}),/固定/);
    assert.equal(load({...key,session:'another'}),null);assert.equal(load({...key,messageSeq:13}),null);
    assert.throws(()=>load({...key,messageSeq:1.5}));
  }finally{f.close();}
});

test('related-law reads use their fixed coverage and preserve continuation context, receipts and unknown fields',async()=>{
  const {admitKnowledgeResult}=await import('./knowledge-budget.mjs');
  const {unpackKnowledgeResult}=await import('./knowledge-memory.mjs');
  const next={generation_id:'g',record_id:'b',fragment_id:'f',offset:46,conduct_date:'2024-03-01',
    query_date:'2026-11-30',region:'全国',procedure_stage:'审查起诉'};
  const coverage={start:21,end:46,fragment_start:0,fragment_end:99,next};
  const quality={official_comparison:{official_snapshot_sha256:'a'.repeat(64),official_evidence:[{official_position:'x'}]}};
  const budget={used:0}, digest=quality.official_comparison.official_snapshot_sha256;
  for(const fields of [{quality:{relations:[{official_snapshot_sha256:digest}]},related_reads:[{locator:next}]},{quality}]){
    const receipt={kind:'law',quality:fields.quality,coverage,native_ref:{title:'法条',quote:'原句'}};
    const row={state:'read',title:'法条',...fields,coverage,receipt,extra:'保留'};
    const before=structuredClone(row);
    const content=[{type:'text',text:JSON.stringify(row)}];
    const value={content,structuredContent:row}, decision=admitKnowledgeResult(budget,'mcp__qx_knowledge__read_law',{content,value},{kind:'accept'});
    const compact=decision.value.structuredContent;
    assert.equal(compact.coverage,undefined);assert.equal(compact.coverage_path,'receipt.coverage');
    assert.equal(compact.title,undefined);
    assert.deepEqual(compact.receipt,before.receipt);assert.equal(compact.extra,'保留');assert.deepEqual(row,before);
    assert.deepEqual(unpackKnowledgeResult({content:decision.value.content}).coverage,coverage);
    assert.equal(unpackKnowledgeResult({content:decision.value.content}).title,before.title);
  }
});

test('only a second conduct date at the same admitted law locator is bound within the turn',async()=>{
  const {admitKnowledgeResult}=await import('./knowledge-budget.mjs');
  const a='2024-02-12',b='2024-03-12',c='2024-04-12',name='mcp__qx_knowledge__search_law';
  const row=(date,options={})=>{
    const {record='r',fragment='f',generation='g',offset=0}=options;
    const point={generation_id:generation,record_id:record,fragment_id:fragment,offset,...date&&{conduct_date:date}};
    return {state:'ready',generation_id:generation,context:{conduct_date:date},matches:[{locator:point,
      continuation_locator:{...point,fragment_id:'next-'+fragment}}]};
  };
  const deliver=(budget,data,options={})=>{
    const content=[{type:'text',text:JSON.stringify(data)}],value={content,structuredContent:data};
    const projected=admitKnowledgeResult(budget,name,{content,value,...options},{kind:'accept'}).value;
    assert.deepEqual(JSON.parse(projected.content[0].text),projected.structuredContent);
    return projected.structuredContent.matches[0];
  };
  const turn={used:0};
  const first=row(a);
  assert.deepEqual(deliver(turn,first),first.matches[0]);
  for(const [date,expected] of [[b,true],[a,undefined],[b,true],[c,true],[null,undefined]]) {
    const data=row(date), before=structuredClone(data), hit=deliver(turn,data);
    assert.equal(hit.locator.bind_context,expected);
    assert.equal(hit.continuation_locator.bind_context,expected);
    assert.deepEqual(data,before);
  }
  for(const options of [{record:'r2'},{generation:'g2'},{fragment:'other'},{offset:10}])
    assert.equal(deliver(turn,row(b,options)).locator.bind_context,undefined);
  const reverse={used:0};
  assert.equal(deliver(reverse,row(null)).locator.bind_context,undefined);
  assert.equal(deliver(reverse,row(b)).locator.bind_context,undefined);
  assert.equal(deliver(reverse,row(a)).locator.bind_context,true);
  const invalid={used:0}, stale=row(a);
  stale.context.conduct_date=b;
  deliver(invalid,stale);
  deliver(invalid,{...row(a),state:'timeout'});
  deliver(invalid,row(a),{isError:true});
  const large={used:13000};
  assert.equal(deliver(large,{...row(a),extra:'x'.repeat(8500)}).locator.bind_context,undefined);
  assert.ok(large.searchBytes>8192&&large.used>16384);
  assert.equal(deliver(large,row(b)).locator.bind_context,true);
  admitKnowledgeResult(invalid,name,{content:[{type:'text',text:'legacy'}]},{kind:'accept'});
  assert.equal(deliver(invalid,row(b)).locator.bind_context,undefined);
  const mismatch=row(a);
  mismatch.matches[0].locator.generation_id='another';
  assert.equal(deliver(invalid,mismatch).locator.bind_context,undefined);
});

test('only remove exact public citation copies with a usable excerpt marker and keep ambiguous or clipped lines',async()=>{
  const {admitKnowledgeResult}=await import('./knowledge-budget.mjs');
  const label='LAW:'+'b'.repeat(64),marker='【摘录:aaaaaaaaaaaa】',text='第一条 合成原句。';
  const row={state:'read',citation_label:label,citation_line:'「'+text+'」 '+label,excerpt_request:marker,
    receipt:{kind:'law',scope:'public_law',receipt_sha256:'a'.repeat(64),native_ref:{quote:text,citation_id:label.slice(4)}},extra:'保留'};
  const project=(body,brief=true)=>{
    const content=[{type:'text',text:JSON.stringify(body)}],value={content,structuredContent:body},budget={used:0};
    const out=admitKnowledgeResult(budget,'mcp__qx_knowledge__read_law',{content,value},{kind:'accept'},brief).value;
    const result=JSON.parse(out.content[0].text);
    assert.deepEqual(result,out.structuredContent);assert.deepEqual(result.receipt,body.receipt);
    assert.equal(result.extra,'保留');assert.ok(budget.used>=Buffer.byteLength(out.content[0].text));
    return result;
  };
  assert.equal(project(row).citation_line,undefined);
  assert.equal(project(row,false).citation_line,row.citation_line);
  for(const change of [{excerpt_request:null},{excerpt_request:'【摘录:bbbbbbbbbbbb】'},{citation_label:'LAW:bad'},
    {receipt:{...row.receipt,scope:'other'}},{citation_line:'「另一句话」 '+label}]){
    const input={...row,...change};assert.deepEqual(project(input),input);
  }
  const partial={...row,receipt:{...row.receipt,native_ref:{...row.receipt.native_ref,quote:'前文\n'+text}},
    citation_lines:[row.citation_line]};
  delete partial.citation_line;assert.deepEqual(project(partial),partial);
});

test('law tools count flat and structured projections, retaining large results and verifying mirrors',async()=>{
  const {admitKnowledgeResult}=await import('./knowledge-budget.mjs');
  const ref='LAW:'+'a'.repeat(64),quality={missing_attachment_count:3,notes:'质'.repeat(330)};
  const coverage={start:1,end:8,next:{offset:8}};
  const row={state:'read',citation_label:ref,quality,coverage,citation_line:'「原句」 '+ref,
    receipt:{kind:'law',native_ref:{citation_id:ref.slice(4),quote:'原句'},quality,coverage,receipt_sha256:'unchanged'}};
  const name='mcp__qx_knowledge__read_law',blocks=v=>[{type:'text',text:JSON.stringify(v,null,2)}];
  const invoke=(value,content=blocks(row),start=20000)=>{
    const budget={used:start};return {decision:admitKnowledgeResult(budget,name,{content,value},{kind:'accept'}),budget};
  };
  for(const value of [row,{content:blocks(row)},{content:blocks(row),structuredContent:row}]){
    const {decision,budget}=invoke(value);
    const actual=decision.value.content?JSON.parse(decision.value.content[0].text):decision.value;
    assert.equal(actual.quality,undefined);assert.equal(actual.quality_path,'receipt.quality');
    assert.deepEqual(actual.receipt,row.receipt);assert.deepEqual(actual.coverage.next,{offset:8});
    assert.equal(actual.citation_line,row.citation_line);assert.equal(row.quality,quality);
    if(value.structuredContent)assert.deepEqual(decision.value.structuredContent,actual);
    assert.ok(budget.used>20000);
  }
  for(const field of ['quality','coverage']){
    const conflict={...row,[field]:{...row[field],changed:true}};
    assert.throws(()=>invoke(conflict,blocks(conflict),0),/不一致/);
  }
  assert.throws(()=>invoke({content:blocks(row),structuredContent:{...row,citation_label:'other'}}),/不一致/);
  const huge={...row,unknown:'x'.repeat(18000)};
  const expanded=invoke(huge,blocks(huge),0);
  assert.equal(expanded.decision.value.unknown,huge.unknown);assert.deepEqual(expanded.decision.value.receipt,row.receipt);
  assert.ok(expanded.budget.used>18000);
  const mixed=[...blocks(row),{type:'text',text:'x'.repeat(18000)}];
  for(const value of [{content:blocks(row),other:'x'.repeat(18000)},{content:mixed}]){
    const {decision,budget}=invoke(value,value.content,0);
    assert.deepEqual(decision,{kind:'accept'},'unrecognised envelopes retain the original content and value');
    assert.equal(budget.used,Buffer.byteLength(JSON.stringify(value)));
  }
  const f=fixture();
  try{
    const exec={name,agent:{session:{id:'chat'}}};
    const decision=await f.hooks.get('tools/post-execute')(exec,{value:{content:blocks(row)},content:blocks(row)},async()=>({kind:'accept'}));
    assert.equal(decision.kind,'accept');
    assert.deepEqual(JSON.parse(decision.value.content[0].text).receipt,row.receipt);
    const large=await f.hooks.get('tools/post-execute')(exec,{value:huge,content:blocks(huge)},async()=>({kind:'accept'}));
    assert.equal(large.kind,'accept');assert.equal(large.value.unknown,huge.unknown);assert.deepEqual(large.value.receipt,row.receipt);
  }finally{f.close();}
});

function fixture(options={}){const routes=new Map(),tools=new Map(),services=new Map(),hooks=new Map(),effects=[],s=new KnowledgeStore(':memory:');const ctx={on:(name,handler)=>hooks.set(name,handler),provide:(name,value)=>services.set(name,value),connection:{fetch:{register:r=>routes.set(r.path,r)}},systemPrompt:{context:r=>{ctx.prompt=r;return()=>{};}},tools:{register:r=>tools.set(r.name,r),get:name=>tools.get(name)},effect:f=>{effects.push(f());},sessions:{get:()=>({id:'chat'})}};const source={list:async()=>[{id:'chat'},...s.origins().filter(row=>!row.deleted&&row.session!=='chat').map(row=>({id:row.session}))],describe:async()=>({version:'v1',records:[]}),current:async()=>'v1',read:async()=>({text:'有限原文'}),messages:async function*(){}};s.setting('settings',{enabled:false});const handle=installKnowledge(ctx,{store:s,source,model:async()=>({items:[]}),schedule:false,...options});return {ctx,s,routes,tools,services,hooks,source,runner:handle.runner,close:()=>{for(const d of effects)d?.();handle.dispose();}};}
test('界面修改必须是同源可信提交，模型检索不能自选项目',async()=>{const f=fixture();const route=f.routes.get('/api/qx-layered/project');let r=await route.fetch(new Request('http://localhost/api/qx-layered/project',{method:'POST',body:'{}'}));assert.equal(r.status,403);r=await route.fetch(new Request('http://localhost/api/qx-layered/project',{method:'POST',headers:{'x-qx-layered':'1','content-type':'application/json'},body:JSON.stringify({title:'项目'})}));assert.equal(r.status,200);const search=f.tools.get('knowledge_recall');assert.ok(!search.parameters.project);f.close();});
test('未命中来源不能直接通过模型读原文；普通对话自动取得独立项目',async()=>{const f=fixture();const result=await f.tools.get('knowledge_read').execute({entryId:'unknown'}, {agent:{session:{id:'chat'}}});assert.match(result,/未绑定项目|先检索/);const c=await f.ctx.prompt.text({agent:{session:{id:'chat'}}});assert.match(c,/当前项目索引/);assert.ok(f.s.binding('chat').startsWith('task-'));f.close();});
test('追溯入口只允许指定条目的来源，拒绝伪造seq',async()=>{const f=fixture(),p=f.s.project({title:'项目'});f.s.bind('chat',p.id);f.s.source('chat','v1');f.s.upsertBatch('chat','v1','b',[{kind:'summary',title:'摘要',content:'内容',sources:[{seq:1,quote:'原文'}]}]);const e=f.s.list(p.id)[0];const request=new Request('http://localhost/api/qx-layered/trace',{method:'POST',headers:{'x-qx-layered':'1','content-type':'application/json'},body:JSON.stringify({project:p.id,entryId:e.id,seq:99})});const r=await f.routes.get('/api/qx-layered/trace').fetch(request);assert.equal(r.status,403);f.close();});
test('Harness动态上下文必须同步返回字符串，初始化读取由受限工具完成',()=>{const f=fixture();const p=f.s.project({title:'项目'});f.s.bind('chat',p.id);const value=f.ctx.prompt.text({agent:{session:{id:'chat'}}});assert.equal(typeof value,'string');assert.match(value,/knowledge_start/);assert.ok(f.tools.has('knowledge_start'));f.close();});
test('Harness内部重写URL后仍按原Host校验同源',async()=>{const f=fixture();const route=f.routes.get('/api/qx-layered/project');const req=origin=>new Request('http://dsh.internal/api/qx-layered/project',{method:'POST',headers:{host:'127.0.0.1:3080',origin,'x-qx-layered':'1','content-type':'application/json'},body:JSON.stringify({title:'项目'})});assert.equal((await route.fetch(req('http://127.0.0.1:3080'))).status,200);assert.equal((await route.fetch(req('http://dsh.internal'))).status,403);f.close();});
test('来源移项重新整理后旧项目仍不能追溯',async()=>{const f=fixture(),p=f.s.project({title:'旧项目'}),q=f.s.project({title:'新项目'});f.s.bind('chat',p.id);f.s.source('chat','v1');f.s.upsertBatch('chat','v1','b',[{kind:'summary',title:'摘要',content:'内容',sources:[{seq:1,quote:'原文'}]}]);const e=f.s.list(p.id)[0];f.s.bind('chat',q.id);f.s.source('chat','v1');const r=await f.routes.get('/api/qx-layered/trace').fetch(new Request('http://localhost/api/qx-layered/trace',{method:'POST',headers:{'x-qx-layered':'1','content-type':'application/json'},body:JSON.stringify({project:p.id,entryId:e.id,seq:1})}));assert.equal(r.status,404);f.close();});
test('同轮检索后撤销全局授权，后续读取立即拒绝',async()=>{const f=fixture(),p=f.s.project({title:'源项目'}),q=f.s.project({title:'任务项目'});f.s.bind('chat',q.id);f.s.source('source','v1');f.s.bind('source',p.id);f.s.source('source','v1');f.s.upsertBatch('source','v1','b',[{kind:'rule',title:'付款原则',content:'核对付款条件',sources:[{seq:1,quote:'原文'}]}]);let r=f.s.list(p.id)[0];r=f.s.review(r.id,{action:'global',revision:r.revision,shared:true});const exec={agent:{session:{id:'chat'}}};await f.tools.get('knowledge_recall').execute({query:'付款'},exec);f.s.review(r.id,{action:'global',revision:r.revision,shared:false});assert.match(await f.tools.get('knowledge_read').execute({entryId:r.id},exec),/不在可读取范围/);f.close();});
test('读取过程中移项必须丢弃原文且不能授予追溯权限',async()=>{const f=fixture(),p=f.s.project({title:'旧'}),q=f.s.project({title:'新'});f.s.bind('chat',p.id);f.s.source('chat','v1');f.s.upsertBatch('chat','v1','b',[{kind:'summary',title:'摘要',content:'内容',sources:[{seq:1,quote:'原文'}]}]);const e=f.s.list(p.id)[0];f.source.read=async()=>{f.s.bind('chat',q.id);f.s.source('chat','v1');return {text:'不应返回'};};const response=await f.routes.get('/api/qx-layered/trace').fetch(new Request('http://localhost/api/qx-layered/trace',{method:'POST',headers:{'x-qx-layered':'1','content-type':'application/json'},body:JSON.stringify({project:p.id,entryId:e.id,seq:1,grantSession:'chat'})}));assert.equal(response.status,404);assert.ok(!(await response.text()).includes('不应返回'));f.close();});

test('内容服务复用已有知识库且仅绑定固定专用会话，不改写其他项目或原资料索引',()=>{
  const f=fixture(),privateProject=f.s.project({title:'客户项目',description:'律师手工说明'});
  f.s.bind('private-session',privateProject.id);f.s.resource(privateProject.id,{document:'private-document',title:'客户原件'});
  const service=f.services.get('qxKnowledge');assert.equal(typeof service.ensureContentProject,'function');
  assert.throws(()=>service.ensureContentProject('private-session'),/专用会话/);
  const binding=service.ensureContentProject('qx-content-watch');assert.equal(binding.session,'qx-content-watch');assert.equal(binding.project,'lawyer-content');
  assert.equal(f.s.getProject('lawyer-content').title,'律师内容运营');
  f.s.project({id:'lawyer-content',title:'律师内容运营',description:'已编辑的内容说明'});
  service.ensureContentProject('qx-content-watch');
  assert.equal(f.s.projects().filter(p=>p.id==='lawyer-content').length,1);
  assert.equal(f.s.getProject('lawyer-content').description,'已编辑的内容说明');
  assert.equal(f.s.binding('private-session'),privateProject.id);
  assert.deepEqual(f.s.getProject(privateProject.id),privateProject);assert.equal(f.s.resources(privateProject.id)[0].document,'private-document');
  f.close();assert.throws(()=>service.ensureContentProject('qx-content-watch'),/已停止/);
});

test('内容会话知识上下文只回读本项目已确认偏好，不携入跨项目经验、原件或外部摘要',async()=>{
  const f=fixture();f.services.get('qxKnowledge').ensureContentProject('qx-content-watch');
  const privateProject=f.s.project({title:'私有案件'});f.s.bind('private-session',privateProject.id);f.s.source('private-session','v1');
  f.s.upsertBatch('private-session','v1','private',[{kind:'rule',title:'表达私有原则',content:'不应泄漏的案件观点',sources:[{seq:1,quote:'客户原文'}]}]);
  let other=f.s.list(privateProject.id)[0];other=f.s.review(other.id,{action:'global',revision:other.revision,shared:true});
  f.s.upsertBatch('private-session','v1','more-private',Array.from({length:10},(_,index)=>({kind:'rule',title:'表达偏好表达短句 '+index,content:'表达使用短句的跨项目私有原则',sources:[{seq:1,quote:'客户原文'}]})));
  for(const row of f.s.list(privateProject.id).filter(e=>e.state==='pending'))f.s.review(row.id,{action:'global',revision:row.revision,shared:true});
  f.s.source('qx-content-watch','v1');f.s.upsertBatch('qx-content-watch','v1','content',[
    {kind:'preference',title:'表达偏好',content:'表达使用短句',sources:[{seq:1,quote:'短句'}]},
    {kind:'summary',title:'表达外部观点',content:'不应当成偏好的外部摘要',sources:[{seq:2,quote:'帖子'}]},
    {kind:'rule',title:'表达候选',content:'未确认的候选原则',sources:[{seq:3,quote:'候选'}]},
  ]);
  let own=f.s.list('lawyer-content').find(e=>e.kind==='preference');own=f.s.review(own.id,{action:'confirm',revision:own.revision});
  f.s.resource('lawyer-content',{document:'linked-document',title:'不应自动加载的关联原件'});
  const exec={agent:{session:{id:'qx-content-watch'}}},context=f.ctx.prompt.text(exec);
  assert.match(context,/专用会话/);assert.match(context,/不要求调用知识工具/);
  assert.ok(!f.s.search('lawyer-content','表达 短句',8,{history:true}).some(e=>e.id===own.id));
  const start=await f.tools.get('knowledge_start').execute({query:'表达 短句'},exec);
  const started=JSON.parse(JSON.parse(start).memory);assert.deepEqual(started.layer1.map(e=>e.id),[own.id]);assert.equal(started.layer2.length,0);assert.ok(!start.includes('表达使用短句'));assert.match(await f.tools.get('knowledge_read').execute({entryId:own.id},exec),/表达使用短句/);
  for(const absent of ['不应泄漏','不应当成偏好','未确认的候选','不应自动加载'])assert.ok(!start.includes(absent),absent);
  const found=JSON.parse(await f.tools.get('knowledge_recall').execute({query:'表达 短句'},exec));assert.deepEqual(found.map(e=>e.id),[own.id]);
  assert.match(await f.tools.get('knowledge_read').execute({entryId:other.id},exec),/先检索/);
  assert.match(await f.tools.get('knowledge_read').execute({entryId:own.id,source:true},exec),/仅可读取本项目已确认/);
  f.close();
});

test('绑定接口拒绝把内容专用会话移到客户项目，普通会话仍可正常绑定',async()=>{
  const f=fixture();try{
    f.services.get('qxKnowledge').ensureContentProject('qx-content-watch');
    const p=f.s.project({title:'客户项目'});f.source.list=async()=>[{id:'chat'},{id:'qx-content-watch'}];
    const bind=(session,project)=>f.routes.get('/api/qx-layered/bind').fetch(new Request('http://localhost/api/qx-layered/bind',{method:'POST',headers:{'x-qx-layered':'1','content-type':'application/json'},body:JSON.stringify({session,project,expectedProject:f.s.bindingInfo(session).project,revision:f.s.bindingInfo(session).revision})}));
    const rejected=await bind('qx-content-watch',p.id);assert.equal(rejected.status,403);assert.match(await rejected.text(),/专用会话/);
    assert.equal(f.s.binding('qx-content-watch'),'lawyer-content');
    assert.equal((await bind('qx-content-watch','lawyer-content')).status,200);
    assert.equal((await bind('chat',p.id)).status,200);assert.equal(f.s.binding('chat'),p.id);
  }finally{f.close();}
});

test('底层恢复或直接改错绑定时内容会话停止知识读取，不暴露客户项目索引',async()=>{
  const f=fixture();try{
    f.services.get('qxKnowledge').ensureContentProject('qx-content-watch');
    const p=f.s.project({title:'绝不能带入内容会话的客户项目',description:'客户保密项目说明'});
    f.s.bind('private-session',p.id);f.s.source('private-session','v1');
    f.s.upsertBatch('private-session','v1','private-summary',[{kind:'summary',title:'付款争议',content:'绝不能带入内容会话的客户正文',sources:[{seq:1,quote:'客户原文'}]}]);
    const entry=f.s.list(p.id)[0];f.s.bind('qx-content-watch',p.id);
    let described=0;f.source.describe=async()=>{described++;return {version:'v1',records:[]};};
    const exec={agent:{session:{id:'qx-content-watch'}}},context=f.ctx.prompt.text(exec);
    assert.match(context,/绑定异常/);assert.ok(!context.includes(p.id));assert.ok(!context.includes(p.title));assert.ok(!context.includes(p.description));
    for(const [name,args] of [['knowledge_start',{query:'付款'}],['knowledge_recall',{query:'付款'}],['knowledge_read',{entryId:entry.id}]]){
      const result=await f.tools.get(name).execute(args,exec);assert.match(result,/绑定异常/);assert.ok(!result.includes(entry.content));
    }
    assert.equal(described,0);
    f.s.bind('chat',p.id);const normal=await f.tools.get('knowledge_recall').execute({query:'付款'},{agent:{session:{id:'chat'}}});assert.match(normal,/客户正文/);
    f.services.get('qxKnowledge').ensureContentProject('qx-content-watch');assert.equal(f.s.binding('qx-content-watch'),'lawyer-content');
    assert.match(f.ctx.prompt.text(exec),/律师内容运营/);
  }finally{f.close();}
});


test('内容固定项目不可撤销，普通会话归属仍可撤销',async()=>{
  const f=fixture();try{
    f.services.get('qxKnowledge').ensureContentProject('qx-content-watch');f.source.list=async()=>[{id:'chat'},{id:'qx-content-watch'}];
    const undo=session=>f.routes.get('/api/qx-layered/undo-bind').fetch(new Request('http://localhost/api/qx-layered/undo-bind',{method:'POST',headers:{'x-qx-layered':'1','content-type':'application/json'},body:JSON.stringify({session,revision:f.s.bindingInfo(session).revision})}));
    assert.equal((await undo('qx-content-watch')).status,403);assert.equal(f.s.binding('qx-content-watch'),'lawyer-content');
    const p=f.s.project({title:'普通项目'});f.s.bind('chat',p.id);assert.equal((await undo('chat')).status,200);assert.equal(f.s.binding('chat'),'inbox');
  }finally{f.close();}
});

test('内容工具不读取附件或案件记忆，直接私有资料结果不会进入模型上下文',async()=>{
  let caseReads=0;const f=fixture({caseMemory:async()=>{caseReads++;return {items:[]};}});try{
    f.services.get('qxKnowledge').ensureContentProject('qx-content-watch');
    let materials=0;f.s.materials=()=>{materials++;return [{id:'attachment-private',title:'不得读取的附件'}];};f.source.materials=async()=>{materials++;return [];};
    const exec={agent:{session:{id:'qx-content-watch'}}};
    for(const name of ['knowledge_start','knowledge_recall']){const result=await f.tools.get(name).execute({query:'偏好'},exec);assert.ok(!result.includes('不得读取'));assert.ok(!JSON.parse(result).error);}
    for(const entryId of ['attachment-private','memory-private'])assert.match(await f.tools.get('knowledge_read').execute({entryId},exec),/先检索|仅可读取/);
    assert.equal(caseReads,0);assert.equal(materials,0);
    const post=f.hooks.get('tools/post-execute');
    for(const name of ['mcp__qx_knowledge__list_knowledge','mcp__qx_knowledge__search_knowledge','mcp__qx_knowledge__read_knowledge','mcp__qx_knowledge__read_knowledge_citation','mcp__qx_case_memory__list_case_memories','mcp__qx_case_memory__recall_case_memory','mcp__qx_case_memory__read_case_memory']){
      const result=await post({...exec,name},{content:[{type:'text',text:'不可泄露私有正文'}]},async()=>({kind:'accept'}));
      assert.equal(result.kind,'block');assert.ok(!JSON.stringify(result).includes('不可泄露私有正文'));
    }
    for(const tool of ['search_law','read_law','search_precedent','read_precedent']){
      const result=await post({...exec,name:'mcp__qx_knowledge__'+tool},{content:[{type:'text',text:'公开法库的结果'}]},async()=>({kind:'accept'}));
      assert.equal(result.kind,'accept',tool);
    }
    assert.match(f.ctx.prompt.text(exec),/mcp__qx_knowledge__search_law.*mcp__qx_knowledge__read_law/);
  }finally{f.close();}
});

test('内容会话不自动关联新建案件，也不继承父会话案件',async()=>{
  let managed=0;const f=fixture({inheritFrom:()=> 'parent',caseMemoryManage:async()=>{managed++;return {};}});try{
    f.services.get('qxKnowledge').ensureContentProject('qx-content-watch');
    const parent=f.s.project({title:'父会话客户项目'});f.s.bind('parent',parent.id);f.source.list=async()=>[{id:'qx-content-watch'},{id:'parent'}];
    // Restore/legacy metadata must not turn a content session into automatic case scope.
    f.s.setting('automatic-scope:qx-content-watch','lawyer-content');
    const exec={agent:{session:{id:'qx-content-watch'}}};
    const resolved=await f.hooks.get('qx/knowledge/resolve-session')('qx-content-watch');assert.equal(resolved.project,'lawyer-content');assert.equal(await f.runner.ensureScope('qx-content-watch'),'lawyer-content');
    const created={id:'12345678-1234-1234-1234-123456789012',title:'新建客户案件'};
    const decision=await f.hooks.get('tools/post-execute')({...exec,name:'mcp__qx_legal__create_case'},{value:created,content:[]},async()=>({kind:'accept'}));
    assert.equal(decision.kind,'accept');assert.equal(f.s.binding('qx-content-watch'),'lawyer-content');assert.equal(managed,0);
  }finally{f.close();}
});

test('内容规则被撤回或读取期间归属变化时丢弃结果',async()=>{
  const f=fixture();try{
    f.services.get('qxKnowledge').ensureContentProject('qx-content-watch');f.s.source('qx-content-watch','v1');
    f.s.upsertBatch('qx-content-watch','v1','own',[{kind:'preference',title:'表达偏好',content:'内容必须守住范围',sources:[{seq:1,quote:'偏好'}]}]);
    let own=f.s.list('lawyer-content')[0];own=f.s.review(own.id,{action:'confirm',revision:own.revision});
    const exec={agent:{session:{id:'qx-content-watch'}}};await f.tools.get('knowledge_recall').execute({query:'表达'},exec);
    f.s.review(own.id,{action:'reject',revision:own.revision});assert.match(await f.tools.get('knowledge_read').execute({entryId:own.id},exec),/仅可读取|不在可读取范围/);
    own=f.s.entry(own.id,'lawyer-content');own=f.s.review(own.id,{action:'confirm',revision:own.revision});
    const p=f.s.project({title:'另一项目'});f.source.current=async()=>{f.s.bind('qx-content-watch',p.id);return 'v1';};
    const result=await f.tools.get('knowledge_read').execute({entryId:own.id},exec);assert.ok(JSON.parse(result).error);assert.ok(!result.includes('内容必须守住范围'));
  }finally{f.close();}
});

test('内容分层可在同轮累计读过16 KiB，每页受限且自动消息不重置去重记录',async()=>{
  const f=fixture();try{
    f.services.get('qxKnowledge').ensureContentProject('qx-content-watch');f.s.source('qx-content-watch','v1');
    f.s.upsertBatch('qx-content-watch','v1','rules',Array.from({length:8},(_,index)=>({kind:'preference',title:'表达偏好'+index,content:('汉字内容'+index).repeat(500),sources:[{seq:1,quote:'偏好'}]})));
    const rows=f.s.list('lawyer-content');for(const row of rows)f.s.review(row.id,{action:'confirm',revision:row.revision});
    let turn=1;f.source.userTurn=async()=>turn;const exec={agent:{session:{id:'qx-content-watch'}}};let bytes=0;
    for(const [name,limit] of [['knowledge_start',4096],['knowledge_recall',6144]]){const output=await f.tools.get(name).execute({query:'表达'},exec);assert.ok(!JSON.parse(output).error);const size=Buffer.byteLength(output);assert.ok(size<=limit);bytes+=size;}
    const read=row=>f.tools.get('knowledge_read').execute({entryId:row.id},exec);
    for(const row of rows){
      const output=await read(row);assert.ok(!JSON.parse(output).error);assert.ok(Buffer.byteLength(output)<=4096);bytes+=Buffer.byteLength(output);
    }
    assert.ok(bytes>16384);turn=null;
    assert.equal(JSON.parse(await read(rows[0])).alreadyReturned,true);
    turn=2;await f.tools.get('knowledge_recall').execute({query:'表达'},exec);
    assert.equal(typeof JSON.parse(await read(rows[0])).content,'string');
  }finally{f.close();}
});

test('comparison scope resolves existing references without model, upload or new case',async()=>{
 let models=0;const f=fixture({model:async()=>{models++;throw Error('unexpected model')}});
 f.source.materials=async()=>[{attachment:{name:'contract.docx'}}];
 f.source.materialPath=ref=>'/existing/'+ref.name;
 const project=f.s.project({id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',title:'Existing case'});
 f.s.bind('chat',project.id);const before=f.s.bindingInfo('chat');
 const hook=f.hooks.get('qx/knowledge/compare-scope');assert.equal(typeof hook,'function');
 const scope=await hook('chat');assert.deepEqual(scope.paths,['/existing/contract.docx']);
 assert.equal(scope.project,project.id);assert.equal(scope.revision,before.revision);assert.equal(models,0);
 assert.deepEqual(f.s.bindingInfo('chat'),before);f.close();
});

test('comparison scope excludes removed attachments, preserves current compaction sources, rejects concurrent edits',async()=>{
 const f=fixture();const hook=f.hooks.get('qx/knowledge/compare-scope');
 f.source.metadata=async()=>({version:'v1',records:[{seq:1},{seq:2}]});
 f.source.describe=async()=>({version:'v1',records:[{seq:2}]});
 f.source.materials=async(_session,description)=>description.records.map(row=>({attachment:{name:row.seq===1?'removed.docx':'compaction-preserved.docx'}}));
 f.source.materialPath=ref=>'/original/'+ref.name;
 const scope=await hook('chat');assert.deepEqual(scope.paths,['/original/compaction-preserved.docx']);
 f.source.current=async()=>'v2';await assert.rejects(()=>hook('chat'),/变化|更新/);f.close();
});
