import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {runAgent} from './kernel.mjs';
import {createKnowledgeProgress,installKnowledgeProgress,admitKnowledgeResult,chargeKnowledgeResult,knowledgeToolOutcome,savedLawAudit,lawAuditNotes} from '../../desktop/integration/knowledge-budget.mjs';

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

test('DeepSeek keeps the schema prefix across 16 steps while the agent blocks discovery and final calls',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'qx-prefix-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 for(const defy of [false,true]){
  const schemas=new Set(),executed=[],notices=[];
  const result=await runAgent({workspace:dir,caseId:'synthetic-budget-case',skillsRoot:resolve(import.meta.dirname,'../../config/skills'),
   provider:'deepseek-official',prompt:'整理合成资料的准备清单',tools:[search,read,'mcp__qx_knowledge__search_knowledge',
    'mcp__qx_knowledge__list_knowledge','synthetic_write'].map(describe),
   async respond(options){
    const step=notices.length+1;
    schemas.add(JSON.stringify(options.tools));
    notices.push(options.messages.findLast(m=>m.source?.kind==='qx-knowledge-budget')?.source.summary);
    if(step===16)return defy?call('synthetic_write',step):text('合成清单已整理。');
    return call(step===13||step===15?read:search,step);
   },async execute(name,{query}){
    const step=Number(query.slice(2));executed.push(step);
    return {is_error:false,result:name===search?{state:'ready',matches:step<8?[{id:query}]:[]}:
     {state:'read',receipt:{kind:'law',native_ref:{quote:'合成片段'},receipt_sha256:String(step).repeat(32)}}};
   }});
  assert.equal(result.steps,16);
  assert.equal(notices[12],'本轮资料读取预算');assert.equal(notices[15],'本轮资料读取收尾');
  assert.deepEqual(executed,[1,2,3,4,5,6,7,8,9,10,11,12,13,15]);
  assert.equal(result.termination,defy?'blocked':'completed');
  assert.equal(schemas.size,1);
  assert.equal(result.events.filter(e=>e.type==='request/header').length,1);
  const notice=result.events.find(e=>e.type==='user/message'&&e.data.source?.summary==='本轮资料读取收尾').data.content;
  assert.match(notice[0].text,/分项清单.*excerpt_request/);
  assert.match(notice[1].text,/已停止，本次未执行/);assert.doesNotMatch(notice[1].text,/工具执行失败/);
 }
});

test('standalone reads keep the signed original once, while case reads and later turns retain copyable lines',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'qx-law-copy-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const label='LAW:'+'c'.repeat(64),quote='第一条 合成原句。\n但下列情况除外。';
 const receipt={kind:'law',receipt_sha256:'a'.repeat(64),scope:'public_law',native_ref:{quote,title:'合成法',citation_id:label.slice(4)},
   quality:{flags:['unverified'],context:{conduct_date:null,query_date:null}},coverage:{start:0,end:quote.length,next:null}};
 const law={state:'read',title:'合成法',receipt,coverage:receipt.coverage,quality:receipt.quality,citation_label:label,
   citation_lines:quote.split('\n').map(line=>'「'+line+'」 '+label),excerpt_request:'【摘录:aaaaaaaaaaaa】'};
 for(const simple of [true,false]){
  let step=0;
  const run=await runAgent({workspace:dir,skillsRoot:resolve(import.meta.dirname,'../../config/skills'),provider:'deepseek-official',
   caseId:'inbox',prompt:simple?'一般来说，什么是保证合同？':'请核对本案合同的争议。',followups:['继续核对本案材料。'],
   tools:[search,read].map(describe),async execute(){return {is_error:false,result:law};},async respond({messages}){
    return ++step%2?call(read,step):text('保留合成答复。');
   }});
  const results=run.events.filter(e=>e.type==='tool/result').map(e=>JSON.parse(e.data.message.content[0].text));
  assert.equal(results.length,2);
  for(const [index,row] of results.entries()){
   assert.deepEqual(row.receipt,receipt);
   assert.equal(row.excerpt_request,law.excerpt_request);
   assert.deepEqual(row.citation_lines,simple&&index===0?undefined:law.citation_lines);
  }
  assert.equal(run.finalText,'保留合成答复。');
 }
});

test('a follow-up sends one checked original without rewriting the answer, receipts or a new live read',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'qx-follow-law-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const article='第六百八十一条',title='中华人民共和国民法典',quote=article+' 保证合同合成原件。';
 const locator={generation_id:'1'.repeat(32),record_id:'a'.repeat(64),fragment_id:'b'.repeat(64),offset:0};
 const native_ref={...locator,article,title,quote,citation_id:'c'.repeat(64),version_id:'e'.repeat(64),fragment_role:'article_candidate',ambiguous:false};
 const quality={flags:[],relations:[],context:{conduct_date:null,query_date:null},legal_status:'unverified'};
 const coverage={start:0,end:quote.length,fragment_start:0,fragment_end:quote.length,next:null};
 const receipt={kind:'law',scope:'public_law',native_ref,quality,coverage,receipt_sha256:'d'.repeat(64)};
 const data={state:'read',title,receipt,quality,coverage,citation_label:'LAW:'+native_ref.citation_id,excerpt_request:'【摘录:dddddddddddd】'};
 const tool={name:read,description:'读取法条',parameters:{type:'object',properties:{generation_id:{type:'string'},record_id:{type:'string'},fragment_id:{type:'string'},offset:{type:'integer'}}}};
 const first='什么是保证合同？',follow='请结合前面答复重新查阅原文。',answer='我方合成意见，参见第681条。';
 const inputs=[];
 const run=await runAgent({workspace:dir,skillsRoot:resolve(import.meta.dirname,'../../config/skills'),provider:'deepseek-official',
  caseId:'inbox',prompt:first,followups:[follow,'继续说明。'],tools:[describe(search),tool],model:'deepseek-flash',reasoningEffort:'high',
  async respond({messages,reasoningEffort}){
   inputs.push({messages,reasoningEffort});
   if([1,3].includes(inputs.length))return {blocks:[{type:'tool-call',id:'a'+inputs.length,name:read,arguments:JSON.stringify(locator)}]};
   return text(inputs.length===2?answer:'后续合成正文。');
  },async execute(){return {is_error:false,result:structuredClone(data)};},
  async historyRun(action){assert.equal(action,'law_history');return {state:'historical_read',title,text:quote,quality,coverage,native_ref};}});
 assert.equal(run.termination,'completed');assert.deepEqual(run.recheckErrors??[],[]);
 const originals=run.events.filter(e=>e.type==='tool/result').map(e=>JSON.parse(e.data.message.content[0].text));
 assert.deepEqual(originals.map(r=>r.receipt),[receipt,receipt]);
 const saved=run.events.filter(e=>e.type==='assistant/message').find(e=>e.data.message.content[0].text?.startsWith(answer)).data.message;
 assert.ok(saved.content[0].text.includes(quote));
 assert.equal(inputs.length,5);
 assert.deepEqual(inputs.map(i=>i.reasoningEffort),['low','low','high','high','high']);
 for(const [i,{messages}] of inputs.entries()){
  const tools=messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content[0].text));
  if(i===1)assert.deepEqual(tools[0],originals[0]);
  if(i<2)continue;
  assert.ok(messages.some(m=>m.content.some(b=>b.text===follow)));
  assert.deepEqual(messages.find(m=>m.id===saved.id).content,saved.content);
  assert.equal(tools[0].state,'historical_law');
  assert.deepEqual(tools[0].locator,locator);
  assert.equal(tools[0].quality.legal_status,'unverified');
  assert.equal(JSON.stringify(tools[0]).includes(quote),false);
  if(i>=3)assert.deepEqual(tools[1],originals[1]);
 }
});

