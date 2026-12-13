import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {runAgent} from './kernel.mjs';
import {createKnowledgeProgress,installKnowledgeProgress,chargeKnowledgeResult,knowledgeToolOutcome,savedLawAudit,lawAuditNotes} from '../../desktop/integration/knowledge-budget.mjs';

const search='mcp__qx_knowledge__search_law',read='mcp__qx_knowledge__read_law';
const describe=name=>({name,description:name,parameters:{type:'object',properties:{query:{type:'string'}}}});
const text=value=>({blocks:[{type:'text',text:value}]});
const call=(name,step)=>({blocks:[{type:'tool-call',id:'call-'+step,name,arguments:JSON.stringify({query:'查询'+step})}]});
test('outcome uses the actual library and distinguishes a failed request, an unavailable index, an empty page and three candidates',()=>{
 const message=(value,isError=false)=>({isError,content:[{type:'text',text:typeof value==='string'?value:JSON.stringify(value)}]});
 const result=(name,value,error=false)=>knowledgeToolOutcome(name,{},message(value,error));
 const invalid=result(search,'Error: 请提供 1–200 字查询和 1–8 条结果',true);
 assert.equal(invalid.kind,'error');assert.equal(invalid.reason,'parameters');
 assert.equal(result(search,{state:'not_configured',matches:[]}).kind,'unavailable');
 assert.equal(result(search,{state:'not_ready',matches:[]}).kind,'unavailable');
 assert.equal(result(search,{matches:[]}).kind,'unavailable');
 assert.equal(result(search,{state:'ready',matches:[]}).kind,'empty');
 const hits=result(search,{state:'ready',matches:[{},{},{}]});
 assert.equal(hits.kind,'candidates');assert.equal(hits.count,3);
 assert.equal(result(read,'Error: LAW_NOT_IN_GENERATION',true).reason,'generation');
 for(const field of ['limit','offset']) {
  const validation='1 validation error for read_lawArguments\n'+field+'\n  Input should be a valid integer';
  assert.equal(result(read,validation,true).reason,'range');
 }
 assert.equal(result(read,'1 validation error for read_lawArguments\nrecord_id\n  Field required',true).reason,'read_parameters');
 assert.equal(result(search,'1 validation error for search_lawArguments\nlimit\n  Input should be a valid integer',true).reason,'parameters');
 assert.equal(result(read,{content:[{type:'text',text:'tool failed'}],isError:true}).kind,'error');
 assert.equal(result('mcp__qx_legal__read_case_material',{status:'not_parsed',chunks:[]}).reason,'not_parsed');
 const kb=result('mcp__qx_knowledge__read_knowledge',{status:'ready',chunks:[{text:'合成旧模板',receipt:{kind:'kb',snapshot_sha256:'1'.repeat(64)}}]});
 assert.equal(kb.source,'kb');assert.equal(kb.kind,'read');assert.equal(kb.receiptCount,1);
 const progress=createKnowledgeProgress();
 eventPair(progress,1,search,{query:'甲地',limit:10},{error:'请提供 1–200 字查询和 1–8 条结果'},{error:true});
 eventPair(progress,2,search,{query:'甲地',limit:8},{state:'ready',matches:[]});
 eventPair(progress,3,search,{query:'合同'},{state:'ready',matches:[{},{},{}]});
 eventPair(progress,4,'mcp__qx_knowledge__read_knowledge',{},{status:'ready',chunks:[{text:'私有合成句',receipt:{kind:'kb',snapshot_sha256:'1'.repeat(64)}}]});
 const report=progress.outcomeSummary();
 assert.match(report,/查询参数/);assert.match(report,/0条/);assert.match(report,/3条/);
 assert.match(report,/律所资料/);assert.doesNotMatch(report,/私有合成句/);assert.equal(progress.receiptCount,1);
});
function eventPair(progress,step,name,args,data,{error=false}={}){
 const callId='id-'+step+'-'+name;
 progress.observe({type:'tool/call',data:{step,callId,name,arguments:JSON.stringify(args)}});
 progress.observe({type:'tool/result',data:{step,message:{toolCallId:callId,isError:error,content:[{type:'text',text:JSON.stringify(data)}]}}});
 progress.observe({type:'step/end',data:{step}});
}

test('version comparison pairs identical passages with the actual read for each conduct date',()=>{
 const progress=createKnowledgeProgress(),feb='2024-02-12',march='2024-03-12';
 const sample=(date,id,version='v')=>{
  const reference='LAW:'+id.repeat(64);
  return {state:'read',citation_label:reference,citation_context:{reference,conduct_date:date},
   receipt:{kind:'law',receipt_sha256:id.repeat(64),native_ref:{citation_id:id.repeat(64),quote:'同一段旧条文。',article:'第一条',
    metadata:{context_sha256:id.repeat(64)},generation_id:'g',record_id:'r',version_id:version,fragment_id:'f',
    quote_sha256:'h',start:10,end:17},provenance:{file_sha256:'p'},quality:{context:{conduct_date:date}}}};
 };
 eventPair(progress,1,read,{conduct_date:feb},sample(feb,'a'));assert.equal(progress.comparisonGuide(),'');
 eventPair(progress,2,read,{conduct_date:march},sample(march,'c','other'));assert.equal(progress.comparisonGuide(),'');
 eventPair(progress,3,read,{conduct_date:march},sample(feb,'d'));assert.equal(progress.comparisonGuide(),'');
 eventPair(progress,4,read,{conduct_date:march},sample(march,'b'));
 const guide=progress.comparisonGuide();
 assert.ok(guide.includes(feb+' '+sample(feb,'a').citation_label));
 assert.ok(guide.includes(march+' '+sample(march,'b').citation_label));
 assert.ok(!guide.includes(sample(march,'c').citation_label)&&!guide.includes(sample(feb,'d').citation_label));
 assert.ok(!guide.includes('同一段旧条文。'));
});

