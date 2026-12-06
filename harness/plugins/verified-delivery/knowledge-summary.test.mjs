import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {guardStream} from './core.mjs';
import {answerReferences} from '../knowledge/history.mjs';
import {correctLawCallCounts,knowledgeDeliveryTurn,reportsBudgetAsEmpty,reportsSearchContradiction,stoppedKnowledgeAnswer,omittedDateInventory} from './knowledge-summary.mjs';

test('the law tool tally changes only the two misstated numbers in the current-turn account',()=>{
 const counts={search_law:5,read_law:7};
 const example='第一项修改范围待核。其后是否再修改：本次仅检索3份库内文档、8次查询，未能确认。\n- 法库：`search_law` 5次（条号候选1次）；`read_law` 6次（另保留第六条）。';
 assert.equal(correctLawCallCounts(example,counts),example.replace('8次查询','5次查询').replace('6次（另','7次（另'));
 assert.equal(correctLawCallCounts('本轮法库查询了8次。本轮调用 read_law 6次。',counts),'本轮法库查询了5次。本轮调用 read_law 7次。');
 const unchanged=['如果本次法库查询8次，结果待核。','上次法库查询8次。','法库：计划 read_law 6次。','本次法库查询至少8次。','法库：read_law 6次成功，1次失败。','> 本次法库查询8次。',
  '原告称本次法库查询8次。','“本次法库查询8次”','`本次法库查询8次`','```\n本次法库查询8次。\n```','例句如下：\n「本次法库查询8次。」 LAW:'+'a'.repeat(64),'[本次法库查询8次](https://example.test)','法库：共检索3份文档、返回8条候选。'].join('\n');
 assert.equal(correctLawCallCounts(unchanged,counts),unchanged);
 for(const line of ['未确认本次法库查询8次。','本次法库查询8次这一说法尚待核实。','原文如下：\n本次法库查询8次。'])assert.equal(correctLawCallCounts(line,counts),line);
 assert.equal(correctLawCallCounts(example,undefined),example);
});

test('missing or duplicate native evidence and partial, failed or compacted projections cannot certify a law call tally',()=>{
 const q={role:'user',source:{kind:'user'},content:[]};
 const call={role:'assistant',content:[{type:'tool-call',id:'s',name:'mcp__qx_knowledge__search_law',arguments:'{}'}]};
 const tool={role:'tool',toolCallId:'s',source:{kind:'tool',callId:'s'},content:[{type:'text',text:JSON.stringify({state:'ready',matches:[]})}]};
 const audit={consultedLibrary:true,lawCallCount:1,returnedLawSearches:1,returnedLawReads:0};
 const check=(msgs,a=audit)=>knowledgeDeliveryTurn({messages:[q,...msgs],tools:[{}]},a)?.lawCounts;
 assert.deepEqual(check([call,tool]),{search_law:1,read_law:0});
 assert.equal(check([call,tool],{...audit,lawCallCount:2}),undefined);
 assert.equal(check([call,tool],{consultedLibrary:true,returnedLawSearches:1}),undefined);
 for(const incomplete of [[call],[tool],[call,call,tool],[call,tool,tool],[call,{...tool,isError:true}],
  [call,{...tool,source:{kind:'user'}}],[call,{...tool,content:[{type:'text',text:'{}'}]}]])assert.equal(check(incomplete),undefined);
});

test('a wide original omits only the separate registered-range receipt from the available evidence',async()=>{
 const {pendingProvisionNotes}=await import('./knowledge-summary.mjs');
 const pending={title:'合成修正案',position:'第二项',locator:{offset:10,limit:100}};
 assert.deepEqual(pendingProvisionNotes({pendingRelatedReads:[pending,pending,{...pending,title:'[伪造](https://example.test)'}]}),
  ['《合成修正案》第二项已含在本轮较宽的原文读取范围内，该项登记范围的独立收据仍待补读。']);
 assert.deepEqual(pendingProvisionNotes({}),[]);
});