test('standalone read refs expand before native policy, logging and dispatch and expire on expansion and the next turn',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'qx-law-ref-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const loc=i=>({generation_id:'1'.repeat(32),record_id:'a'.repeat(64),fragment_id:i.repeat(64),offset:0});
 const row={state:'ready',generation_id:loc('b').generation_id,context:{conduct_date:null,query_date:null,region:null,procedure_stage:null},
  matches:['b','c'].map((i,n)=>({locator:loc(i),article:'第'+(n+1)+'条',role:'article_candidate',ambiguous:false}))};
 const long={...loc('d'),offset:13,limit:42,conduct_date:'2020-01-01'};
 const tool=(name,id,args)=>({type:'tool-call',id,name,arguments:JSON.stringify(args)});
 const invoke=(id,args)=>tool(read,id,args);
 const reader={name:read,description:'原文',parameters:{type:'object',required:['generation_id','record_id'],
  properties:{generation_id:{type:'string'},record_id:{type:'string'},fragment_id:{type:'string'}}}};
 let old;
 for(const mode of ['expand','followup','case']){
  const offers=[],calls=[],draft='之前的合成答复，保留全文。';
  let refs;
  const run=await runAgent({workspace:dir,skillsRoot:resolve(import.meta.dirname,'../../config/skills'),provider:'deepseek-official',
   caseId:mode==='case'?'synthetic-case':'inbox',prompt:'一般来说，什么是保证合同？',followups:mode==='followup'?['继续处理本案']:[],
   tools:[describe(search),reader],async respond(options){
    const schema=options.tools.find(t=>t.name===read).parameters;
    offers.push(schema);
    if(offers.length===1)return {blocks:[tool(search,'find',{query:'合成法'})]};
    if(offers.length===2){
     const hits=JSON.parse(options.messages.find(m=>m.toolCallId==='find').content[0].text).matches;
     refs=hits.map(h=>h.read_ref);
     if(mode==='case')return {blocks:[invoke('full',long)]};
     return {blocks:[invoke('second',{read_ref:refs[1]}),invoke('first',{read_ref:refs[0]})]};
    }
    if(mode==='case')return text(draft);
    if(offers.length===3)return {blocks:[invoke('stale',{read_ref:old||'unknown'}),invoke('mixed',{read_ref:refs[0],...long}),
     invoke('duplicate',loc('b')),invoke('full',long)]};
    if(offers.length===4)return mode==='expand'?{blocks:[tool('qx_load_workbench_tools','expand',{})]}:text(draft);
    if(offers.length===5)return {blocks:[invoke('expired',{read_ref:refs[0]})]};
    return text('保留后续答复。');
   },async execute(name,args){
    if(name===search)return {is_error:false,result:row};
    calls.push(args);
    return {is_error:false,result:{state:'read',receipt:{kind:'law',receipt_sha256:'d'.repeat(64),native_ref:{...args,quote:'合成条文。'},
     quality:{context:{...row.context,conduct_date:args.conduct_date??null}}}}};
   }});
  assert.equal(run.termination,'completed');
  if(mode==='case'){
   assert.deepEqual(refs,[undefined,undefined]);assert.deepEqual(calls,[long]);assert.deepEqual(offers[0],reader.parameters);continue;
  }
  assert.equal(offers[0]?.properties?.read_ref?.type,'string');
  assert.ok(refs.every(r=>typeof r==='string'&&r.length<=16));assert.notEqual(refs[0],refs[1]);
  assert.notEqual(refs[0],old);old=refs[0];
  assert.deepEqual(calls,[loc('c'),loc('b'),long]);
  const events=run.events,original=events.find(e=>e.type==='assistant/message'&&e.data.step===2);
  assert.deepEqual(JSON.parse(original.data.message.content.find(b=>b.id==='second').arguments),{read_ref:refs[1]});
  for(const [id,k] of [['second','c'],['first','b']]){
   const e=events.find(e=>e.type==='tool/call'&&e.data.callId===id);
   assert.deepEqual(JSON.parse(e.data.arguments),loc(k));
   assert.ok(events.find(r=>r.type==='tool/result'&&r.data.message.toolCallId===id).sourceEventSeqs.includes(e.seq));
  }
  for(const id of ['stale','mixed','expired','duplicate'])assert.equal(events.find(e=>e.type==='tool/result'&&e.data.message.toolCallId===id)?.data.message.isError,true,id);
  assert.deepEqual(offers.at(-1),reader.parameters);
  assert.deepEqual(offers.at(-1).required,['generation_id','record_id']);
  assert.ok(!Object.hasOwn(offers.at(-1).properties,'read_ref'));
  assert.equal(run.finalText,'保留后续答复。');
  if(mode==='followup')assert.ok(events.some(e=>e.type==='assistant/message'&&e.data.message.content.some(b=>b.text===draft)));
 }
});