test('counts actual rejected law reads independently of limited searches, backend ranges and non-law tool errors',()=>{
 const p=createKnowledgeProgress(),over={error:'资料结果超过本轮知识预算'};
 assert.equal(Object.hasOwn(p.lawAudit(),'readBudgetBlocks'),false);
 eventPair(p,1,read,{fragment_id:'f',limit:1600},{error:'读取范围无效'},{error:true});
 eventPair(p,2,search,{query:'q'},over,{error:true});
 eventPair(p,3,'mcp__qx_knowledge__read_knowledge',{document_id:'d'},over,{error:true});
 assert.equal(p.lawAudit().budgetBlocks,1);assert.equal(Object.hasOwn(p.lawAudit(),'readBudgetBlocks'),false);
 eventPair(p,4,read,{fragment_id:'f',limit:300},over,{error:true});
 eventPair(p,5,read,{fragment_id:'f'},over,{error:true});
 assert.equal(p.lawAudit().readBudgetBlocks,2);assert.equal(p.lawAudit().budgetBlocks,1);
});

test('two budget denials at one step have no candidate count and dates describe separate operations',()=>{
 const progress=createKnowledgeProgress();
 eventPair(progress,1,search,{}, {state:'ready',matches:[],context:{conduct_date:'2024-02-12',query_date:'2025-01-01'}});
 eventPair(progress,2,read,{}, {state:'read',receipt:{kind:'law',receipt_sha256:'a'.repeat(64),
   native_ref:{quote:'原文'},quality:{context:{conduct_date:null,query_date:'2025-01-01'}}}});
 for(const query of ['甲','乙'])eventPair(progress,3,search,{query},{error:'本轮检索候选已达到原文预留预算'},{error:true});
 const audit=progress.lawAudit();
 assert.equal(audit.budgetBlocks,2);
 assert.match(audit.summary,/第3步.*2次/);
 assert.match(audit.dates,/查询参数.*行为日 2024-02-12.*查询日 2025-01-01/);
 assert.match(audit.dates,/原文读取参数.*行为日 未提供/);
});

test('final audit pins the admitted session scope and is cleared at the turn boundary',async()=>{
 const hooks=new Map(),session={id:'only-a'},other={id:'only-b'};
 let binding={project:'a',revision:4};
 installKnowledgeProgress({on:(name,f)=>hooks.set(name,f),serial:async()=>binding});
 const emit=(s,type,data)=>hooks.get('session/event')(s,{type,data});
 const audit=hooks.get('qx/knowledge/current-turn-audit');
 emit(session,'turn/start',{});emit(other,'turn/start',{});
 await hooks.get('tools/pre-execute')({agent:{session},name:search,arguments:{query:'法条'}},async()=>({kind:'allow'}));
 emit(session,'tool/call',{step:1,name:search,callId:'s',arguments:'{}'});
 emit(session,'tool/result',{step:1,message:{toolCallId:'s',content:[{type:'text',text:'{"state":"ready","matches":[]}'}]}});
 binding={project:'b',revision:5};
 assert.deepEqual((await audit(session.id)).binding,{project:'a',revision:4});
 assert.equal(await audit(other.id),undefined);
 emit(session,'turn/end',{});assert.equal(await audit(session.id),undefined);
 emit(session,'turn/start',{});assert.equal(await audit(session.id),undefined);
});

test('historical budget gaps use only native results for the selected answer and its current case',()=>{
 const scope={project:'case-a',revision:4};
 const raw=[
  ['user/message',{source:{kind:'user'}}],
  ['tool/call',{callId:'search',name:search,arguments:'{"query":"不要回显"}',turn:1,step:1}],
  ['tool/result',{turn:1,step:1,message:{role:'tool',isError:true,toolCallId:'search',source:{kind:'tool',callId:'search'},content:[{type:'text',text:'超过预算'}]}}],
  ['user/message',{source:{kind:'qx-knowledge-budget',form:'notice',binding:scope}}],
  ['assistant/message',{turn:1,message:{role:'assistant',content:[{type:'text',text:'虚构：没有候选。'}]}}]
 ];
 const events=raw.map(([type,data],seq)=>({sessionId:'s',type,data,seq,...seq===2&&{sourceEventSeqs:[1]}}));
 const check=(es=events,p=scope,id='s')=>savedLawAudit(es,id,4,p);
 assert.equal(check().budgetBlocks,1);
 assert.doesNotMatch(lawAuditNotes(check()).join(' '),/不要回显|虚构/);
 assert.equal(check(events,{...scope,project:'other'}),undefined);
 assert.equal(check(events,scope,'other-session'),undefined);
 assert.equal(check(events.filter(e=>e.seq!==3)),undefined);
 assert.equal(check(events.map(e=>e.seq===2?{...e,sourceEventSeqs:[0]}:e)),undefined);
 assert.equal(check(events.map(e=>e.seq===1?{...e,data:{...e.data,turn:0}}:e)),undefined);
});