test('a completed law search cannot be reported as a budget-denied zero in the frozen model table',()=>{
 const positive={returnedLawSearches:3,budgetBlocks:0};
 const row='| 12、13 | search_law 条号检索、要素检索 | 失败 | 达本轮知识预算上限，0 候选 |';
 assert.equal(reportsSearchContradiction(row,positive),true);
 assert.equal(reportsSearchContradiction(row,{budgetBlocks:2}),true);
 assert.equal(reportsSearchContradiction(row,{}),false);
 for(const text of ['本次法规查询成功，返回0条候选。','项目预算不足，0个候选人。',
   '法规检索未超过预算，返回0条候选。','| search_law | 成功 | 有候选 |\n项目预算不足，0 候选'])
  assert.equal(reportsSearchContradiction(text,positive),false,text);
 for(const text of ['「法规查询因超过预算，0条候选」 LAW:'+'a'.repeat(64),'~~~\n'+row+'\n~~~'])
  assert.equal(reportsSearchContradiction(text,positive),false,text);
});

test('a counted budget failure is distinct from a successful zero, a negation and another table row',()=>{
 for(const text of ['失败，达本轮知识预算上限，0 候选','| 预算拦截 | 0 条候选 |','因超过预算，返回零条候选',
   '甲查询成功，返回0条候选，乙查询因预算拦截，0条候选。'])
  assert.equal(reportsBudgetAsEmpty(text),true,text);
 for(const text of ['本次未超过预算，返回0条候选','预算充足，返回0条候选','预算拦截，候选数未知，不等于0条候选',
   '一次因预算拦截。另一查询成功，返回0条候选','| 预算拦截 | 未返回 |\n| 成功 | 0 条候选 |','| 2 | 地方性法规（同上限定） | 0 条 |',
   '不能把“超出预算，0条候选”当成工具返回。','不是因预算受限，0条候选来自成功查询。'])
  assert.equal(reportsBudgetAsEmpty(text),false,text);
});

const scope={project:'case-a',revision:3},ref='LAW:'+'a'.repeat(64),receipt={kind:'law',receipt_sha256:'b'.repeat(64),native_ref:{citation_id:ref.slice(4)}};
const question={role:'user',source:{kind:'user'},content:[{type:'text',text:'行为分别发生在2024年2月和3月，请核对修正关系。'}]};
const call={role:'assistant',content:[{type:'tool-call',name:'mcp__qx_knowledge__read_law',id:'t',arguments:'{}'}]};
const result={role:'tool',toolCallId:'t',source:{kind:'tool',callId:'t'},content:[{type:'text',text:JSON.stringify({state:'read',citation_label:ref,receipt})}]};
const notice={role:'user',source:{kind:'qx-knowledge-budget',form:'notice',summary:'本轮资料读取收尾',binding:scope},content:[]};
const source={kind:'law',reference:ref,text:'第一百六十五条 合成旧条文。',title:'合成刑法',scope,quality:{flags:['older_wording_incomplete_for_current_rule'],
  relations:[{relation:'amends',source_title:'合成修正案',source_position:'第一项',official_snapshot_sha256:'c'.repeat(64)}]}};
async function run({messages=[question,call,result,notice],read=async()=>source,bind=async()=>scope,access=async()=>true,reason='tool-calls'}={}){
 const options={sessionId:'test-session',tools:[],messages,signal:new AbortController().signal};
 const next=async function*(){yield {type:'text-delta',index:0,text:'模型暂稿'};yield {type:'usage',usage:{}};yield {type:'finish',reason:{kind:reason}};};
 const chunks=await Array.fromAsync(guardStream(options,next,'unused',bind,read,access));
 return {text:chunks.filter(c=>c.type==='text-delta').map(c=>c.text).join(''),reason:chunks.at(-1).reason.kind,usage:chunks.filter(c=>c.type==='usage').length};
}