test('a read ref needs an admitted search result, a unique ordinary article and the same case binding',async()=>{
 const hooks=new Map(),session={id:'synthetic'},signal=new AbortController().signal;
 let scope={project:'inbox',revision:0};
 const native=new class NativeToolRegistry{};
 const tools={get:()=>true,restrict:()=>()=>{},register:()=>()=>{},selectRoot:()=>native};
 const agent={session,model:{current:()=>({provider:'deepseek-official'})},ctx:{tools,systemPrompt:{context:()=>()=>{}}}};
 const mode=installKnowledgeProgress({on:(n,fn)=>hooks.set(n,fn),serial:async()=>scope,bail:()=>scope});
 const emit=(type,seq,data,parents)=>hooks.get('session/event')(session,{type,seq,data:{turn:1,step:1,...data},sourceEventSeqs:parents});
 emit('turn/start',1);
 hooks.get('agent/inbox/claimed')({agent,turn:1,message:{role:'user',source:{kind:'user'},content:[{type:'text',text:'什么是保证合同？'}]}});
 const permit=(name,callId,args)=>hooks.get('tools/pre-execute')({agent,signal,name,callId,arguments:args},async()=>({kind:'allow'}));
 await permit(search,'s',{query:'合成法'});
 const loc={generation_id:'a'.repeat(32),record_id:'b'.repeat(64),fragment_id:'c'.repeat(64),offset:0};
 const hit={locator:loc,ambiguous:false,role:'article_candidate'};
 function issue(matches,context={conduct_date:null}){
  const row={state:'ready',generation_id:loc.generation_id,context,matches},content=[{type:'text',text:JSON.stringify(row)}];
  const result=admitKnowledgeResult({used:0},search,{content,value:{content,structuredContent:row}},{kind:'accept'},mode(session)).value;
  assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent);
  return result;
 }
 const page=issue([hit,{...hit,ambiguous:true},{...hit,check_amendment:'修正案'},{...hit,role:'heading'},
  ...[{offset:1},{generation_id:'f'.repeat(32)},{region:'上海'},{fragment_id:null},{limit:10}].map(diff=>({...hit,locator:{...loc,...diff}}))]);
 const [first,...rest]=page.structuredContent.matches;
 assert.ok(first.read_ref);assert.ok(rest.every(h=>!h.read_ref));assert.deepEqual(first.locator,loc);assert.ok(!hit.read_ref);
 assert.ok(!issue([hit],{conduct_date:'2020-01-01'}).structuredContent.matches[0].read_ref);
 const one={read_ref:first.read_ref},expand=()=>{
  const calls=[{id:'r',name:read,arguments:JSON.stringify(one)}];
  return JSON.parse((hooks.get('qx/knowledge/law-refs')(agent)?.expand(calls)??calls)[0].arguments);
 };
 assert.deepEqual(expand(),one);
 const pair=(id,seq,parents,result=page)=>{
  emit('tool/call',seq,{callId:id,name:search,arguments:'{}'});
  emit('tool/result',seq+1,{message:{role:'tool',toolCallId:id,source:{kind:'tool',callId:id},content:result.content}},parents);
 };
 pair('unlinked',2,[1]);assert.deepEqual(expand(),one);
 pair('s',4,[4]);assert.deepEqual(expand(),loc);
 const query_date='2026-12-15',dated={...loc,query_date};
 const candidate={...hit,locator:dated},datedPage=issue([candidate],{query_date});
 assert.ok(!datedPage.structuredContent.matches[0].read_ref);
 const args={record_id:loc.record_id,fragment_id:loc.fragment_id,query_date,limit:1200};
 const fill=(params=args)=>{
  const calls=[{id:'dated',name:read,arguments:JSON.stringify(params)}];
  const expanded=hooks.get('qx/knowledge/law-refs')(agent)?.expand(calls)??calls;
  assert.deepEqual(JSON.parse(calls[0].arguments),params);
  return JSON.parse(expanded[0].arguments);
 };
 pair('bad',6,[3],datedPage);assert.deepEqual(fill(),args);
 pair('ambiguous',8,[8],issue([{...candidate,ambiguous:true}],{query_date}));assert.deepEqual(fill(),args);
 pair('dated-search',10,[10],datedPage);
 assert.deepEqual(fill(),{...args,generation_id:loc.generation_id});
 for(const diff of [{generation_id:''},{generation_id:'f'.repeat(32)},{query_date:'2025-01-01'},{offset:1},{region:'上海'},
  {read_ref:first.read_ref},{fragment_id:'f'.repeat(64)},{conduct_date:query_date}]){
  const other={...args,...diff};assert.deepEqual(fill(other),other);
 }
 const newer=structuredClone(datedPage.structuredContent);
 newer.generation_id=newer.matches[0].locator.generation_id='f'.repeat(32);
 pair('new',12,[12],{content:[{type:'text',text:JSON.stringify(newer)}]});
 pair('again',14,[14],datedPage);assert.deepEqual(fill(),args);
 scope={project:'inbox',revision:1};
 assert.equal((await permit(read,'r',loc)).kind,'deny');
 assert.equal((await permit(read,'dated',dated)).kind,'deny');
 emit('turn/end',16);
 assert.deepEqual(expand(),one);
 assert.deepEqual(fill(),args);
});

test('only a matching linked law receipt resolves a missing generation, with failures retained in the audit',()=>{
 const p=createKnowledgeProgress(),generation_id='a'.repeat(32);
 const request=i=>({record_id:'b'.repeat(64),fragment_id:i.repeat(64),query_date:'2026-12-15',limit:1200});
 let seq=0;
 function readBack(args,{fail=false,owner='inbox',linked=true,ref=args}={}){
  const id=String(++seq),base={turn:1,step:fail?2:3};
  p.observe({type:'tool/call',seq,data:{...base,name:read,callId:id,arguments:JSON.stringify(args)}});
  const text=fail?'1 validation error for read_lawArguments\ngeneration_id\n  Field required':
   JSON.stringify({state:'read',receipt:{kind:'law',receipt_sha256:args.fragment_id,native_ref:{...ref,quote:'合成条款'},
    quality:{context:{query_date:args.query_date}}}});
  p.observe({type:'tool/result',sourceEventSeqs:linked?[seq]:[],seq:++seq,data:{...base,
   message:{role:'tool',toolCallId:id,source:{kind:'tool',callId:id},isError:fail,content:[{type:'text',text}]}}},owner,true);
 }
 for(const i of ['c','d','e'])readBack(request(i),{fail:true});
 for(const i of ['e','c'])readBack({...request(i),generation_id});
 const last={...request('d'),generation_id};
 readBack({...last,query_date:'2025-01-01'});
 readBack(last,{owner:'another'});readBack(last,{linked:false});readBack(last,{ref:{...last,generation_id:'f'.repeat(32)}});
 assert.equal(p.hasFailures,true);
 readBack(last);
 assert.equal(p.hasFailures,false);
 assert.match(p.outcomeSummary(),/失败/);
 assert.match(p.outcomeSummary(),/已读原文/);
});