test('real agent freezes a read-only tool set then an empty set for the final response; another session keeps its tools',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'qx-progress-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const run=async(defy=false)=>{
   const sets=[],executed=[];
   const result=await runAgent({workspace:dir,caseId:'synthetic-budget-case',skillsRoot:resolve(import.meta.dirname,'../../config/skills'),prompt:'本地合成核验',tools:[describe(search),describe(read)],
     async respond(options){
       assert.equal(Object.isFrozen(options),true);
       const names=(options.tools||[]).map(t=>t.name);sets.push(names);
       if(!names.length)return defy?call(search,sets.length):text('测试适配器的最终回复，来源不足。');
       return call(names.includes(search)?search:read,sets.length);
     },async execute(name,args){executed.push(name);return {is_error:false,result:name===search?{state:'ready',matches:[]}:{text:'已读合成原文'}};}
   });
   return {sets,executed,result};
 };
 const a=await run();
 assert.ok(a.sets[0].includes(search));assert.ok(a.sets.some(s=>!s.includes(search)&&s.includes(read)));assert.deepEqual(a.sets.at(-1),[]);
 assert.equal(a.result.termination,'completed');assert.match(a.result.finalText,/最终回复/);assert.ok(a.sets.length<=16);
 const b=await run(true);
 assert.ok(b.sets[0].includes(search));assert.deepEqual(b.sets.at(-1),[]);
 assert.equal(b.result.termination,'blocked',JSON.stringify(b.result.events.at(-1).data));assert.equal(b.executed.length,b.sets.length-1);assert.ok(b.sets.length<=16);
 const stop=b.result.events.find(e=>e.type==='user/message'&&e.data.source?.summary==='系统停止重复工具调用');
 assert.equal(stop.data.source.kind,'qx-knowledge-budget');assert.match(stop.data.content[0].text,/尚无完整答复/);
});

test('concurrent sessions, cancellation and the next user turn keep independent scopes and budgets',async()=>{
 const hooks=new Map();installKnowledgeProgress({on:(name,cb)=>hooks.set(name,cb)});
 const sessionA={},sessionB={},args={query:'独立来源'},signal=new AbortController().signal;
 const event=(session,type,data)=>hooks.get('session/event')(session,{type,data});
 for(const session of [sessionA,sessionB])event(session,'turn/start',{turn:1});
 event(sessionA,'tool/call',{step:1,name:search,callId:'a',arguments:JSON.stringify(args)});
 event(sessionA,'tool/result',{step:1,message:{toolCallId:'a',content:[{type:'text',text:'{"state":"ready","matches":[]}'}]}});
 const check=(session,next,ownerSignal=signal)=>hooks.get('tools/pre-execute')({agent:{session},name:search,arguments:args,signal:ownerSignal},next);
 const allow=async()=>({kind:'allow'});
 assert.equal((await check(sessionA,allow)).kind,'deny');assert.equal((await check(sessionB,allow)).kind,'allow');
 assert.equal((await check(sessionA,async()=>({kind:'deny',reason:'scope'}))).reason,'scope');
 await assert.rejects(check(sessionA,allow,AbortSignal.abort()),{name:'AbortError'});
 event(sessionA,'turn/end',{turn:1});event(sessionA,'turn/start',{turn:2});assert.equal((await check(sessionA,allow)).kind,'allow');
 const failed=createKnowledgeProgress(),bad={query:'错误定位'};
 eventPair(failed,1,read,bad,{error:'stale'},{error:true});assert.equal(failed.deny(read,bad),undefined);
 eventPair(failed,2,read,bad,{error:'stale'},{error:true});assert.match(failed.deny(read,bad),/失败两次/);
 assert.equal(failed.deny(read,{query:'修正定位'}),undefined);
 const budget={used:0};
 const sizes=[5600,4000,18000],blocks=n=>[{type:'text',text:'x'.repeat(n)}];
 const bytes=n=>Buffer.byteLength(JSON.stringify(blocks(n)));
 chargeKnowledgeResult(budget,blocks(sizes[0]),undefined,search);
 chargeKnowledgeResult(budget,blocks(sizes[1]),undefined,search);
 chargeKnowledgeResult(budget,blocks(sizes[2]),undefined,read);
 assert.equal(budget.searchBytes,bytes(5600)+bytes(4000));
 assert.equal(budget.used,budget.searchBytes+bytes(18000));
});

test('calendar tool failures never inject a legal retrieval notice while unavailable knowledge tools do',async()=>{
 const hooks=new Map();installKnowledgeProgress({on:(name,cb)=>hooks.set(name,cb)});
 const agent={session:{}},emit=(type,data)=>hooks.get('session/event')(agent.session,{type,data});
 const next=async()=>({kind:'enter',messages:[]}),signal=new AbortController().signal;
 emit('turn/start',{turn:1});
 const fail=(callId,name)=>{
  emit('tool/call',{step:1,callId,name,arguments:'{}'});
  emit('tool/result',{step:1,message:{toolCallId:callId,isError:true,content:[{type:'text',text:'unknown tool'}]}});
 };
 fail('c1','calendar_list_nonexistent');
 assert.deepEqual((await hooks.get('agent/pre-step')({agent,step:2,signal},next)).messages,[]);
 emit('tool/call',{step:2,callId:'law',name:search,arguments:'{"query":"民法典"}'});
 emit('tool/result',{step:2,message:{toolCallId:'law',content:[{type:'text',text:'{"state":"ready","matches":[]}'}]}});
 fail('c2','calendar_list_nonexistent');
 assert.deepEqual((await hooks.get('agent/pre-step')({agent,step:3,signal},next)).messages,[]);
 fail('k1','mcp__qx_knowledge__unavailable_read');
 const step=await hooks.get('agent/pre-step')({agent,step:4,signal},next);
 assert.equal(step.messages[0].source.kind,'qx-knowledge-budget');
});