test('a single fullwidth divider after a quoted original binds only its adjacent complete receipt',async()=>{
 const {resolveExcerptRequests}=await import('./knowledge-summary.mjs');
 const turn={reads:new Map([[ref,{reference:ref,receipt}]]),requests:new Map()};
 const line='- 行为日｜范围待核｜「'+source.text+'」｜'+ref;
 const run=(text,checked=source)=>resolveExcerptRequests(text,turn,{sessionId:'s'},scope,async()=>checked);
 assert.equal((await run(line)).text,line.replace('」｜','」 '));
 for(const other of [line.replace('」｜','」|'),line.replace('」｜','」｜另段｜'),line.replace(ref,ref.slice(0,-1)),
  '```\n'+line+'\n```',line.replace(source.text,'改写原文'),line.replace(ref,'['+ref+'](https://example.test)')]){
  assert.equal((await run(other)).text,other);
 }
 assert.equal((await run(line,{...source,scope:{project:'foreign',revision:3}})).text,line);
});

test('an unread conduct date is disclosed only with the current case material and checked provision',async t=>{
 const root=await mkdtemp(join(tmpdir(),'qx-missing-date-'));
 t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}));
 await mkdir(join(root,'.qx-materials'));
 const path='案件.txt',data='分别以2025年1月2日和4月5日为行为日。';
 await writeFile(join(root,path),data);
 const db=new DatabaseSync(join(root,'.qx-materials','index.sqlite'));
 const material={case_id:scope.project,path,sha256:createHash('sha256').update(data).digest('hex'),material_version:1};
 db.exec('CREATE TABLE legal_material_links(case_id TEXT,path TEXT,sha256 TEXT,version INTEGER)');
 db.prepare('INSERT INTO legal_material_links VALUES(?,?,?,1)').run(scope.project,path,material.sha256);db.close();
 const day='2025-04-05',article='第六条',claim=day+' 的行为已构成犯罪。';
 const model=async function*(){
  const text=claim+'\n\n「'+source.text+'」 '+ref;
  yield {type:'text-delta',index:0,text};yield {type:'block-end',index:0,block:{type:'text',text}};
  yield {type:'finish',reason:{kind:'stop'}};
 };
 async function deliver(m=material,recheck=async()=>({...source,native_ref:{article}})){
  const audit=()=>({consultedLibrary:true,binding:scope,pendingConductReads:[
   {conduct_date:day,anchor_reference:ref,material:m,title:source.title,article}]});
  const out=await Array.fromAsync(guardStream({sessionId:'s',messages:[question,call,result],tools:[]},model,root,
   async()=>scope,recheck,async()=>true,audit));
  return out.filter(e=>e.type==='text-delta').map(e=>e.text).join('');
 }
 const good=await deliver();assert.match(good,/2025-04-05.+第六条.+尚未读回/);assert(!good.includes(claim));
 assert.deepEqual(answerReferences(good).get(ref),[source.text]);
 const foreign=await deliver({...material,case_id:'outside'});assert(!foreign.includes(day)&&!foreign.includes(ref));
 const lost=await deliver(material,async()=>{throw Error('corrupt original')});assert(!lost.includes(claim)&&!lost.includes(article));
 await writeFile(join(root,path),'更换后的材料');
 const stale=await deliver();assert(!stale.includes(day)&&!stale.includes(ref));
});
test('reserved step delivers only a rechecked verbatim excerpt with a fixed answer reference',async()=>{
 const res=await run();assert.equal(res.reason,'stop');assert.equal(res.usage,1);
 assert.deepEqual(answerReferences(res.text).get(ref),[source.text]);assert.doesNotMatch(res.text,/模型暂稿/);
 assert.match(res.text,/旧版本|旧条文/);assert.match(res.text,/合成修正案/);assert.match(res.text,/2024年2月/);assert.match(res.text,/3月/);
});