test('a new exact candidate returned beside a successful read is not treated as a completed checklist',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'qx-law-next-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const generation_id='f'.repeat(32),record_id='c'.repeat(64);
 const issue=(name,id,args)=>({type:'tool-call',id,name,arguments:JSON.stringify(args)});
 const questions=['民法典 第1065条 夫妻财产约定','民法典 第1063条 夫妻个人财产','公证法 第十一条 公证事项'];
 const find=i=>issue(search,'q'+i,{query:questions[i]});
 const reads=[],notes=[];
 let nextRef,step=0;
 const run=await runAgent({workspace:dir,skillsRoot:resolve(import.meta.dirname,'../../config/skills'),provider:'deepseek-official',
  caseId:'inbox',prompt:'想给准备结婚的两个人一份婚前财产和公证准备清单，有哪些法律上的注意事项？',
  tools:[search,read].map(describe),async respond({messages}){
   notes.push(messages.findLast(m=>m.source?.kind==='qx-knowledge-budget')?.content[0].text);
   const ref=i=>JSON.parse(messages.find(m=>m.toolCallId==='q'+i).content[0].text).matches[0].read_ref;
   if(++step===1)return {blocks:[find(0)]};
   if(step===2)return {blocks:[issue(read,'one',{read_ref:ref(0)}),find(1),find(2)]};
   if(step===3){nextRef=ref(1);return {blocks:[issue(read,'two',{read_ref:nextRef})]};}
   return text('保留清单。');
  },async execute(name,args){
   const context={conduct_date:null,query_date:null};
   if(name===search){
    const i=questions.indexOf(args.query);
    const locator={generation_id,record_id,fragment_id:String(i).repeat(64),offset:0};
    return {result:{state:'ready',generation_id,context,matches:i===2?[]:[{locator,ambiguous:false,role:'article_candidate',article:i?'第一千零六十三条':'第一千零六十五条'}]}};
   }
   reads.push(args);
   return {result:{state:'read',receipt:{kind:'law',receipt_sha256:args.fragment_id,quality:{context,flags:[],relations:[]},
    coverage:{start:0,fragment_start:0,end:5,fragment_end:5,next:null},native_ref:{...args,quote:'合成条文。',
     article:args.fragment_id[0]==='0'?'第一千零六十五条':'第一千零六十三条',fragment_role:'article_candidate',ambiguous:false}}}};
  }});
 assert.equal(run.finalText,'保留清单。');
 assert.doesNotMatch(notes[2],/核心依据够用就直接交付/);
 assert.ok(notes[2].includes(nextRef));assert.ok(!notes[2].includes(record_id));
 assert.match(notes[3],/核心依据够用就直接交付/);assert.equal(reads.length,2);
});

test('a new standalone consultation can load the full workbench on demand without replacing messages',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'qx-consult-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const prompt='一般来说，什么是保证合同？签字前需要注意什么？';
 const extra='mcp__qx_legal__read_case_material',expand='qx_load_workbench_tools';
 const ordinary='task-'+'1'.repeat(32);
 async function run(q,caseId=ordinary){
  const offers=[];
  const result=await runAgent({workspace:dir,skillsRoot:resolve(import.meta.dirname,'../../config/skills'),provider:'deepseek-official',
   caseId,prompt:q,tools:[search,read,extra,'mcp__windows__FileSystem','knowledge_start'].map(describe),
   async respond(options){
    offers.push(options.tools.map(t=>t.name));
    assert.ok(options.messages.some(m=>m.source?.kind==='user'&&m.content[0].text===q));
    if(offers.length===1&&offers[0].includes(expand)){
     assert.equal(JSON.stringify(options.messages).includes('不能仅凭签字位置'),q===prompt);
    }
    if(offers.length===1&&offers[0].includes(expand))return {blocks:[{type:'tool-call',name:expand,id:'expand',arguments:'{}'}]};
    return text('完整保留的合成回复');
   },async execute(){assert.fail('no external execution');}});
  assert.equal(result.finalText,'完整保留的合成回复');
  return offers;
 }
 const offers=await run(prompt);
 assert.equal(offers.length,2);
 assert.ok([search,read,'knowledge_start','skill'].every(name=>offers[0].includes(name)));
 assert.ok(!offers[0].includes(extra)&&!offers[0].includes('mcp__windows__FileSystem'));
 assert.ok(offers[1].includes(extra)&&offers[1].includes('mcp__windows__FileSystem'));
 for(const q of ['劳动合同试用期最长多久？','婚前财产公证要带什么？'])assert.ok((await run(q))[0].includes(expand));
 for(const [q,caseId] of [[prompt,'34b501ab-c232-42fd-a856-cf085bcffe2f'],['请结合附件核对保证合同，列出注意事项'],
  ['一般来说，签保证合同有哪些风险？本金为十万元，已在诉讼中'],['按上文继续整理婚前财产清单'],
  ['我签了保证合同，保证期间一般有多久？'],['帮我写一份婚前财产协议，通常包括哪些内容？']]){
  const [first]=await run(q,caseId);
  assert.ok(first.includes(extra)&&!first.includes(expand),q);
 }
});