test('final notice includes count-only evidence from the initially admitted case, and omits it after a rebind or absent scope', async()=>{
 for (const mode of ['same','rebound','unbound']) {
   const hooks=new Map(), pinned={project:'synthetic-a',revision:7};
   let current=mode==='unbound' ? null : {...pinned};
   installKnowledgeProgress({on:(name,cb)=>hooks.set(name,cb),serial:async()=>current});
   const session={id:'test-session'},signal=new AbortController().signal;
   const agent={session,ctx:{tools:{get:()=>true,restrict:()=>()=>{}}}};
   const observe=(type,data)=>hooks.get('session/event')(session,{type,data});
   const run=step=>hooks.get('agent/pre-step')({agent,step,signal},async()=>({kind:'enter',messages:[]}));
   observe('turn/start',{turn:1});
   await run(1);
   let finalNote;
   for(let i=1;i<16;i++){
     const name=i<=8?search:read, args={query:'不应进入系统摘要'+i}, callId='t'+i;
     await hooks.get('tools/pre-execute')({agent,name,arguments:args,signal},async()=>({kind:'allow'}));
     observe('tool/call',{name,arguments:JSON.stringify(args),step:i,callId});
     observe('tool/result',{step:i,message:{toolCallId:callId,content:[{type:'text',text:JSON.stringify(i<=8?{state:'ready',matches:[]}:{state:'not_ready'})}]}});
     observe('step/end',{step:i});
     if(mode==='rebound'&&i===8)current={project:'synthetic-b',revision:8};
     const decision=await run(i+1);
     finalNote=decision.messages.find(m=>m.source?.summary==='本轮资料读取收尾');
     if(finalNote)break;
   }
   assert.ok(finalNote);
   if(mode==='same'){
     assert.deepEqual(finalNote.source.binding,pinned);
     assert.match(finalNote.content[1].text,/^工具执行记录：/);
     assert.match(finalNote.content[1].text,/法规库查询成功，返回0条/);
     assert.doesNotMatch(finalNote.content[1].text,/不应进入/);
   }else{
     assert.equal(finalNote.source.binding,undefined);assert.equal(finalNote.content.length,1);
   }
 }
});

test('same query from the same result short-circuits while different source contexts and independent candidate branches survive',()=>{
 const progress=createKnowledgeProgress();
 for(let i=1;i<=16;i++){
   const args={query:'同名法规',region:'地区'+i,conduct_date:'2024-03-01',cursor:'p'+i};
   assert.equal(progress.deny(search,args),undefined);
   const data={state:'ready',matches:[{locator:{generation_id:'generation',record_id:'version',fragment_id:'f'+i}}]};
   eventPair(progress,i,search,args,{content:[{type:'text',text:JSON.stringify({structuredContent:data})}]});
   assert.match(progress.deny(search,args),/已在本轮返回/);
   assert.equal(progress.mode,'open');
 }
 assert.equal(createKnowledgeProgress().deny(search,{query:'同名法规',region:'地区1',conduct_date:'2024-03-01',cursor:'p1'}),undefined);
});

test('a repeated successful contract read keeps the previous result without reporting a failed source',()=>{
 const p=createKnowledgeProgress(),tool='mcp__qx_legal__read_case_material';
 const args={case_id:'sample',path:'合同.txt',start:0,limit:1};
 const data={status:'ready',chunks:[{ordinal:0,text:'合同条款',read_id:'11111111-1111-1111-1111-111111111111'}]};
 eventPair(p,4,tool,args,data);
 const notice=p.deny(tool,args);
 assert.match(notice,/已在本轮返回/);
 function denied(step,parameters,reason){
   const callId='attempt-'+step;
   p.observe({type:'tool/call',data:{step,callId,name:tool,arguments:JSON.stringify(parameters)}});
   p.observe({type:'tool/result',data:{step,message:{toolCallId:callId,isError:true,content:[{type:'text',text:'Error: '+reason}]}}});
   p.observe({type:'step/end',data:{step}});
 }
 denied(7,args,notice);
 assert.equal(p.hasFailures,false);
 assert.match(p.outcomeSummary(),/第7步 案件材料读取.*本轮已有结果/);
 assert.doesNotMatch(p.outcomeSummary(),/失败/);
 for(let step=8;step<11;step++)denied(step,args,notice);
 assert.equal(p.mode,'read','repeated requests still consume the existing no-progress allowance');
 denied(11,args,'当前访问范围不允许');
 assert.equal(p.hasFailures,true);
 assert.match(p.outcomeSummary(),/当前访问范围不允许/);
 const missing={...args,start:12},failed=createKnowledgeProgress();
 eventPair(failed,1,tool,missing,{error:'材料读取失败'},{error:true});
 assert.equal(failed.deny(tool,missing),undefined);
 eventPair(failed,2,tool,missing,{error:'材料读取失败'},{error:true});
 assert.match(failed.deny(tool,missing),/失败两次/);
 assert.match(failed.outcomeSummary(),/工具执行失败/);
});