test('amendment gaps follow the checked numbered provisions of the same official snapshot',async()=>{
 const {relations}=JSON.parse(readFileSync(new URL('../../bridge/law_verified_sources.json',import.meta.url)));
 const rule=relations.find(r=>r.relation==='amends'&&r.target==='中华人民共和国刑法第一百六十五条');
 const snapshot=rule.official_snapshot_sha256;
 const old={...source,quality:{relations:[rule]}};
 const provision=(number,hash=snapshot)=>{
  const span=rule.local_source.ranges.find(r=>r.position==='第'+number+'项');
  return {kind:'law',scope,title:rule.source_title.normalize('NFKC'),text:number+'、合成修正条款。',
   provenance:{file_sha256:rule.local_source.file_sha256},native_ref:{start:span.start,end:span.end,quote_sha256:span.text_sha256},
   quality:{official_comparison:{official_snapshot_sha256:hash}}};
 };
 async function gaps(...items){
  const reads=new Map([old,...items].map((s,i)=>{
   const reference='LAW:'+String(i+1).repeat(64);
   return [reference,{reference,receipt:{kind:s.kind},checked:{...s,reference}}];
  }));
  const out=await stoppedKnowledgeAnswer({reads,question:''},{sessionId:'session'},scope,
    ({receipt})=>[...reads.values()].find(e=>e.receipt===receipt).checked);
  return out.split('**仍需核对**').at(-1);
 }
 assert.match(await gaps(),/尚缺.*第一项、第八项/);
 assert.match(await gaps(provision('一')),/尚缺.*第八项/);
 assert.doesNotMatch(await gaps(provision('八')),/尚缺[^。]*第八项/);
 assert.match(await gaps(provision('八')),/尚缺.*第一项/);
 assert.match(await gaps(provision('一'),provision('八')),/已读回.*第一项、第八项/);
 assert.match(await gaps(provision('一'),provision('八','d'.repeat(64))),/尚缺.*第八项/);
 assert.match(await gaps({...provision('一'),kind:'kb'},provision('八')),/尚缺.*第一项/);
 assert.match(await gaps(provision('一'),{...provision('八'),provenance:{file_sha256:'d'.repeat(64)}}),/尚缺.*第八项/);
});

test('ordinary stopped excerpts identify the conduct date of each original even when the words are identical',async()=>{
 const dates=['2024-02-12','2024-03-12'];
 const reads=new Map(dates.map((date,i)=>{
  const reference='LAW:'+String(i+1).repeat(64);
  return [reference,{reference,receipt:{kind:'law',date}}];
 }));
 const text=await stoppedKnowledgeAnswer({reads,question:''},{sessionId:'session'},scope,
  ({receipt})=>({...source,reference:[...reads.values()].find(r=>r.receipt===receipt).reference,
   quality:{context:{conduct_date:receipt.date}}}));
 for(const [i,{reference}] of [...reads.values()].entries())
  assert.ok(text.includes(dates[i]+'\n\n「'+source.text+'」 '+reference));
});