test('only a standalone consultation gets low effort, restored on expansion, follow-up or failure',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'qx-effort-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const simple='一般来说，什么是保证合同？',complex='请查阅本案附件，逐条核对付款比例并计算两份协议的差额。';
 async function run({prompt=simple,followups=[],reasoningEffort,defaultEffort,expand,fail,caseId='inbox'}={}){
  const efforts=[];
  const result=await runAgent({workspace:dir,skillsRoot:resolve(import.meta.dirname,'../../config/skills'),provider:'deepseek-official',
   model:'deepseek-flash',reasoningEffort,defaultEffort,caseId,prompt,followups,tools:[search,read].map(describe),
   async respond(options){
    efforts.push(options.reasoningEffort);
    if(efforts.length===1&&fail)throw Error('synthetic connection reset');
    if(efforts.length===1&&expand)return {blocks:[{type:'tool-call',name:'qx_load_workbench_tools',arguments:'{}',id:'switch'}]};
    return text('合成回答 '+efforts.length);
   },async execute(){assert.fail('no external calls');}});
  assert.equal(result.termination,'completed');
  return efforts;
 }
 assert.deepEqual(await run({reasoningEffort:'high',followups:[complex]}),['low','high']);
 assert.deepEqual(await run({expand:true}),['low','high']);
 assert.deepEqual(await run({fail:true,followups:[complex]}),['low','high']);
 assert.deepEqual(await run({caseId:'case-bound'}),['high']);
 assert.deepEqual(await run({prompt:complex}),['high']);
 assert.deepEqual(await run({prompt:'请深入分析，什么是保证合同？'}),['high']);
 assert.deepEqual(await run({prompt:'我司已经违约，保证合同有哪些补救办法？'}),['high']);
 assert.deepEqual(await run({prompt:'什么是保证合同？请结合债务人破产和主债权转让论证。'}),['high']);
 assert.deepEqual(await run({prompt:'什么是保证合同？用高思考模式。'}),['high']);
 for(const prompt of ['什么是婚前财产？','婚前财产公证要带什么？','结婚前有哪些法律注意事项？'])
  assert.deepEqual(await run({prompt}),['low'],prompt);
 for(const prompt of ['什么是保证合同？我给朋友签了担保，他没还款，能否拒付？',
  '婚前买房涉及父母出资、共同还贷和房产加名，有哪些注意事项？',
  '婚前共同买房出资五十万元，离婚如何处理？',
  '婚前财产准备清单，房子是我父母出资买的，写在他名下，该怎么办？',
  '什么是保证合同？主债权转让后原保证人是否免责？请简短说明。',
  '签保证合同需要注意什么？债务人破产，保证人放弃抗辩，简要说明。',
  '请核对本案的保证合同和付款条件，列出缺失的证据清单。'])
  assert.deepEqual(await run({prompt}),['high'],prompt);
 assert.deepEqual(await run({reasoningEffort:'max'}),['max']);
 assert.deepEqual(await run({reasoningEffort:'off'}),['off']);
 assert.deepEqual(await run({defaultEffort:'max'}),['max']);
 assert.deepEqual(await run({defaultEffort:'off'}),['off']);
});

test('short advice keeps low effort through drafting and condenses only the verified closing notice',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'qx-draft-step-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const simple='一般来说，什么是保证合同？签字前需要注意什么？请用通俗的话简短说明。';
 const list='想给准备结婚的两个人一份婚前财产和公证准备清单，有哪些法律上的注意事项？';
 async function run({prompt=simple,caseId='inbox',articles=[681,685,687],edit,effort='high',expand=false,follow=false,extra=false,omitKey=false,brief=false}={}){
  const efforts=[],inputs=[];
  const r=await runAgent({workspace:dir,skillsRoot:resolve(import.meta.dirname,'../../config/skills'),provider:'deepseek-official',
   model:'deepseek-flash',reasoningEffort:effort,caseId,prompt,tools:[search,read].map(describe),
   followups:follow?['结合本案补充协议和保证书逐一核对付款冲突。']:[],
   async respond(o){
    efforts.push(o.reasoningEffort);inputs.push(o.messages);
    if(efforts.length===1)return {blocks:articles.map(n=>call(read,n).blocks[0])};
    if(efforts.length===2&&expand)return {blocks:[{type:'tool-call',name:'qx_load_workbench_tools',id:'switch',arguments:'{}'}]};
    if(efforts.length===2&&extra)return call(read,686);
    return text('原回答和原件保留。');
   },
   async execute(name,{query}){
    const n=query.slice(2),article='第'+n+'条',quote=article+' 合成资料。';
    const native_ref={title:'中华人民共和国民法典',article,quote,fragment_role:'article_candidate',ambiguous:false,citation_id:n.padStart(64,'c')};
    const receipt={kind:'law',scope:'public_law',receipt_sha256:n.padStart(64,'d'),native_ref,
     coverage:{start:0,end:quote.length,fragment_start:0,fragment_end:quote.length,next:null},quality:{context:{},flags:[],relations:[]}};
    if(n==='687')edit?.(receipt);
    return {is_error:false,result:{state:'read',receipt,citation_label:'LAW:'+native_ref.citation_id,
     excerpt_request:omitKey?undefined:'【摘录:'+receipt.receipt_sha256.slice(-12)+'】'}};
   }});
  assert.equal(r.termination,'completed');assert.equal(r.finalText,'原回答和原件保留。');
  assert.equal(inputs[1].filter(m=>m.role==='tool').length,articles.length);
  assert.ok(inputs[1].some(m=>m.content.some(b=>b.text===prompt)));
  const hint=inputs[1].findLast(m=>m.source?.kind==='qx-knowledge-budget')?.content[0].text||'';
  assert.equal(hint.startsWith('核心原文已读。'),brief,prompt);
  if(brief){
   assert.ok(hint.length<150,hint);
   if(prompt===list)assert.match(hint,/个人财产.*书面.*公证.*建议/u);
   else{
    assert.equal(hint.includes('681条'),articles.includes(681));
    assert.equal(hint.includes('两种触发'),articles.includes(681));
    assert.match(hint,/685条.*书面.*687条.*一般保证.*前.*拒绝.*例外.*范围.*期间/u);
   }
   assert.match(hint,/已读条号.*原文/u);
   assert.ok(inputs[1].filter(m=>m.role==='tool').every(m=>m.content[0].text.includes('合成资料')));
  }
  if(follow)assert.ok(inputs.at(-1).some(m=>m.role==='assistant'&&m.content.some(b=>b.text==='原回答和原件保留。')));
  return efforts;
 }
 assert.deepEqual(await run({follow:true,brief:true}),['low','low','high']);
 assert.deepEqual(await run({prompt:'签保证合同时需要注意什么？请简短说明。',articles:[685,687],brief:true}),['low','low']);
 // The broad question includes debt. Two property provisions no longer authorize a short draft.
 assert.deepEqual(await run({prompt:list,articles:[1065,1063]}),['low','low']);
 assert.deepEqual(await run({expand:true,brief:true}),['low','low','high']);
 assert.deepEqual(await run({extra:true,brief:true}),['low','low','low']);
 assert.deepEqual(await run({articles:[681,685]}),['low','low']);
 assert.deepEqual(await run({omitKey:true}),['low','low']);
 assert.deepEqual(await run({caseId:'case-bound'}),['high','high']);
 assert.deepEqual(await run({prompt:'请完整读取本案，核对保证合同以及付款条件和补充约定的冲突。'}),['high','high']);
 assert.deepEqual(await run({prompt:'签保证合同需要注意什么？借款人失联了，债权人要我先赔，请简短说明。'}),['high','high']);
 assert.deepEqual(await run({prompt:list,articles:[1063]}),['low','low']);
 assert.deepEqual(await run({prompt:'什么是保证合同？签字时谁负举证责任？请详细说明。'}),['low','low']);
 assert.deepEqual(await run({prompt:'签保证合同时，一般保证和连带责任保证有什么区别？请简短说明。',articles:[685,687]}),['low','low']);
 assert.deepEqual(await run({effort:'max'}),['max','max']);
 assert.deepEqual(await run({effort:'low'}),['low','low']);
 for(const edit of [r=>r.coverage.next=3,r=>r.native_ref.ambiguous=true,r=>r.quality.flags=['draft'],
    r=>r.quality.official_comparison={comparison:'different'},r=>r.quality.context.conduct_date='2025-01-01',
    r=>r.quality.relations=[{relation:'amends'}],r=>r.native_ref.title='其他法'])
  assert.deepEqual(await run({edit}),['low','low']);
});