test('reworded searches and an already read material chunk leave a final step, independent dated sources keep their read window',()=>{
 const material='mcp__qx_legal__read_case_material',data={path:'fixture.txt',sha256:'b'.repeat(64),material_version:1,status:'ready',
   chunks:[{ordinal:0,page:1,text:'同一段完整原件',read_id:'11111111-1111-1111-1111-111111111111'}],next_start:null,next_page:null};
 const receipt=(day,hex)=>({state:'read',receipt:{kind:'law',receipt_sha256:hex.repeat(64),native_ref:{quote:'法律原文'},quality:{context:{conduct_date:day}}}});
 function restricted(){
   const p=createKnowledgeProgress();eventPair(p,1,material,{path:data.path},data);
   for(let i=2;i<=11;i++)eventPair(p,i,search,{query:'核对依据'+i},{state:'ready',matches:i<=5?[]:[{locator:{generation_id:'g',record_id:'r',fragment_id:'f'+i}}]});
   eventPair(p,12,read,{fragment_id:'f1'},receipt('2024-02-12','a'));assert.equal(p.mode,'read');return p;
 }
 const stale=restricted();
 eventPair(stale,13,search,{query:'改写候选'}, {error:'本轮检索停止'},{error:true});
 eventPair(stale,14,material,{path:data.path,start:0,limit:3},{...data,chunks:[{...data.chunks[0],read_id:'22222222-2222-2222-2222-222222222222'}]});
 assert.equal(stale.mode,'final','a new read handle for the same material and range is not new evidence');
 const fresh=restricted();
 eventPair(fresh,13,read,{fragment_id:'f1',conduct_date:'2024-03-12'},receipt('2024-03-12','b'));
 eventPair(fresh,14,material,{path:data.path,start:1},{...data,chunks:[{...data.chunks[0],ordinal:1,text:'另一页条款'}]});
 assert.equal(fresh.mode,'read');assert.equal(fresh.deny(read,{record_id:'different-source',fragment_id:'f2'}),undefined);
});

test('same law locator for genuinely distinct search dates or regions is independent discovery',()=>{
 const p=createKnowledgeProgress(),locator={generation_id:'g',record_id:'r',fragment_id:'f'};
 for(let i=1;i<=12;i++){
   const context={conduct_date:i<=6?'2024-02-12':'2024-03-12',region:'地域'+(i%6)};
   eventPair(p,i,search,{query:'同一条',...context},{state:'ready',context,matches:[{locator}]});assert.equal(p.mode,'open');
 }
});

test('immediate record-only retry after a fragment range error requires deliberate navigation in the same context',()=>{
 const p=createKnowledgeProgress(),ctx={generation_id:'g',record_id:'r',conduct_date:'2024-02-12',query_date:'2026-11-30',region:'全国',procedure_stage:'一审'};
 const march={...ctx,conduct_date:'2024-03-12'},target={...ctx,fragment_id:'f',limit:1600,bind_context:true};
 const fail=(a)=>eventPair(p,4,read,a,{error:'LAW_RANGE_INVALID'},{error:true});
 assert.equal(p.deny(read,ctx),undefined);
 fail(target);fail({...target,...march});
 assert.match(p.deny(read,ctx),/fragment_id.*offset=0/);
 assert.match(p.deny(read,march),/fragment_id.*offset=0/);
 for(const args of [{...target,limit:1200},{...ctx,offset:0},{...ctx,offset:1200},{...ctx,conduct_date:''},{...ctx,record_id:'other'},{...ctx,generation_id:'new'},{...ctx,region:'上海'},{...ctx,query_date:''},{...ctx,procedure_stage:''}])
  assert.equal(p.deny(read,args),undefined);
 assert.equal(createKnowledgeProgress().deny(read,ctx),undefined);
 const finish=(args,id)=>{
  p.observe({type:'tool/call',data:{step:5,callId:id,name:read,arguments:JSON.stringify(args)}});
  p.observe({type:'tool/result',data:{step:5,message:{toolCallId:id,content:[{type:'text',text:JSON.stringify({state:'read',receipt:{kind:'law',receipt_sha256:'a'.repeat(64),native_ref:{quote:'已读'}}})}]}}});
 };
 finish({...target,limit:1200},'fix-feb');
 assert.equal(p.deny(read,ctx),undefined);
 assert.match(p.deny(read,march),/fragment_id/); // March still has its own unresolved range error.
 finish({...march,offset:0},'begin-march');
 assert.equal(p.deny(read,march),undefined);
 const delayed=createKnowledgeProgress();
 eventPair(delayed,4,read,target,{error:'LAW_RANGE_INVALID'},{error:true});
 delayed.observe({type:'step/end',data:{step:5}}); // expire even if no other tool was called.
 delayed.observe({type:'step/end',data:{step:4}}); // late arrival cannot reopen the retry window.
 assert.equal(delayed.deny(read,ctx),undefined);
 const skipped=createKnowledgeProgress();
 eventPair(skipped,4,read,target,{error:'资料结果超过本轮知识预算'},{error:true});
 assert.equal(skipped.deny(read,ctx),undefined);
});