test('an unselected second conduct date has its own scope-checked inventory entry',async()=>{
 const make=(digit,date)=>{
  const reference='LAW:'+digit.repeat(64),text='第一条 合成条文。';
  const receipt={kind:'law',native_ref:{article:'第一条',generation_id:'g',record_id:'r',version_id:'v',fragment_id:'f',
    quote_sha256:'h',start:16,end:25,metadata:{context_sha256:digit.repeat(64)}},provenance:{file_sha256:'file'},quality:{context:{conduct_date:date}}};
  return {reference,receipt,checked:{...receipt,scope,reference,text}};
 };
 const feb=make('1','2024-02-12'),march=make('2','2024-03-12');
 const question='行为时间：2024-02-12 与 2024-03-12',answer=question+'\n「合成条文。」 '+feb.reference;
 async function inventory({prose=answer,other=march,read,cited=[feb],independent=[]}={}){
  const entries=[feb,other],turn={reads:new Map(entries.map(e=>[e.reference,e]))};
  return omittedDateInventory({matched:cited},turn,{sessionId:'session'},scope,
    read??(async({receipt})=>entries.find(e=>e.receipt===receipt).checked),prose,independent);
 }
 const [row]=await inventory();
 assert.match(row,/读取使用的行为日 2024-03-12/u);
 assert.equal(answerReferences(row).get(march.reference)[0],march.checked.text);
 assert.ok(!row.includes(feb.reference));
 const table='| 行为日 | 适用文本 | 回执 |\n|---|---|---|\n| 2024-02-12 | 旧文 | 核验 |\n| 2024-03-12 | 修正后文字 | 核验 |';
 assert.deepEqual(await inventory({prose:table+'\n「合成条文。」 '+feb.reference}),[row]);
 for(const label of ['查询日','发布日期','施行日']){
  assert.deepEqual(await inventory({prose:table.replace('行为日',label)}),[]);
 }
 for(const args of [{cited:[]},{independent:[{reference:march.reference}]},{prose:answer+'\n「合成条文。」 '+march.reference},{prose:'只讨论2024-02-12案。'},
   {prose:'行为日为2024-02-12，查询日期为2024-03-12。'},{prose:'行为日为2024-02-12。\n【原文摘录】\n'+question},
   {prose:'「行为日为2024-03-12」 '+feb.reference},{read:async()=>({...march.checked,scope:{...scope,revision:0}})},
   {read:async()=>({...march.checked,reference:feb.reference})},{read:async()=>{throw Error('access revoked');}},
   {other:{...march,receipt:{...march.receipt,native_ref:{...march.receipt.native_ref,version_id:'changed'}}}},
   {other:{...march,receipt:{...march.receipt,native_ref:{...march.receipt.native_ref,metadata:{}}}}},
   {other:{...march,receipt:{...march.receipt,quality:{context:{...march.receipt.quality.context,query_date:'2025-01-01'}}}}}]){
  assert.deepEqual(await inventory(args),[]);
 }
});
test('a failed recheck or scope change cannot expose the source or discarded provider prose',async()=>{
 for(const opts of [{read:async()=>{throw Error('内部细节');}},{read:async()=>({...source,reference:'LAW:'+'d'.repeat(64)})},
  {bind:(()=>{let i=0;return async()=>++i===1?scope:{...scope,revision:4};})()}]){
  const res=await run(opts);assert.doesNotMatch(res.text,/合成旧条文|模型暂稿|内部细节|LAW:/);
 }
});
test('ordinary turns, old notices and cancellations do not acquire a source-backed answer',async()=>{
 for(const messages of [[question,call,result], [question,call,result,notice,question],
    [question,call,{...result,isError:true},notice],[question,call,{...result,source:{kind:'user'}},notice]]){
  assert.equal((await run({messages})).reason,'tool-calls');
 }
 const stop=await run({reason:'stop'});assert.equal(stop.text,'模型暂稿');
 const abort=await run({reason:'aborted'});assert.equal(abort.reason,'aborted');assert.doesNotMatch(abort.text,/LAW:|模型暂稿/);
});
test('a changed binding before the reserved step withholds even the prior query and audit block',async()=>{
 const old={...notice,source:{...notice.source,binding:{...scope,revision:2}},
  content:[{type:'text',text:'收尾'},{type:'text',text:'工具执行记录：旧案件标记'}]};
 let attempts=0;
 const res=await run({messages:[question,call,result,old],read:async()=>{attempts++;return source;}});
 assert.equal(attempts,0);assert.equal(res.reason,'stop');
 assert.doesNotMatch(res.text,/旧案件标记|模型暂稿|2024年2月|LAW:/);
});
test('an ambiguous passage or a second receipt for one reference stays out of the answer',async()=>{
 const ambiguous=await run({read:async()=>({...source,text:'同一句。\n同一句。'})});
 assert.doesNotMatch(ambiguous.text,/LAW:|同一句/);
 const variant={...receipt,receipt_sha256:'c'.repeat(64)};
 const duplicate={...result,content:[{type:'text',text:JSON.stringify({state:'read',citation_label:ref,receipt:variant})}]};
 const conflict=await run({messages:[question,call,result,duplicate,notice]});
 assert.doesNotMatch(conflict.text,/LAW:|旧条文/);
});
test('a search-only final or normal stop after same-case revocation withholds model prose',async()=>{
 const search={...call,content:[{...call.content[0],name:'mcp__qx_knowledge__search_knowledge'}]};
 const hit={...result,content:[{type:'text',text:JSON.stringify({matches:[{document_id:'138883ce-d583-425f-89b6-78b9df16c697',excerpt:'模型暂稿'}]})}]};
 for(const messages of [[question,search,hit,notice],[question,call,result,notice],
    [question,call,{...result,isError:true},notice]]){
  let checks=0;
  const out=await run({messages,reason:'stop',access:async()=>++checks===1});
  assert.equal(checks,2);assert.doesNotMatch(out.text,/模型暂稿|LAW:/);
 }
});
test('a normal answer cannot disclose an earlier private read after its source changes',async()=>{
 const citation='KB:138883ce-d583-425f-89b6-78b9df16c697:0:123456789abc:123456789abcdef0';
 const kbCall={...call,content:[{...call.content[0],name:'mcp__qx_knowledge__read_knowledge'}]};
 const kb={...result,content:[{type:'text',text:JSON.stringify({chunks:[{citation,receipt:{kind:'kb',citation,snapshot_sha256:'f'.repeat(64)}}]})}]};
 const out=await run({messages:[question,kbCall,kb,notice],reason:'stop',read:async()=>{throw Error('source changed');}});
 assert.doesNotMatch(out.text,/模型暂稿|KB:|source changed/);
});