test('short consultations stop discovery on diminishing returns only after a complete, ordinary law read',()=>{
 const receipt={kind:'law',receipt_sha256:'a'.repeat(64),native_ref:{quote:'合成原文',article:'第一条',fragment_role:'article_candidate',ambiguous:false},
  coverage:{start:2,end:8,fragment_start:2,fragment_end:8,next:null},quality:{context:{},flags:[],relations:[]}};
 function replay(r,brief=true){
  const p=createKnowledgeProgress();
  for(let step=1;step<=4;step++){
   const callId='c'+step,sessionId='synthetic',data=step===2?{state:'read',receipt:r}:{state:'ready',matches:step===1?[{id:'hit'}]:[]};
   p.observe({type:'tool/call',seq:step*3,sessionId,data:{turn:1,step,callId,name:step===2?read:search,arguments:'{}'}});
   p.observe({type:'tool/result',seq:step*3+1,sessionId,sourceEventSeqs:[step*3],data:{turn:1,step,message:{role:'tool',source:{kind:'tool',callId},
    toolCallId:callId,content:[{type:'text',text:JSON.stringify(data)}]}}},'task-test',brief);
   p.observe({type:'step/end',data:{step}},undefined,brief);
   if(step<=3)assert.equal(p.mode,'open');
  }
  return p;
 }
 const quick=replay(receipt);assert.equal(quick.mode,'read');assert.ok(quick.deny(search,{}));assert.equal(quick.deny(read,{offset:3}),undefined);
 quick.expand();assert.equal(quick.mode,'open');assert.equal(quick.deny(search,{query:'另一项待查依据'}),undefined);
 const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format();
 assert.equal(replay({...receipt,quality:{...receipt.quality,context:{query_date:today}}}).mode,'read');
 assert.equal(replay(receipt,false).mode,'open');
 for(const patch of [{coverage:{...receipt.coverage,next:{offset:5}}},{coverage:{...receipt.coverage,start:3}},
  ...[{context:{conduct_date:today}},{context:{query_date:'2021-02-01'}},{context:{region:'浙江'}},
   {relations:[{relation:'amends'}]},{missing_attachment_count:1},{flags:['older_wording_incomplete_for_current_rule']}]
   .map(overrides=>({quality:{...receipt.quality,...overrides}})),
  {native_ref:{...receipt.native_ref,ambiguous:true}},{receipt_sha256:''}]){
  assert.equal(replay({...receipt,...patch}).mode,'open');
 }
});

test('later questions keep both sides of the original exchange and the full tool set',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'qx-history-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const first='一般咨询，什么是保证合同？',reply='第一轮分析原文，包括例外、限制与操作步骤。',second='合同有哪些形式？';
 const extra='mcp__qx_legal__read_case_material',expand='qx_load_workbench_tools';
 let count=0;
 const result=await runAgent({workspace:dir,skillsRoot:resolve(import.meta.dirname,'../../config/skills'),provider:'deepseek-official',
  caseId:'inbox',prompt:first,followups:[second],tools:[search,read,extra].map(describe),
  async respond(options){
   const names=options.tools.map(x=>x.name);
   if(++count===1){assert.ok(names.includes(expand)&&!names.includes(extra));return text(reply);}
   assert.ok(names.includes(extra)&&!names.includes(expand));
   assert.deepEqual(options.messages.flatMap(m=>m.content.filter(b=>b.type==='text').map(b=>b.text))
    .filter(q=>[first,reply,second].includes(q)),[first,reply,second]);
   return text('第二轮补充。');
  },async execute(){assert.fail('no execution');}});
 assert.equal(result.finalText,'第二轮补充。');
 assert.deepEqual(result.events.filter(e=>e.type==='assistant/message').map(e=>e.data.message.content[0].text),[reply,'第二轮补充。']);
});

test('workflow, attachment, prior header, reassigned project and non-DeepSeek turns keep their original permissions',()=>{
 const hooks=new Map(),session={id:'synthetic'};
 let workflow=false,revision=0,provider='deepseek-official',allowed,loader,removed;
 const tools={get:()=>true,restrict:({allow})=>{allowed=allow;return ()=>{allowed=null;};},
  register(tool){loader=tool;return ()=>{loader=null;};}};
 const agent={session,model:{current:()=>({provider})},ctx:{tools,systemPrompt:{context:()=>()=>{removed=true;}}}};
 const message={source:{kind:'user'},role:'user',content:[{type:'text',text:'什么是保证合同？'}]};
 installKnowledgeProgress({on:(name,fn)=>hooks.set(name,fn),bail:()=>({project:'inbox',revision})},()=>workflow);
 const emit=type=>hooks.get('session/event')(session,{type,data:{turn:1}});
 const claim=(msg=message)=>hooks.get('agent/inbox/claimed')({agent,message:msg,turn:1});
 const full=msg=>{emit('turn/start');claim(msg);assert.ok(!allowed&&!loader);emit('turn/end');};
 workflow=true;full();workflow=false;
 revision=1;full();revision=0;
 provider='other';full();provider='deepseek-official';
 session.requestHeader=()=>({});full();session.requestHeader=()=>null;
 full({...message,content:[...message.content,{type:'file',name:'补充协议.pdf'}]});
 emit('turn/start');claim();assert.ok(allowed&&loader);
 claim();assert.ok(!allowed&&removed);emit('turn/end');assert.ok(!loader);
 emit('turn/start');claim();assert.ok(allowed&&loader);
 emit('turn/end');assert.ok(!allowed&&!loader);
});