test('range retry guidance is scoped to the current session binding and is never carried across turns',async()=>{
 const hooks=new Map(),session={id:'first'},other={id:'other'},signal=new AbortController().signal;
 let scope={project:'case-a',revision:1},started,release;
 installKnowledgeProgress({on:(k,f)=>hooks.set(k,f),serial:async()=>{
  if(started){started();await new Promise(resolve=>{release=resolve;});}
  return scope;
 }});
 const emit=(session,type,data)=>hooks.get('session/event')(session,{type,data});
 const check=(session,args)=>hooks.get('tools/pre-execute')({name:read,arguments:args,agent:{session},signal},async()=>({kind:'allow'}));
 const bare={generation_id:'gen',record_id:'rec',conduct_date:'2024-03-12'},bad={...bare,fragment_id:'target',limit:1600};
 for(const s of [session,other])emit(s,'turn/start',{turn:1});
 assert.equal((await check(session,bad)).kind,'allow');
 emit(session,'tool/call',{step:4,name:read,callId:'range',arguments:JSON.stringify(bad)});
 emit(session,'tool/result',{step:4,message:{toolCallId:'range',isError:true,content:[{type:'text',text:'读取范围无效'}]}});
 emit(session,'step/end',{step:4});
 assert.equal((await check(other,bare)).kind,'allow');
 assert.match((await check(session,bare)).reason,/fragment_id.*offset=0/);
 const waiting=new Promise(resolve=>{started=resolve;});
 const delayed=check(session,bare);await waiting;
 emit(session,'step/end',{step:5});release();started=undefined;
 assert.equal((await delayed).kind,'allow'); // the scope lookup finished after the retry window.
 emit(session,'tool/call',{step:6,name:read,callId:'range2',arguments:JSON.stringify(bad)});
 emit(session,'tool/result',{step:6,message:{toolCallId:'range2',isError:true,content:[{type:'text',text:'读取范围无效'}]}});
 emit(session,'step/end',{step:6});
 scope={project:'case-b',revision:2};assert.equal((await check(session,bare)).kind,'allow');
 scope={project:'case-a',revision:3};assert.equal((await check(session,bare)).kind,'allow');
 emit(session,'turn/end',{turn:1});emit(session,'turn/start',{turn:2});
 assert.equal((await check(session,bare)).kind,'allow');
});