test('after retrieval closes, failed claims and independently rechecked reads stay separate',async()=>{
 const rejected='未经证实的个案断言。「虚构原句」 LAW:1234';
 async function* provider(){
  yield {type:'text-delta',index:0,text:rejected};
  yield {type:'block-end',index:0,block:{type:'text',text:rejected}};
  yield {type:'finish',reason:{kind:'stop'}};
 }
 const read=async()=>({...source,quality:{...source.quality,legal_status:'unverified',context:{conduct_date:'2024-02-12'}}});
 async function deliver(messages,recheck,access=async()=>true,extraAudit={}){
  const audit=async()=>({consultedLibrary:true,binding:scope,readConductDates:['2024-02-12'],...extraAudit});
  const out=await Array.fromAsync(guardStream({sessionId:'test',tools:[],messages},provider,'unused',
    async()=>scope,recheck,access,audit));
  return out.filter(c=>c.type==='text-delta').map(c=>c.text).join('');
 }
 const stopped=[question,call,result,notice];
 const recovered=await deliver(stopped,read);
 assert.match(recovered,/引用编号不完整/);
 assert.match(recovered,/2024-02-12/);
 assert.match(recovered,/3月.*没有按该行为时间读回/);
 assert.match(recovered,/旧条文/);
 assert.match(recovered,/法效待核/);
 assert.deepEqual(answerReferences(recovered).get(ref),[source.text]);
 assert.doesNotMatch(recovered,/未经证实的个案断言|虚构原句|LAW:1234/);
 const budgetStop=await deliver([question,call,result],read,undefined,{readBudgetBlocks:2});
 assert.deepEqual(answerReferences(budgetStop).get(ref),[source.text]);
 assert.doesNotMatch(budgetStop,/本轮检索已停止|未经证实的个案断言|虚构原句|LAW:1234/);
 const closed=await deliver([question,call,result],read);
 assert.deepEqual(answerReferences(closed).get(ref),[source.text]);
 assert.match(closed,/本轮独立核验的读取记录/);
 assert.doesNotMatch(closed,/未经证实的个案断言|虚构原句|LAW:1234/);
 for(const text of [await deliver(stopped,async()=>{throw Error('原件损坏');}),
   await deliver(stopped,read,async()=>false)]){
  assert.doesNotMatch(text,/合成旧条文|LAW:|虚构原句/);
 }
});

test('verified normal stops render the final block if its deltas disagree, and aborts discard provider replay text',async()=>{
 const options={sessionId:'test',tools:[],messages:[question,call,result,notice]};
 const run=async kind=>{
  async function* provider(){
   yield {type:'text-delta',index:0,text:'未核引句 LAW:abcd'};
   yield {type:'block-end',index:0,block:{type:'text',text:'仍须核查依据。'}};
   yield {type:'finish',reason:{kind},replayState:{response:'未核引句 LAW:abcd'}};
  }
  return Array.fromAsync(guardStream(options,provider,'unused',async()=>scope,async()=>source,async()=>true));
 };
 const completed=await run('stop');
 assert.match(JSON.stringify(completed),/仍须核查依据/);
 assert.doesNotMatch(JSON.stringify(completed),/未核引句/);
 const aborted=await run('aborted');
 assert.doesNotMatch(JSON.stringify(aborted),/未核引句|仍须核查依据/);
 assert.equal(aborted.at(-1).reason.kind,'aborted');
});