test('signing consultation checks formation and exceptions before suggesting closure, with one bounded supplement',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'qx-coverage-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const notes=[],requests=[];
 const run=await runAgent({workspace:dir,skillsRoot:resolve(import.meta.dirname,'../../config/skills'),provider:'deepseek-official',
  caseId:'inbox',prompt:'一般来说，什么是保证合同？签字前需要注意什么？请简短说明。',tools:[read,search].map(describe),
  async respond(options){
   const messages=options.messages.filter(m=>m.source?.kind==='qx-knowledge-budget');
   notes.push(messages.map(m=>m.content[0].text));
   const step=notes.length;
   return step<5?call(step===2?search:read,step):text('保留合成答复。');
  },async execute(name,args){
   if(name===search)return {is_error:false,result:{state:'ready',matches:[{}],context:{}}};
   const i=requests.length;requests.push(args.query);
   const article=['第六百八十一条','第６８５条','第六百八十七条'][i];
   return {is_error:false,result:{state:'read',receipt:{kind:'law',receipt_sha256:String(i).repeat(64),
    native_ref:{quote:article+' 合成条文。'+(i===2?'但是法律另有规定的除外。':''),title:'中华人民共和国民法典',article,fragment_role:'article_candidate',ambiguous:false},
    coverage:{start:1,end:5,fragment_start:1,fragment_end:5,next:null},quality:{context:{},flags:[],relations:[]}}}};
  }});
 assert.equal(run.termination,'completed');assert.equal(requests.length,3);
 assert.match(notes[1].at(-1),/685条.*687条/u);
 assert.doesNotMatch(notes[1].at(-1),/立即交付/u);
 assert.deepEqual(notes[2],notes[1]); // Search candidates alone must not prompt early delivery.
 assert.deepEqual(notes[3],notes[1]);
 assert.equal(notes.at(-1).filter(n=>n.includes('685条')).length,1);
 assert.match(notes.at(-1).at(-1),/直接交付/u);
 assert.match(notes.at(-1).at(-1),/例外/u);
 assert.match(notes.at(-1).at(-1),/按条号.*核对/u);
 assert.doesNotMatch(notes.at(-1).at(-1),/复制.*excerpt_request/u);
});

test('the first batch covers a requested definition without adding it to signing-only or unrelated questions',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'qx-definition-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const both='保证合同是什么？签字前需要注意什么？请简短说明。';
 for(const [prompt,expected,complete] of [[both,[681,685,687],true],['一般来说，什么是保证合同？签字前需要注意什么？请简短说明。',[681,685,687]],
    ['保证合同什么意思？签字前需要注意什么？',[681,685,687]],
    ['保证合同是什么时候成立的？签字前需要注意什么？',[685,687]],
    ['保证合同是什么？签字前要注意什么？请详细说明，不要简答。',[681,685,687],true],
    ['签保证合同前，简要说说一般保证的法定例外有哪些？',[685,687],true],
    ['一般来说，签保证合同前，简要说明谁举证和谁可以放弃拒绝权？',[685,687],true],
    ['签订保证合同需要注意什么？',[685,687]],['什么是保证合同？',[681]],['婚前财产公证要带什么？',[]]]){
  let step=0,first,notice;
  const withIndex=prompt===both;
  const run=await runAgent({workspace:dir,skillsRoot:resolve(import.meta.dirname,'../../config/skills'),provider:'deepseek-official',
   caseId:'inbox',prompt,tools:(withIndex?[read,search,'knowledge_start']:[read,search]).map(describe),
   async respond({messages}){
    if(!step++){
     first=messages.flatMap(m=>m.content.map(block=>block.text)).join('\n');
     return {blocks:[685,687,681].map(n=>call(read,n).blocks[0])};
    }
    notice=messages.findLast(m=>m.source?.kind==='qx-knowledge-budget')?.content[0].text;
    return text('保留合成正文。');
   },async execute(name,{query}){
    const n=query.slice(2),article='第'+n+'条';
    return {is_error:false,result:{state:'read',receipt:{kind:'law',receipt_sha256:n.padStart(64,'0'),
     native_ref:{title:n==='681'&&!complete?'合成法':'民法典',article,quote:article+' 合成条文。',fragment_role:'article_candidate',ambiguous:false},
     coverage:{start:0,end:10,fragment_start:0,fragment_end:10,next:null},quality:{context:{},flags:[],relations:[]}}}};
   }});
  assert.equal(run.finalText,'保留合成正文。');
  if(withIndex)assert.match(first,/先调用 knowledge_start.*第681条/u);
  else assert.doesNotMatch(first,/knowledge_start|核对索引/u);
  assert.deepEqual([...first.matchAll(/第(681|685|687)条/g)].map(m=>Number(m[1])),expected,prompt);
  if(expected.includes(681)&&!complete)assert.match(notice,/尚缺.*第681条/);
  else assert.doesNotMatch(notice,/签署要点尚缺/);
  if(prompt===both){
   assert.match(notice,/约150字.*按条号.*核对/u);
   assert.match(notice,/保证人.*债权人.*债务人.*例外.*不逐项/u);
   assert.match(notice,/只提示.*法定例外.*不.*归类/u);
   assert.doesNotMatch(notice,/复制.*excerpt_request/u);
  }else assert.doesNotMatch(notice,/按条号.*核对|约150字|不逐项/u);
 }
});

test('newly discovered case work can reopen retrieval after the consultation has stopped searching',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'qx-resume-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const extra='mcp__qx_legal__read_case_material',calls=[],notices=[];
 const result=await runAgent({workspace:dir,skillsRoot:resolve(import.meta.dirname,'../../config/skills'),provider:'deepseek-official',
  caseId:'inbox',prompt:'一般咨询，什么是保证合同？',tools:[read,search,extra].map(describe),
  async respond(options){
   notices.push(options.messages.findLast(m=>m.source?.kind==='qx-knowledge-budget')?.source.summary);
   const step=notices.length;
   if(step===1)return call(read,step);
   if(step===4)return {blocks:[{type:'tool-call',id:'expand',name:'qx_load_workbench_tools',arguments:'{}'}]};
   if(step===5)assert.ok(options.tools.some(t=>t.name===extra));
   return step<6?call(search,step):text('已重新查找本案依据。');
  },async execute(name,args){
   calls.push(args.query);
   if(name===read)return {is_error:false,result:{state:'read',receipt:{kind:'law',receipt_sha256:'a'.repeat(64),
    native_ref:{quote:'合成原文',article:'第一条',fragment_role:'article_candidate',ambiguous:false},
    coverage:{start:1,end:5,fragment_start:1,fragment_end:5,next:null},quality:{context:{},flags:[],relations:[]}}}};
   return {is_error:false,result:{state:'ready',matches:[]}};
  }});
 assert.equal(result.termination,'completed');assert.equal(result.finalText,'已重新查找本案依据。');
 assert.equal(notices[1],'一般咨询原文已读');assert.equal(notices[3],'本轮资料读取预算');
 assert.deepEqual(calls,['查询1','查询2','查询3','查询5']);
});