test('advancing full-document pagination remains available; a missing attachment and abandoned cursor permit an explicit incomplete close',()=>{
 const progress=createKnowledgeProgress();
 for(let i=1;i<=8;i++)eventPair(progress,i,search,{query:'miss'+i},{structuredContent:{state:'ready',matches:[]}});
 assert.equal(progress.mode,'read');
 const caseRead='mcp__qx_legal__read_case_material';
 for(let i=9;i<=13;i++){
   assert.equal(progress.deny(caseRead,{path:'合同',start:i}),undefined);
   eventPair(progress,i,caseRead,{path:'合同',start:i},{path:'合同',sha256:'s',status:'ready',chunks:[{ordinal:i,text:'已读合成段落'}],next_start:i+1});
   assert.equal(progress.mode,'read');
 }
 eventPair(progress,14,caseRead,{path:'缺附件'},{error:'MISSING'},{error:true});
 eventPair(progress,15,caseRead,{path:'缺附件'},{error:'MISSING'},{error:true});
 assert.equal(progress.mode,'final');assert.match(progress.deny(search,{query:'新查询'}),/未读范围/);
});
test('case material dates propose only the missing fixed read of the registered amended article',()=>{
 const project='case-a',session='session-a',hash=x=>x.repeat(64),mat='mcp__qx_legal__read_case_material';
 const testDate='2024-02-12',nextDate='2024-03-12';
 const ctx=d=>({conduct_date:d,query_date:null,region:'甲地',procedure_stage:null});
 const form=(d,ref='e',version='v')=>({state:'read',citation_label:'LAW:'+hash(ref),citation_context:{conduct_date:d,reference:'LAW:'+hash(ref)},receipt:{
  kind:'law',receipt_sha256:hash('a'),native_ref:{citation_id:hash(ref),generation_id:'a'.repeat(32),record_id:hash('b'),fragment_id:hash('c'),version_id:version,
    quote:'测试条款',quote_sha256:'b2591ccb322b7cf5c8787eb54a9a16f89fab3fdebeb4af40c9beb13eeaab564d',title:'示例法',article:'第一条',start:100,end:104,metadata:{context_sha256:hash(ref)}},provenance:{file_sha256:hash('f')},
  coverage:{start:100,end:104,fragment_start:96,fragment_end:104},quality:{context:ctx(d),relations:[{relation:'amends',target:'示例法第一条',official_snapshot_sha256:hash('a'),effective_from:'2024-03-01'}]}}});
 const material={path:'本案事实.txt',case_id:project,sha256:hash('a'),material_version:1,status:'ready',
 chunks:[{ordinal:0,location:'text:0',read_id:'12345678-1234-1234-1234-123456789abc',text:'本案事实。分别以2024年2月12日和3月12日为行为日。'}]};
 const readArgs=d=>({generation_id:'a'.repeat(32),record_id:hash('b'),fragment_id:hash('c'),offset:4,limit:4,conduct_date:d,region:'甲地'});
 const gen=()=>{const progress=createKnowledgeProgress();let seq=0;
   return {progress,pending:()=>progress.lawAudit(project).pendingConductReads??[],
   emit(name,args,body,{error=false,linked=true}={}){const id='case'+seq,n=++seq;
    progress.observe({type:'tool/call',seq:n,sessionId:session,data:{turn:1,step:n,callId:id,name,arguments:JSON.stringify(args)}});
    progress.observe({type:'tool/result',seq:++seq,sessionId:session,sourceEventSeqs:linked?[n]:[],data:{turn:1,step:n,message:{role:'tool',source:{kind:'tool',callId:id},toolCallId:id,isError:error,content:[{type:'text',text:JSON.stringify(body)}]}}});}};};
 const emitFact=(g,data=material,opts={},args={})=>g.emit(mat,{case_id:project,path:material.path,...args},data,opts);
 const emitRead=(g,d=testDate,body=form(d),opts={})=>g.emit(read,readArgs(d),body,opts);
 const reliable=gen();emitFact(reliable);emitRead(reliable);
 const [gap]=reliable.pending();assert.ok(gap);
 assert.deepEqual(gap,{conduct_date:nextDate,title:'示例法',article:'第一条',anchor_reference:'LAW:'+hash('e'),
   material:{case_id:project,path:material.path,sha256:material.sha256,material_version:1},
   locator:{...readArgs(nextDate),bind_context:true}});
 assert.equal(reliable.progress.lawAudit('other').pendingConductReads,undefined);
 assert.equal(reliable.progress.lawAudit().pendingConductReads,undefined);
 reliable.emit(search,{conduct_date:nextDate},{state:'ready',context:ctx(nextDate),matches:[]});assert.equal(reliable.pending().length,1);
 emitRead(reliable,nextDate,form(nextDate,'d'),{error:true});assert.equal(reliable.pending().length,1);
 const otherVersion=form(nextDate,'d','another');otherVersion.receipt.quality.relations=[];emitRead(reliable,nextDate,otherVersion);assert.equal(reliable.pending().length,1);
 emitRead(reliable,nextDate,form(nextDate,'d'));assert.deepEqual(reliable.pending(),[]);
 for(const [change,opts,args] of [
  [{case_id:'other'}], [{historical_snapshot:true}], [{}, {}, {version:1}], [{}, {linked:false}],
  [{chunks:[{...material.chunks[0],read_id:null}]}],
  ...['以下仅作假设：\n行为日为2024年2月12日和3月12日。','摘自旧样稿：\n行为日为2024年2月12日和3月12日。',
    '本节为他案举例：\n行为日为2024年2月12日和3月12日。','> 引文\n行为日为2024年2月12日和3月12日。',
    '```text\n行为日为2024年2月12日和3月12日。\n```','    行为日为2024年2月12日和3月12日。',
    '查询日分别为2024年2月12日和3月12日。','假设分别以2024年2月12日和3月12日为行为日。','分别以2024年2月12日和3月12日为施行日。','分别以2024年2月12日和2月31日为行为日。','此前未确认2024年2月12日和3月12日为行为日。'].map(text=>[{chunks:[{...material.chunks[0],text}]}])]){
   const x=gen(); emitFact(x,{...material,...change},opts,args);emitRead(x);assert.deepEqual(x.pending(),[]);
 }
 const isolated=gen();
 emitFact(isolated,{...material,chunks:[{...material.chunks[0],ordinal:1}]});emitRead(isolated);
 assert.deepEqual(isolated.pending(),[]);
 emitFact(isolated,{...material,chunks:[{...material.chunks[0],text:'以下是他案举例：'}]});
 assert.deepEqual(isolated.pending(),[]);
 const unlinked=gen();emitFact(unlinked);emitRead(unlinked,testDate,form(testDate),{linked:false});assert.deepEqual(unlinked.pending(),[]);
});
test('a wider read leaves the registered provision open until a scoped exact receipt arrives',async()=>{
 const {createHash}=await import('node:crypto'),{readFileSync}=await import('node:fs');
 const rule=JSON.parse(readFileSync(new URL('../../bridge/law_verified_sources.json',import.meta.url))).relations.find(x=>x.relation==='amends');
 const span=rule.local_source.ranges.at(-1),hash=s=>createHash('sha256').update(s).digest('hex'),day='2024-02-12';
 const text='八、本修正案自2024年3月1日起施行。',gen='a'.repeat(32),target='b'.repeat(64),article='c'.repeat(64),frag='d'.repeat(64);
 assert.equal(hash(text),span.text_sha256);
 const context={conduct_date:day,region:'全国',procedure_stage:null,query_date:null};
 const args={record_id:target,generation_id:gen,offset:span.start,limit:span.end-span.start,conduct_date:day,region:'全国',bind_context:true};
 function response(record,start,quote,withComparison=false,conduct=day){
   const ref={record_id:record,generation_id:gen,fragment_id:frag,version_id:record===article?'v':rule.local_source.file_sha256,citation_id:hash(record+quote+conduct),quote,quote_sha256:hash(quote),
    start,end:start+Array.from(quote).length,metadata:conduct?{context_sha256:hash(conduct)}:{},title:record===article?'中华人民共和国刑法':rule.source_title,article:record===article?'第一百六十五条':null};
   return {state:'read',citation_label:'LAW:'+ref.citation_id,...conduct&&{citation_context:{conduct_date:conduct,reference:'LAW:'+ref.citation_id}},receipt:{kind:'law',receipt_sha256:hash(quote),native_ref:ref,
    provenance:{source_kind:record===article?'law_json':'law_markdown',file_sha256:record===article?'f'.repeat(64):rule.local_source.file_sha256},coverage:{start,end:ref.end,fragment_start:0,fragment_end:1900},
    quality:{context:{...context,conduct_date:conduct},relations:record===article?[rule]:[],official_comparison:withComparison?{comparison:span.comparison,official_snapshot_sha256:rule.official_snapshot_sha256}:null}}};
 }
 const setup=(anchor=true,facts=true)=>{
   const prog=createKnowledgeProgress();let seq=0;
   const send=(args,data,owner='case-a',linked=true,error=false,name=read)=>{const n=++seq,id='id'+n;
     prog.observe({seq:n,type:'tool/call',data:{turn:1,step:n,callId:id,name,arguments:JSON.stringify(args)}},owner);
     prog.observe({seq:++seq,type:'tool/result',sourceEventSeqs:linked?[n]:[],data:{turn:1,step:n,message:{role:'tool',source:{kind:'tool',callId:id},toolCallId:id,isError:error,content:[{type:'text',text:JSON.stringify(data)}]}}},owner);
   };
   const a=response(article,0,'旧条。');a.related_reads=[{position:span.position,locator:args}];
   const addAnchor=()=>send({...args,record_id:article,fragment_id:frag,offset:0,limit:3},a);
   const addFact=()=>{const mat={case_id:'case-a',path:'本案事实.txt'};send(mat,{...mat,status:'ready',material_version:1,sha256:'f'.repeat(64),
     chunks:[{ordinal:0,location:'text:0',read_id:'12345678-1234-1234-1234-123456789abc',text:'行为日为2024年2月12日。'}]},'case-a',true,false,'mcp__qx_legal__read_case_material');};
   if(facts)addFact();if(anchor)addAnchor();
   return {send,addAnchor,addFact,open:(project='case-a')=>prog.lawAudit(project).pendingRelatedReads??[]};};
 const p=setup(),wide=response(target,span.start,text+'邻条。'),wideArgs={...args,limit:30};
 assert.deepEqual(p.open(),[]);p.send(wideArgs,wide);
 assert.deepEqual(p.open().map(x=>[x.position,x.locator]),[[span.position,args]]);
 assert.deepEqual(p.open('other'),[]);
 const exact=response(target,span.start,text,true);
 for(const [trial,changed,owner,linked,error] of [
   [wideArgs,wide,'case-a',true],
   [args,response(target,span.start,text.replace('日起','日才'),true),'case-a',true],
   [args,response(target,span.start,text.replace('。','.'),true),'case-a',true],
   [args,exact,'case-a',true,true],[args,{error:'无权读取当前案件资料'},'case-a',true,true],
   [{...args,conduct_date:'2024-03-12'},exact,'case-a',true],
   [args,exact,'other',true],[args,exact,'case-a',false],[args,{...exact,receipt:{...exact.receipt,provenance:{file_sha256:hash('changed')}}},'case-a',true],
   [{...args,offset:span.start+1},exact,'case-a',true],
   [args,response(target,span.start,text),'case-a',true]
 ]){p.send(trial,changed,owner,linked,error);assert.equal(p.open().length,1);}
 p.send(args,exact);assert.deepEqual(p.open(),[]);
 const n=setup();n.send({...args,offset:span.end},response(target,span.end,'相邻条文……'));assert.deepEqual(n.open(),[]);
 n.send(wideArgs,response(target,span.start,text.replace('日起','日才')+'邻条。'));assert.deepEqual(n.open(),[]);
 const exactFirst=setup();exactFirst.send(args,exact);exactFirst.send(wideArgs,wide);assert.deepEqual(exactFirst.open(),[]);
 const start=span.start-3,broad='前文。'+text+'后文。',trial='2030-11-05';
 const original=conduct=>response(target,start,broad,false,conduct),request=conduct=>({...args,offset:start,limit:40,conduct_date:conduct});
 for(const d of [null,trial]){
   for(const first of [true,false]){
     const g=setup(!first,false);g.send(request(d),original(d));if(first)g.addAnchor();
     assert.deepEqual(g.open(),[]);g.addFact();assert.deepEqual(g.open().map(r=>r.locator),[args]);
     g.send({...args,conduct_date:d},response(target,span.start,text,true,d));assert.equal(g.open().length,1);
     g.send(args,exact);assert.deepEqual(g.open(),[]);
   }
 }
 const split=setup(false);split.send(request(null),response(target,start,('前文。'+text).slice(0,-5),false,null));
 split.send({...request(null),offset:span.end-5},response(target,span.end-5,text.slice(-5)+'后文。',false,null));
 split.addAnchor();assert.deepEqual(split.open(),[]);
 for(const damage of [r=>{r.native_ref.version_id='old-version';},r=>{r.provenance.file_sha256=hash('other-file');},
     r=>{r.native_ref.record_id=hash('other-record');},r=>{r.native_ref.generation_id='f'.repeat(32);}]){
   const g=setup(false),v=original(null);damage(v.receipt);
   g.send({...request(null),record_id:v.receipt.native_ref.record_id,generation_id:v.receipt.native_ref.generation_id},v);
   g.addAnchor();assert.deepEqual(g.open(),[]);
 }
});
