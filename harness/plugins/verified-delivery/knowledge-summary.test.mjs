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
import {consultationDraftMessages,correctLawCallCounts,knowledgeDeliveryTurn,lawHistoryMessages,reportsBudgetAsEmpty,reportsSearchContradiction,stoppedKnowledgeAnswer,omittedDateInventory,unrefreshedLawAnswer} from './knowledge-summary.mjs';

test('compact closing advice keeps the full prefix and evidence and never rewrites a user message',()=>{
 const user={role:'user',source:{kind:'user'},content:[{type:'text',text:'一般咨询原文已读。我的具体问题及原话。'}]};
 const prior={role:'assistant',content:[{type:'text',text:'原回答不能改。'}]};
 const source={kind:'qx-knowledge-budget',form:'notice',summary:'一般咨询原文已读'};
 const note={role:'user',source,content:[{type:'text',text:'完整系统提示'},{type:'text',text:'完整核验记录'}]};
 const messages=[prior,user,call,result,note],before=structuredClone(messages);
 const turn={question:'婚前财产和公证准备清单',reads:new Map()};
 const projected=consultationDraftMessages(messages,turn);
 assert.deepEqual(messages,before);
 for(const [i,m] of messages.slice(0,-1).entries())assert.equal(projected[i],m);
 assert.equal(projected.at(-1).content[1],note.content[1]);
 assert.match(projected.at(-1).content[0].text,/财产.*书面.*公证/u);
 for(const question of ['准备婚前财产清单有哪些注意事项？','只准备婚前财产清单，不办公证。']){
  const brief=consultationDraftMessages(messages,{...turn,question}).at(-1).content[0].text;
  assert.match(brief,/个人财产.*书面/u);
  assert.doesNotMatch(brief,/公证/u);
 }
 const other={receipt:{native_ref:{title:'其他法',article:'第681条'}}};
 const signing={question:'签保证合同请简要说明。',reads:new Map([['other',other]])};
 assert.doesNotMatch(consultationDraftMessages(messages,signing).at(-1).content[0].text,/681条|两种触发/u);
 for(const last of [user,{...note,source:{...source,summary:'本轮资料读取收尾'}},{...note,source:{...source,kind:'user'}},result]){
  const later=[...messages,last];
  assert.equal(consultationDraftMessages(later,turn),later);
 }
});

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

test('a reserved step still closes with agent-local tools visible and never reuses a previous turn notice',async()=>{
 const tools=[{name:'list_agents'}];
 const messages=[question,call,result,notice];
 assert.ok(knowledgeDeliveryTurn({messages,tools})?.final);
 assert.equal(knowledgeDeliveryTurn({messages:[...messages,question],tools}),undefined);
 assert.equal(knowledgeDeliveryTurn({messages:[question,{...notice,source:{kind:'user'}}],tools}),undefined);
});