test('only issued excerpt instructions resolve in visible quotes or the explicit final inventory',async()=>{
 const marker='【摘录:'+receipt.receipt_sha256.slice(-12)+'】';
 const issued={...result,content:[{type:'text',text:JSON.stringify({state:'read',citation_label:ref,receipt,excerpt_request:marker})}]};
 async function deliver(answer,{messages=[question,call,issued],recheck=async()=>source,access=async()=>true,reason='stop'}={}){
  async function* provider(){
   yield {type:'text-delta',index:0,text:answer};
   yield {type:'block-end',index:0,block:{type:'text',text:answer}};
   yield {type:'finish',reason:{kind:reason}};
  }
  return (await Array.fromAsync(guardStream({sessionId:'s',tools:[],messages},provider,'unused',async()=>scope,recheck,access,
   async()=>({binding:scope,consultedLibrary:true})))).filter(c=>c.type==='text-delta').map(c=>c.text).join('');
 }
 const quoted='逐项核对。\n\n「'+source.text+'」 '+marker;
 const direct=await deliver(quoted);
 assert.equal(direct,'逐项核对。\n\n「'+source.text+'」 '+ref);
 const listed='适用条件待核。\n\n【原文摘录】\n'+marker;
 const inventory=await deliver(listed);
 assert.deepEqual(answerReferences(inventory).get(ref),[source.text]);
 assert.match(inventory,/独立核验的读取记录/);assert.match(inventory,/支持.*待核/);assert(!inventory.includes(marker));
 for(const answer of ['虚构断言。 '+marker,'「虚构引句」 '+marker,'【原文摘录】\n【摘录:000000000000】',marker]){
  const text=await deliver(answer);
  assert.doesNotMatch(text,/虚构断言|虚构引句/);
  assert.match(text,/缺失|未通过/);
 }
 const hidden='示例\n\n```\n【原文摘录】\n'+marker+'\n```';
 assert.deepEqual([...answerReferences(await deliver(hidden))],[]);
 const link='[说明\n「'+source.text+'」 '+marker+'\n](https://example.invalid)';
 assert.deepEqual([...answerReferences(await deliver(link))].filter(([r])=>r.startsWith('LAW:')),[]);
 const duplicates=await deliver('【原文摘录】\n'+marker+'\n'+marker);
 assert.equal(duplicates.split(ref).length-1,1);
 const overflow=await deliver('【原文摘录】\n'+(marker+'\n').repeat(65));
 assert.deepEqual([...answerReferences(overflow)],[]);assert.match(overflow,/上限/);
 for(const opts of [
  {messages:[question,call,result]}, {messages:[question,call,issued,question]},
  {messages:[question,{...call,content:[{...call.content[0],name:'mcp__qx_knowledge__search_law'}]},issued]},
  {messages:[question,call,{...issued,isError:true}]},
  {recheck:async()=>({...source,scope:{project:'foreign',revision:3}})},
  {access:async()=>false},{reason:'aborted'}]){
  const out=await deliver(listed,opts);
  assert.doesNotMatch(out,/LAW:|合成旧条文/);
 }
 const other='LAW:'+'c'.repeat(64),second={...receipt,receipt_sha256:'d'.repeat(52)+receipt.receipt_sha256.slice(-12),native_ref:{citation_id:other.slice(4)}};
 const conflict={...issued,content:[{type:'text',text:JSON.stringify({state:'read',citation_label:other,receipt:second,excerpt_request:marker})}]};
 const clash=await deliver(listed,{messages:[question,call,issued,conflict]});
 assert.deepEqual([...answerReferences(clash)],[]);assert.match(clash,/缺失|未通过/);
});