test('the DeepSeek guard covers locally registered tools and is released with its turn',async()=>{
 const hooks=new Map(),guards=new Set(),signal=new AbortController().signal;
 installKnowledgeProgress({on:(name,fn)=>hooks.set(name,fn)});
 const session={requestHeader:()=>({config:{provider:'deepseek-official'}})};
 const tools={guard(fn){guards.add(fn);return ()=>guards.delete(fn);}};
 const agent={session,ctx:{tools}};
 const emit=(type,data)=>hooks.get('session/event')(session,{type,data});
 const denied=name=>[...guards].some(g=>g({name}));
 emit('turn/start',{turn:1});
 await hooks.get('agent/pre-step')({agent,step:1,signal},async()=>({kind:'enter',messages:[]}));
 for(let step=1;step<=10;step++){
  const callId='tool-'+step;
  emit('tool/call',{step,callId,name:step<=8?search:read,arguments:JSON.stringify({query:callId})});
  emit('tool/result',{step,message:{toolCallId:callId,content:[{type:'text',text:'{"state":"ready","matches":[]}'}]}});
  emit('step/end',{step});
  if(step===8){
   assert.ok(denied(search)&&denied('mcp__qx_knowledge__search_knowledge')&&denied('mcp__qx_knowledge__list_knowledge'));
   assert.ok(!denied(read)&&!denied('agent_local'));
  }
 }
 assert.equal(guards.size,1);assert.ok(denied(read)&&denied('agent_local'));
 const decision=await hooks.get('tools/pre-execute')({agent,name:'agent_local',signal},()=>assert.fail('no approval in the final step'));
 assert.equal(decision.kind,'deny');
 emit('turn/end',{turn:1});assert.equal(guards.size,0);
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
 assert.match(step.messages[0].content[0].text,/区分失败.*零命中.*不自行合计/);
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
test('spoken pre-marriage checklists get one scoped prompt for missing sources and keep risk notes visible',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'qx-wedding-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const prompt='结婚之前，比如说财产公证，给一份列表儿清单，还有什么法律上的注意事项？';
 const inputs=[];
 const r=await runAgent({workspace:dir,skillsRoot:resolve(import.meta.dirname,'../../config/skills'),provider:'deepseek-official',
  caseId:'inbox',model:'deepseek-flash',reasoningEffort:'high',prompt,tools:[read,search].map(describe),
  async respond({reasoningEffort,messages}){
   assert.equal(reasoningEffort,'low');
   inputs.push(messages);
   if(inputs.length===1)return {blocks:[1062,1063,1065].map(n=>call(read,n).blocks[0])};
   if(inputs.length===2)return call(read,1064);
   return text('双方可以互查征信报告。婚前债务一律由配偶举证。');
  },async execute(name,{query}){
   const n=query.slice(2),article='第'+n+'条',quote=article+' 模拟。',citation_id=n.padStart(64,'c');
   return {is_error:false,result:{state:'read',citation_label:'LAW:'+citation_id,receipt:{kind:'law',scope:'public_law',receipt_sha256:n.padStart(64,'a'),
    native_ref:{title:'中华人民共和国民法典',article,citation_id,quote,fragment_role:'article_candidate',ambiguous:false},
    coverage:{start:0,end:quote.length,fragment_start:0,fragment_end:quote.length,next:null},quality:{context:{},flags:[],relations:[]}}}};
  }});
 assert.equal(r.termination,'completed');
 const context=inputs[0].flatMap(m=>m.content.map(b=>b.text)).join('\n');
 assert.match(context,/第1064条/);assert.match(context,/第33条/);assert.match(context,/□/);
 const notes=inputs.at(-1).filter(m=>m.source?.kind==='qx-knowledge-budget'&&m.content[0].text.includes('尚缺'));
 assert.equal(notes.length,1);assert.match(notes[0].content[0].text,/第1064条/);
 assert.doesNotMatch(notes[0].content[0].text,/尚缺[^。]*1065条/u);
 assert.match(r.finalText,/适用条件待核/);assert.match(r.finalText,/书面同意/);
 assert.doesNotMatch(r.finalText,/尚未完整核对[^。]*1064条/u);
});

test('a new issue raised in the draft can trigger one revision through the same scoped provider',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'qx-revise-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 for(const persist of [true,false]){
  let steps=0,advice;
  const reply='婚前财产协议必须公证。';
  const r=await runAgent({workspace:dir,skillsRoot:resolve(import.meta.dirname,'../../config/skills'),provider:'deepseek-official',
   caseId:'inbox',model:'deepseek-flash',reasoningEffort:'high',prompt:'什么是婚前财产？',tools:[read,search].map(describe),
   async respond({messages}){
    if(++steps===1)return call(read,1063);
    if(steps===2)return text(reply);
    advice=messages.at(-1).content[0].text;
    return text(persist?reply:'办理公证的材料请向办理机构确认。');
   },async execute(){
    const article='第一千零六十三条',quote=article+' 合成。',citation_id='1'.repeat(64);
    return {is_error:false,result:{state:'read',citation_label:'LAW:'+citation_id,receipt:{kind:'law',scope:'public_law',receipt_sha256:'2'.repeat(64),
      native_ref:{title:'民法典',article,citation_id,quote,fragment_role:'article_candidate',ambiguous:false},
      coverage:{start:0,end:quote.length,fragment_start:0,fragment_end:quote.length,next:null},quality:{context:{},flags:[],relations:[]}}}};
   }});
  assert.equal(r.termination,'completed');assert.equal(steps,3);
  assert.match(advice,/公证.*核实/u);
  if(persist)assert.match(r.finalText,/适用条件待核/u);
  else assert.equal(r.finalText,'办理公证的材料请向办理机构确认。');
 }
});