test('a failed law citation leaves an actionable, case-free preparation list and a single status explanation',async()=>{
 const ask='两个人结婚之前需要做的，类似财产公证的列表儿清单，有什么法律注意事项？';
 const second='LAW:'+'d'.repeat(64),other={...receipt,receipt_sha256:'e'.repeat(64),native_ref:{citation_id:second.slice(4)}};
 const originals=[{...source,title:'合成法',quality:{legal_status:'unverified'},text:'第一条 合成文字。'},
  {...source,reference:second,title:'关于适用《合成法》的解释（一）',quality:{legal_status:'unverified'},text:'第二条 示例文字。'}];
 const good='「第一条 合成文字。」 '+ref+'\n\n「第二条 示例文字。」 '+second;
 const bad='- [ ] 将全部财产无偿转给某人，保证无风险。\n\n「错误的引句」 '+ref+'\n\n「不存在的文本」 LAW:'+'9'.repeat(64);
 async function deliver(prompt,answer,access=async()=>true){
  const messages=[{...question,content:[{type:'text',text:prompt}]},call,result,
   {...call,content:[{...call.content[0],id:'other'}]},
   {...result,source:{kind:'tool',callId:'other'},toolCallId:'other',content:[{type:'text',text:JSON.stringify({state:'read',receipt:other,citation_label:second})}]},notice];
  async function* provider(){
   yield {type:'text-delta',index:0,text:answer};
   yield {type:'block-end',index:0,block:{type:'text',text:answer}};
   yield {type:'finish',reason:{kind:'stop'}};
  }
  const audit=async()=>({consultedLibrary:true,binding:scope,summary:'工具执行记录：合成统计',dates:'行为日 未提供'});
  const chunks=await Array.fromAsync(guardStream({sessionId:'test',messages,tools:[{name:'list_agents'}]},provider,'unused',async()=>scope,
   async({receipt:r})=>originals.find(s=>s.reference==='LAW:'+r.native_ref.citation_id),access,audit));
  const text=chunks.filter(c=>c.type==='text-delta').map(c=>c.text).join('');
  assert.equal(text,chunks.filter(c=>c.type==='block-end').map(c=>c.block.text).join(''));
  return text;
 }
 for(const draft of [good+'\n\n'+bad,bad]){
  const text=await deliver(ask,draft);
  assert.match(text,/^\*\*婚前.*清单/);
  for(const item of ['房产','父母','债务','公证','书面','凭证'])assert.ok(text.indexOf(item)>=0&&text.indexOf(item)<text.indexOf('LAW:'),item);
  assert.doesNotMatch(text,/无偿转给|错误的引句|不存在的文本|工具执行记录|行为日 未提供/);
  assert.equal(text.match(/法效待核/g)?.length,1);assert.match(text,/《关于适用〈合成法〉的解释（一）》/);
  assert.match(text,/未通过|不符/);
  for(const o of originals)assert.deepEqual(answerReferences(text).get(o.reference),[o.text]);
 }
 assert.equal(await deliver(ask,'双方清单如下。\n\n'+good),'双方清单如下。\n\n'+good);
 for(const prompt of ['请判断婚前公证的效力','请列出婚前财产的法律依据和判决清单','不要清单，单独判断婚前财产归属','请核对离婚证据清单',
  '房产登记前的材料清单','婚前体检清单','涉外婚前财产公证材料清单']){
  const out=await deliver(prompt,good+'\n\n'+bad);
  assert.doesNotMatch(out,/婚前.*清单|无偿转给/);assert.match(out,/工具执行记录/);
 }
 let allowed=0;
 assert.doesNotMatch(await deliver(ask,good+'\n\n'+bad,async()=>++allowed===1),/清单|LAW:|无偿转给/);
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

test('brief law checks distinguish same-number provisions, missing originals and exceptions beyond the excerpt',async()=>{
 const data=[
  ['中华人民共和国民法典','第一百六十五条 合成民事规则。\n有下列情形的除外：\n（一）合成例外。'],
  ['合成法','第一百六十五条 另一项规则。'],
  ['民法典','第一百六十五条 合成旧版。'],
  ['', '第一百六十五条 缺题名。'],
  ['有例外法','第一百六十五条 以下情形除外：\n（一）合成例外。']
 ].map(([title,text],i)=>{
  const id='read-'+i,letter='acdef'[i],citation_id=letter.repeat(64),reference='LAW:'+citation_id;
  const record={...receipt,receipt_sha256:letter.repeat(64),native_ref:{citation_id,title,article:'第一百六十五条',quote:text}};
  return {reference,src:{...source,reference,title,text,native_ref:record.native_ref,quality:{}},messages:[
   {...call,content:[{...call.content[0],id}]},
   {...result,toolCallId:id,source:{kind:'tool',callId:id},content:[{type:'text',text:JSON.stringify({state:'read',citation_label:reference,receipt:record,excerpt_request:'【摘录:'+letter.repeat(12)+'】'})}]}
  ]};
 });
 async function show(draft,entries=data.slice(0,2),standaloneConsultation=true){
  const messages=[question,...entries.flatMap(item=>item.messages)];
  async function* provider(){
   yield {type:'text-delta',index:0,text:draft};
   yield {type:'block-end',index:0,block:{type:'text',text:draft}};
   yield {type:'finish',reason:{kind:'stop'}};
  }
  const chunks=await Array.fromAsync(guardStream({sessionId:'s',messages,tools:[]},provider,'unused',async()=>scope,
   async({receipt})=>entries.find(item=>item.reference==='LAW:'+receipt.native_ref.citation_id)?.src,
   async()=>true,async()=>({binding:scope,consultedLibrary:true,standaloneConsultation})));
  const text=chunks.filter(c=>c.type==='text-delta').map(c=>c.text).join('');
  assert.ok(text.startsWith(draft.replace(/\n\n【原文摘录】$/u,'')));
  return text;
 }
 const named=await show('合成意见。见《民法典》第165条。');
 assert.deepEqual([...answerReferences(named).keys()],[data[0].reference]);
 assert.match(named,/例外/);assert.doesNotMatch(named,/另一项规则/);
 const other=await show('按《合成法》第一百六十五条说明。');
 assert.deepEqual([...answerReferences(other).keys()],[data[1].reference]);
 const conflict=await show('依据《民法典》第165条。',[data[1]]);
 assert.doesNotMatch(conflict,/LAW:/);assert.match(conflict,/未覆盖.*民法典.*165条/);
 const bare=await show('这里只提到第165条。');
 assert.doesNotMatch(bare,/LAW:/);
 assert.doesNotMatch(await show('《民法典》第１６５条。',[data[0],data[2]]),/LAW:/);
 assert.doesNotMatch(await show('参见第165条。',[data[3]]),/LAW:/);
 for(const phrase of ['《借款合同》第165条','《无法:识别》第165条','合同第164条、第165条','新合成法第165条',
   '**《民法典》**第165条','《民法典》的第165条','《民法典》（旧版）第165条'])
  assert.doesNotMatch(await show(phrase,[data[1]]),/LAW:/);
 assert.match(await show('《有例外法》第165条。',[data[4]]),/摘录未列全/);
 assert.doesNotMatch(other,/摘录未列全/);
 assert.deepEqual([...answerReferences(await show('**《民法典》**第165条。')).keys()],[data[0].reference]);
 assert.deepEqual([...answerReferences(await show('按中华人民共和国民法典第１６５条。')).keys()],[data[0].reference]);
 const noNumber=await show('第三人参与了约定。\n\n【原文摘录】',[data[0]]);
 assert.deepEqual([...answerReferences(noNumber).keys()],[data[0].reference]);
 const mixed=await show('参见《民法典》第165条和《合成法》第166条。');
 assert.deepEqual([...answerReferences(mixed).keys()],[data[0].reference]);
 assert.match(mixed,/未覆盖.*166条/);
 const code='示例 `《民法典》第165条`';
 assert.equal(await show(code),code);
 const complex='合成案依据《民法典》第165条。';
 assert.equal(await show(complex,data,false),complex);
});

test('historical projection rejects a partial, mismatched, dated, ambiguous, mixed or unverifiable original',()=>{
 const quote='第一条 合成条文。\n第二段合成限制。',lines=quote.split('\n').map(s=>'「'+s+'」 '+ref);
 const heading='合成正文。\n\n**本轮独立核验的读取记录**\n\n';
 function build({title='合成法',text=lines.join('\n\n'),context={},comparison='exact',ambiguous=false,scope='public_law',
    next=null,extra={},flags=[],relations=[],blocks=[],name=call.content[0].name,conflict=false}={}){
  const native_ref={...receipt.native_ref,title,article:'第一条',generation_id:'g',record_id:'r',fragment_id:'f',version_id:'v',
    fragment_role:'article_candidate',ambiguous,quote};
  const data={state:'read',citation_label:ref,...extra,receipt:{...receipt,native_ref,scope,
   coverage:{start:0,end:quote.length,fragment_start:0,fragment_end:quote.length,next},
   quality:{context,flags,relations,official_comparison:{comparison}}}};
  const tool={...result,content:[{type:'text',text:JSON.stringify(data)},...blocks]};
  const prior=[question,{...call,content:[{...call.content[0],name}]},tool];
  if(conflict)prior.push({...result,content:[{type:'text',text:JSON.stringify({...data,receipt:{...data.receipt,receipt_sha256:'f'.repeat(64)}})}]});
  return [...prior,{role:'assistant',content:[{type:'text',text:heading+text}]},question];
 }
 const ok=build(),before=structuredClone(ok);
 const projected=lawHistoryMessages(ok);
 assert.deepEqual(ok,before);
 assert.equal(JSON.parse(projected[2].content[0].text).state,'historical_law');
 assert.deepEqual(projected.filter(m=>m.role!=='tool'&&m.source?.kind!=='qx-knowledge-budget'),ok.filter(m=>m.role!=='tool'));
 assert.match(projected.at(-2).content[0].text,/历史对话.*重新读取/u);
 for(const opts of [{text:lines[0]},{text:lines.toReversed().join('\n')},{text:'~~~\n'+lines.join('\n')+'\n~~~'},
   {ambiguous:true},{scope:'project'},{name:'mcp__qx_knowledge__read_knowledge'},{context:{conduct_date:'2024-01-01'}},
   {context:{query_date:'2026-12-14'}},{comparison:'different'},{next:2},{conflict:true},{flags:['draft']},
   {relations:[{relation:'amends'}]},{extra:{related_reads:[{}]}},{extra:{warning:'存在专门规定'}},
   {extra:{quality:{flags:['draft']}}},{extra:{title:'旧版合成法'}},{extra:{coverage:{next:12}}},
   {extra:{citation_line:'原件另有批注'}},{blocks:[{type:'text',text:'保留附加说明'}]}]){
  const input=build(opts);
  assert.equal(lawHistoryMessages(input),input,JSON.stringify(opts));
 }
 const current=ok.slice(0,-1);
 assert.equal(lawHistoryMessages(current),current);
 const example=build();
 example.at(-2).content[0].text='~~~\n'+example.at(-2).content[0].text+'\n~~~';
 assert.equal(lawHistoryMessages(example),example);
 const mixed=build();
 const companion=JSON.parse(mixed[2].content[0].text);
 mixed[2].content[0].text=JSON.stringify({state:'read',chunks:[companion,{text:'其他片段'}]});
 assert.equal(lawHistoryMessages(mixed),mixed);
});

test('a follow-up cannot report an old appendix or stale excerpt tokens as a new law check',async()=>{
 const line='「第六百八十一条 合成内容。」 '+ref;
 const heading='**本轮独立核验的读取记录**\n\n以下为本轮已读原文节选。对正文断言的支持范围及法律适用仍待核对。';
 const old='原有分析。\n\n'+heading+'\n\n'+line;
 const token='【摘录:'+receipt.receipt_sha256.slice(-12)+'】';
 const data={state:'read',receipt:{...receipt,scope:'public_law',native_ref:{...receipt.native_ref,title:'民法典',article:'第681条'}},
   citation_label:ref,excerpt_request:token};
 const prior=[question,call,{...result,content:[{type:'text',text:JSON.stringify(data)}]},
    {role:'assistant',content:[{type:'text',text:old}]}];
 const original=structuredClone(prior);
 async function show(text,allowed=true){
  async function* model(){
   yield {type:'text-delta',index:0,text};
   yield {type:'block-end',index:0,block:{type:'text',text}};
   yield {type:'finish',reason:{kind:'stop'}};
  }
  const chunks=await Array.fromAsync(guardStream({sessionId:'s',messages:[...prior,question],tools:[]},model,'unused',
     async()=>scope,async()=>assert.fail('no current receipt'),async()=>allowed,async()=>undefined));
  assert.deepEqual(prior,original);
  return chunks.filter(c=>c.type==='text-delta').map(c=>c.text).join('');
 }
 const body='本次分析仍然可见，参见第681条。';
 for(const suffix of [heading+'\n\n'+line,'【原文摘录】\n'+token]){
  const answer=await show(body+'\n\n'+suffix);
  assert.ok(answer.startsWith(body));
  assert.match(answer,/本轮未重新读取/u);
  assert.doesNotMatch(answer,/本轮独立核验|以下为本轮|LAW:|【摘录:/u);
  if(suffix.includes(line))assert.match(answer,/「第六百八十一条 合成内容。」/u);
 }
 const code='仅讨论格式。\n\n~~~\n\n'+heading+'\n\n'+line+'\n~~~';
 assert.equal(await show(code),code);
 assert.equal(await show('接下来请提供合同。'),'接下来请提供合同。');
 assert.doesNotMatch(await show(body,false),/本次分析/);
 const currentRef='LAW:'+'c'.repeat(64),signature='d'.repeat(64);
 const latest={...data,citation_label:currentRef,excerpt_request:'【摘录:'+signature.slice(-12)+'】',
   receipt:{...data.receipt,receipt_sha256:signature,native_ref:{citation_id:currentRef.slice(4),title:'中华人民共和国民法典',article:'第686条'}}};
 const current={...result,content:[{type:'text',text:JSON.stringify(latest)}]};
 async function partial(text){
  async function* model(){
   yield {type:'text-delta',index:0,text};yield {type:'block-end',index:0,block:{type:'text',text}};
   yield {type:'finish',reason:{kind:'stop'}};
  }
  const chunks=await Array.fromAsync(guardStream({sessionId:'s',messages:[...prior,question,call,current],tools:[]},model,'unused',
    async()=>scope,async()=>assert.fail('do not add an excerpt to a complex answer'),async()=>true,
    async()=>({binding:scope,consultedLibrary:true})));
  return chunks.filter(c=>c.type==='text-delta').map(c=>c.text).join('');
 }
 const analysis='按合同第四条判断。依第681条、第686条分析。';
 assert.equal(await partial(analysis),analysis+'\n\n本轮读取记录未覆盖第681条。');
 const other='按合同第681条、第686条判断。另参见《其他法》第681条。';
 assert.equal(await partial(other),other);
});

test('a brief guarantee answer keeps the draft and binds each exception to the rechecked article',async()=>{
 const lines=['第六百八十七条 合成一般保证条文。','一般保证的保证人可拒绝，但下列情形除外：',
  '（一）合成例外甲。','（二）合成例外乙。','（三）债权人有证据证明债务人的财产不足。','（四）保证人书面表示放弃本款规定的权利。'];
 const draft='你是保证人。你有证据证明其财产不足、或你书面放弃该权利的除外（第六百八十七条）。';
 async function show({text=lines.join('\n'),article='第六百八十七条',title='中华人民共和国民法典',
     body=draft,next=null,standaloneConsultation=true,binding=scope,append=false,suffix='',audit={},expectDraft=true}={}){
  const native_ref={...receipt.native_ref,title,article,quote:text,fragment_role:'article_candidate',ambiguous:false};
  const record={...receipt,scope:'public_law',native_ref,coverage:{start:0,end:text.length,fragment_start:0,fragment_end:text.length,next}};
  const data={state:'read',citation_label:ref,receipt:record,excerpt_request:'【摘录:'+receipt.receipt_sha256.slice(-12)+'】'};
  const issued={...result,content:[{type:'text',text:JSON.stringify(data)}]};
  async function* provider(){
   const text=body+suffix+(append?'\n\n【原文摘录】\n'+data.excerpt_request:'');
   yield {type:'text-delta',index:0,text};
   yield {type:'block-end',index:0,block:{type:'text',text}};
   yield {type:'finish',reason:{kind:'stop'}};
  }
  const chunks=await Array.fromAsync(guardStream({sessionId:'s',messages:[question,call,issued],tools:[]},provider,'unused',async()=>scope,
   async()=>({...source,scope:binding,text,native_ref,title,quality:{}}),async()=>true,
   async()=>({binding:scope,consultedLibrary:true,standaloneConsultation,...audit})));
  const answer=chunks.filter(c=>c.type==='text-delta').map(c=>c.text).join('');
  if(expectDraft)assert.ok(answer.startsWith(body));
  return answer;
 }
 const answer=await show();
 assert.deepEqual(answerReferences(answer).get(ref),lines);
 const timed=lines.with(1,'一般保证的保证人在主合同纠纷未经审判或者仲裁，并就债务人财产依法强制执行仍不能履行债务前，有权拒绝向债权人承担保证责任，但是有下列情形之一的除外：').join('\n');
 const reversed='通常须先经审判或仲裁，并对债务人财产依法强制执行后仍不能清偿，保证人才能拒绝先付（第687条）。';
 for(const body of [reversed,'保证人须等主合同纠纷经过审判或仲裁，并且对债务人财产强制执行后仍不能还清，才能拒绝向债权人担责（第687条）。']){
  const checked=await show({body,text:timed});
  assert.match(checked,/原文对照.*第687条.*前.*拒绝.*例外/u);
  assert.equal(answerReferences(checked).get(ref).length,6);
 }
 assert.doesNotMatch(await show({body:reversed}),/原文对照/u);
 for(const body of [reversed.replace('清偿，保证人才能','清偿前，保证人可以'),reversed.replace('才能拒绝','才承担责任，不能拒绝'),
  '并非'+reversed,'不能说'+reversed,'“'+reversed+'”','这段话有误。\n> '+reversed,reversed.replace('。','？'),
  reversed.replace('拒绝先付','拒绝签收通知')]){
  assert.doesNotMatch(await show({body,text:timed}),/原文对照/u);
 }
 const issuedKey='【摘录:'+receipt.receipt_sha256.slice(-12)+'】';
 const shortId='（民法典第687条，LAW:aaaaaa…）';
 const shortProse='一般保证人拒绝承担保证责任有法定例外';
 const abbreviated=await show({body:shortProse,suffix:shortId+'。'});
 assert.ok(abbreviated.startsWith(shortProse+'（民法典第687条）。'));
 assert.deepEqual(answerReferences(abbreviated).get(ref),lines);
 assert.doesNotMatch(abbreviated,/LAW:aaaaaa…/u);
 for(const suffix of [shortId.replace('aaaaaa','cccccc'),shortId.replace('687','685'),
   shortId.replace('民法典','其他法'),'「编造引句」'+shortId,shortId+' LAW:123456…']){
  const invalid=await show({body:shortProse,suffix,expectDraft:false});
  assert.ok(!invalid.startsWith(shortProse+'（民法典第687条）'));
  assert.match(invalid,/引用未通过|编号不完整/u);
 }
 const footer='\n\n**本轮独立核验的读取记录**\n\n以下为本轮已读原文节选。对正文断言的支持范围及法律适用仍待核对。'+
  '\n\n※ 法效待核。标记处已核对引文文字，所用版本的效力和适用条件仍须确认。\n\n《中华人民共和国民法典》 ※\n\n'+issuedKey;
 const echoed=await show({standaloneConsultation:false,suffix:footer});
 assert.deepEqual(answerReferences(echoed).get(ref),lines);
 assert.doesNotMatch(echoed,/摘录:|※/u); // Current source metadata, not the copied status.
 for(const suffix of [footer.replace('民法典','合同法'),footer.replace(issuedKey,'【摘录:123456789abc】')]){
  const shown=await show({standaloneConsultation:false,suffix});
  assert.match(shown,/摘录未通过/u);
  assert.doesNotMatch(shown,/摘录:|LAW:|已读原文节选/u);
 }
 const staleFooter=await show({standaloneConsultation:false,suffix:footer,binding:{...scope,revision:4}});
 assert.match(staleFooter,/摘录未通过/u);
 assert.doesNotMatch(staleFooter,/LAW:|摘录:|合成例外/u);
 const history=unrefreshedLawAnswer(draft+footer);
 assert.ok(history.startsWith(draft));
 assert.match(history,/未重新读取/u);
 assert.doesNotMatch(history,/摘录:|已读原文节选/u);
 for(const raw of [draft+footer+'\n补充正文。',draft+'\n\n~~~'+footer+'\n~~~',draft+issuedKey+footer])
  assert.equal(unrefreshedLawAnswer(raw),undefined);
 const header='\n\n【原文摘录】\n';
 const bold='\n\n**原文摘录**\n【摘录:'+receipt.receipt_sha256.slice(-12)+'】';
 assert.equal(await show({suffix:bold}),answer);
 for(const suffix of [bold.replace('摘录:','摘录:0'),bold+'\n另有正文。','\n\n~~~'+bold+'\n~~~'])
  assert.equal(answerReferences(await show({suffix})).size,0);
 const quoted=header+'「'+lines[0]+'」\n「'+lines[1]+'」';
 const numbered=header+lines.map((s,i)=>i?'第六百八十七条 '+s:s).join('\n');
 const paragraphs=header+lines.join('\n');
 const propertyLines=['第一千零六十三条 下列财产为夫妻一方的个人财产：','（一）一方的婚前财产；','（二）其他合成项。'];
 const checklist={article:'第一千零六十三条',body:'先整理婚前个人财产（第1063条）。',text:propertyLines.join('\n')};
 const joined=header+propertyLines[0]+propertyLines[1];
 assert.deepEqual(answerReferences(await show({...checklist,suffix:joined})).get(ref),propertyLines);
 for(const suffix of [joined.replace('一方的婚前','双方的婚前'),header+propertyLines[0]+propertyLines[2],
    joined+'\n第一千零六十三条 '+propertyLines[1],joined+'办理须知。']){
  const retained=await show({...checklist,suffix});
  assert.ok(retained.startsWith(checklist.body+suffix));
  assert.equal(answerReferences(retained).size,0);
 }
 for(const suffix of [quoted,numbered,paragraphs,paragraphs.slice(1)])assert.equal(await show({suffix}),answer);
 for(const suffix of [paragraphs.replace('债权人','保证人'),paragraphs+'\n这部分仍须另查。',paragraphs.replace(lines[2]+'\n','')]){
  const shown=await show({suffix});
  assert.ok(shown.startsWith(draft+suffix));
  assert.equal(answerReferences(shown).size,0);
  assert.match(shown,/摘录未通过/u);
 }
 assert.match(await show({suffix:quoted.replace('除外','例外')}),/手写摘录未通过.*原件/u);
 assert.doesNotMatch(await show({suffix:'\n\n~~~'+quoted+'\n~~~'}),/手写摘录未通过/u);
 for(const suffix of [quoted.replace('除外','例外'),numbered.replace('第六百八十七条 （三）','第六百八十五条 （三）'),
   quoted+'\n「'+lines[1]+'」',header+'「'+lines[1]+'」\n「'+lines[0]+'」',quoted+'\n还有一段正文。',
   '\n\n~~~'+quoted+'\n~~~',quoted+quoted]){
  const retained=await show({suffix});
  assert.ok(retained.startsWith(draft+suffix));
  assert.equal(answerReferences(retained).size,0);
 }
 for(const extra of [{binding:{...scope,revision:4}},{standaloneConsultation:false},{next:2},{body:'不指明条号。'}]){
  const retained=await show({suffix:quoted,...extra});
  assert.ok(retained.includes(quoted));assert.equal(answerReferences(retained).size,0);
 }
 const guarantee={article:'第六百八十一条',text:'第六百八十一条 合成，债务人不履行到期债务或者发生当事人约定的情形时，保证人履行债务。'};
 const simple='保证就是有人（保证人）答应，债务人还不上钱时，由保证人向债权人履行或承担责任（第681条）。';
 assert.match(await show({...guarantee,body:simple}),/原文对照.*第681条.*约定的情形/u);
 assert.doesNotMatch(await show({...guarantee,body:simple,standaloneConsultation:false,append:true}),/原文对照/u);
 for(const body of ['保证是债务人不履行到期债务或者发生约定情形时由保证人履行（第681条）。',
    '保证合同是以债务人不履行到期债务或者“发生当事人约定的情形”为条件（第681条）。',
    '误例“保证就是债务人还不上钱才承担责任”（第681条）。','第681条。债务人还不上钱怎么办？'])
  assert.doesNotMatch(await show({...guarantee,body}),/原文对照/u);
 assert.doesNotMatch(await show({...guarantee,body:simple,next:2}),/原文对照/u);
 assert.match(answer,/原文对照.*债权人.*保证人/u);
 for(const body of ['保证人有证据证明债务人的财产不足（第687条）。','债务人信用状况出现特定情形即可（第687条）。',
    '四类法定例外及保证人书面放弃该权利（第687条）。'])
  assert.match(await show({body}),/原文对照.*债权人.*保证人/u);
 for(const body of ['债权人有证据证明财产不足（第687条）。','不是保证人有证据证明财产不足，而是债权人（第687条）。',
    '误例“保证人有证据证明财产不足”。参见第687条。','作为债权人，你有证据证明其财产不足（第687条）。'])
  assert.doesNotMatch(await show({body}),/原文对照/u);
 const property={text:'第一千零六十五条 男女双方可以约定婚前财产归各自所有。约定应当采用书面形式。',article:'第1065条'};
 assert.match(await show({...property,body:'婚前财产的归属，建议采用书面约定（第1065条）。'}),/原文对照.*约定应当采用书面形式/u);
 assert.doesNotMatch(await show({...property,body:'婚前财产可不作约定，建议双方留存书面凭证（第1065条）。'}),/原文对照/u);
 const direct={...property,append:true,standaloneConsultation:false,audit:{lawCallCount:1,returnedLawSearches:0,returnedLawReads:1}};
 assert.match(await show({...direct,body:'第1065条。本次未检索到公证法原文。'}),/本轮按定位.*未发起法规库检索/u);
 assert.doesNotMatch(await show({...direct,body:'第1065条。此前未检索到公证法原文。'}),/未发起法规库检索/u);
 assert.doesNotMatch(await show({...direct,body:'第1065条。示例“本次未检索到公证法原文”。'}),/未发起法规库检索/u);
 assert.doesNotMatch(await show({...direct,audit:{},body:'第1065条。本次未检索到公证法原文。'}),/未发起法规库检索/u);
 for(const body of ['只有书面约定才能改变归属（第1065条）。','财产归属只能通过书面约定改变（第1065条）。',
    '如果要改变法定归属，就需要双方签书面约定，公证不是法定必需的步骤（第1065条）。',
    '签订书面婚前财产约定（要改变归属就必须做）。见第1065条。',
    '需要改变归属的，要写书面约定（依据：第1065条）','归属需要变动的，须写书面约定（第1065条）。'])
  assert.match(await show({...property,body}),/原文对照.*书面.*约定.*不能/u);
 for(const body of ['不能说只有书面约定才能改变归属（第1065条）。','约定应当采用书面形式（第1065条）。',
     '以双方约定改变归属，约定必须书面作出（第1065条）。','不宜说要改变法定归属，就需要双方签书面约定（第1065条）。',
     '只有书面约定才能改变归属吗？参见第1065条。'])
  assert.doesNotMatch(await show({...property,body}),/原文对照/u);
 assert.doesNotMatch(await show({...property,body:'只有书面约定才能改变归属（第1065条）。',title:'合成法'}),/原文对照/u);
 assert.doesNotMatch(await show({body:'保证人有证据证明财产不足（第687条）。',
   text:lines.join('\n').replace('（三）','（五）')}),/原文对照/u);
 assert.doesNotMatch(await show({...property,body:'只有书面约定才能改变归属（第1065条）。',binding:{...scope,revision:4}}),/原文对照/u);
 assert.match(await show({body:'一般保证有法定例外，见第687条。'}),/主体核对.*债权人有证据证明.*保证人书面表示放弃/u);
 assert.doesNotMatch(answer,/摘录未列全/);
 const signing=['第六百八十五条 合成书面合同。','第三人单方书面保证的合成条件。'];
 const formed=await show({text:signing.join('\n'),title:'民法典',article:'第685条',body:'签署前核对成立条件（第685条）。'});
 assert.deepEqual(answerReferences(formed).get(ref),signing);
 for(const [article,paragraphs] of [['第687条',lines],['第685条',signing],
    ['第1065条',[property.text,'约定对双方的约束力。','对外负债的限制条件。']],
    ['第1062条',['第一千零六十二条 下列财产属于共同财产：','（一）合成第一项。','（二）合成第二项。','（三）合成第三项。',
      '（四）合成例外。','（五）其他。','最后一款。']],['第686条',['第六百八十六条 合成条文。','约定不明确时的处理。']]]){
  const body='依据'+article+'说明，例外见原文。';
  const checked=await show({body,article,text:paragraphs.join('\n'),standaloneConsultation:false,append:true});
  assert.deepEqual(answerReferences(checked).get(ref),paragraphs);
  assert.ok(!checked.includes('【摘录:'));
 }
 assert.doesNotMatch(formed,/主体核对/u);
 const other=await show({text:lines.slice(0,5).concat('（四）合成新规定。').join('\n')});
 assert.doesNotMatch(other,/主体核对|保证人书面表示放弃/u);
 const changed=await show({text:lines.slice(0,5).concat('（四）债权人有证据证明另一情形。').join('\n')});
 assert.doesNotMatch(changed,/主体核对/u);
 for(const options of [{next:1},{title:'合成法'},{text:lines.concat(lines[2]).join('\n')},
    {text:lines.join('\n')+'\n[不安全](https://example.org)'}]){
  const partial=await show(options);
  assert.deepEqual(answerReferences(partial).get(ref),[lines[0]]);
  assert.match(partial,/摘录未列全/);
  assert.doesNotMatch(partial,/主体核对|https:/u);
 }
 assert.equal(await show({standaloneConsultation:false}),draft);
 assert.doesNotMatch(await show({binding:{...scope,revision:4}}),/主体核对|LAW:|合成例外/u);
});

test('only issued excerpt instructions resolve in visible quotes or the explicit final inventory',async()=>{
 const marker='【摘录:'+receipt.receipt_sha256.slice(-12)+'】';
 const issued={...result,content:[{type:'text',text:JSON.stringify({state:'read',citation_label:ref,receipt,excerpt_request:marker})}]};
 async function deliver(answer,{messages=[question,call,issued],recheck=async()=>source,access=async()=>true,reason='stop',standaloneConsultation=false}={}){
  async function* provider(){
   yield {type:'text-delta',index:0,text:answer};
   yield {type:'block-end',index:0,block:{type:'text',text:answer}};
   yield {type:'finish',reason:{kind:reason}};
  }
  return (await Array.fromAsync(guardStream({sessionId:'s',tools:[],messages},provider,'unused',async()=>scope,recheck,access,
   async()=>({binding:scope,consultedLibrary:true,standaloneConsultation})))).filter(c=>c.type==='text-delta').map(c=>c.text).join('');
 }
 const quoted='逐项核对。\n\n「'+source.text+'」 '+marker;
 const direct=await deliver(quoted);
 assert.equal(direct,'逐项核对。\n\n「'+source.text+'」 '+ref);
 const listed='适用条件待核。\n\n【原文摘录】\n'+marker;
 const inventory=await deliver(listed);
 assert.deepEqual(answerReferences(inventory).get(ref),[source.text]);
 assert.match(inventory,/独立核验的读取记录/);assert.match(inventory,/支持.*待核/);assert(!inventory.includes(marker));
 const analysis='两处付款时间不一致，差额为 18000 元。还需验收单。';
 const copied='\n\n**本轮独立核验的读取记录**\n\n以下为本轮已读原文节选。对正文断言的支持范围及法律适用仍待核对。\n\n《中华人民共和国民法典》\n\n'+marker;
 for(const raw of [analysis+copied,analysis+'「编造」 '+marker+copied,analysis+' LAW:'+'1'.repeat(64)+copied])
  assert.equal(answerReferences(await deliver(raw)).size,0);
 const empty=analysis+'\n\n【原文摘录】';
 const recovered=await deliver(empty);
 const numbered={...receipt,native_ref:{...receipt.native_ref,title:source.title,article:'第一百六十五条'}};
 const response={...issued,content:[{type:'text',text:JSON.stringify({state:'read',citation_label:ref,receipt:numbered,excerpt_request:marker})}]};
 const brief={messages:[question,call,response],standaloneConsultation:true};
 const plain='按合成刑法第165条说明。第166条的条件需另核。';
 for(const draft of [plain,plain+'\n\n【原文摘录】\n'+marker]){
  const shown=await deliver(draft,brief);
  assert.ok(shown.startsWith(plain));assert.deepEqual(answerReferences(shown).get(ref),[source.text]);
  assert.match(shown,/本轮读取记录未覆盖第166条/);
  assert.doesNotMatch(shown,/未覆盖第165条/);
 }
 assert.equal(await deliver(plain,{...brief,standaloneConsultation:false}),plain);
 assert.equal(await deliver('示例 `第165条`',brief),'示例 `第165条`');
 assert.equal(await deliver('只讨论第166条。',brief),'只讨论第166条。');
 assert.doesNotMatch(await deliver(plain,{...brief,access:async()=>false}),/第165条|LAW:/);
 // A stray request in a separate paragraph must not replace the whole consultation.
 const prose='请先核对签字身份、责任范围和期限。';
 for(const suffix of ['【原文摘录】\n- '+marker,'**【原文摘录】**\n'+marker,'【原文摘录】\n【摘录:abc】',marker,'虚构断言。 '+marker]){
  const draft=prose+'\n\n'+suffix;
  const out=await deliver(draft,brief);
  assert.ok(out.startsWith(prose));
  assert.match(out,/摘录.*未通过/);
  assert.doesNotMatch(out,/虚构断言|LAW:|【摘录|原文摘录/);
  assert.doesNotMatch(await deliver(draft,{...brief,access:async()=>false}),/请先核对|LAW:/);
 }
 assert.doesNotMatch(await deliver(prose+'\n\n「伪造原文」 '+marker,brief),/伪造原文|LAW:/);
 const mixed=await deliver(quoted+'\n\n【原文摘录】\n【摘录:abc】',brief);
 assert.deepEqual(answerReferences(mixed).get(ref),[source.text]);
 assert.match(mixed,/摘录.*未通过/);
 assert.doesNotMatch(await deliver('「虚构引文」 LAW:1234\n\n'+marker,brief),/虚构引文|LAW:1234/);
 assert.doesNotMatch(await deliver(prose+'\n\n'+marker,{...brief,standaloneConsultation:false}),/请先核对|LAW:/);
 assert.ok(recovered.startsWith(analysis));
 assert.deepEqual(answerReferences(recovered).get(ref),[source.text]);
 assert.match(recovered,/独立核验的读取记录/);
 assert.doesNotMatch(recovered,/【原文摘录】/);
 const stale=await deliver(empty,{recheck:async()=>({...source,scope:{project:'foreign',revision:2}})});
 assert.ok(stale.startsWith(analysis));assert.doesNotMatch(stale,/LAW:|合成旧条文/);
 assert.doesNotMatch(await deliver(empty,{access:async()=>false}),/18000|LAW:/);
 assert.equal(await deliver(analysis),analysis);
 assert.deepEqual([...answerReferences(await deliver(empty,{messages:[question,call,issued,question]}))],[]);
 assert.deepEqual([...answerReferences(await deliver('示例\n\n```\n【原文摘录】'))],[]);
 const badAppendix='\n\n【原文摘录】\n【摘录:000000000000】';
 const partial=await deliver(analysis+badAppendix+'\n'+marker);
 assert.ok(partial.startsWith(analysis));
 assert.match(partial,/摘录.*未通过/);
 assert.deepEqual(answerReferences(partial).get(ref),[source.text]);
 assert.doesNotMatch(partial,/000000000000/);
 assert.doesNotMatch(await deliver(analysis+badAppendix,{access:async()=>false}),/18000/);
 assert.doesNotMatch(await deliver('「虚构原句」 LAW:1234'+badAppendix),/虚构原句|LAW:1234/);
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
