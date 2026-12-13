// Offline projection of saved model messages. No provider, credentials or model client is used.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,copyFileSync,cpSync,mkdirSync,writeFileSync} from 'node:fs';
import {mkdtempDisposable} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import campaign from './campaign.cjs';
import {answerReferences,savedEvidence} from '../../../plugins/knowledge/history.mjs';
import {guardStream} from '../../../plugins/verified-delivery/core.mjs';
import {createKnowledgeProgress} from '../../../desktop/integration/knowledge-budget.mjs';
import {runAgent} from '../kernel.mjs';

const here=dirname(fileURLToPath(import.meta.url)),root=resolve(here,'../../../..');
const local=join(root,'.local/legal-kb'),baseline=join(root,'harness/.local/quality-baseline');
const json=file=>JSON.parse(readFileSync(file,'utf8'));
const digest=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const auditFile=join(local,'k10-audit.json'),lawFile=join(local,'k10-law-review.json');
const caseFile=join(local,'k10-case-review.json'),ledger=join(baseline,'legal-knowledge-budget.json');
assert.equal(digest(auditFile),'5c1c8facbfb2d84bb084c2a2173b1de3766de3fd189e376bf03a2315a7e796c5');
assert.equal(digest(lawFile),'a6f169fa3487492ccccad3b65c96d67e18446fd0375b324c625cf2c902306687');
assert.equal(digest(caseFile),'5f1f3ae1dd63a2401cc161b34651cb702d385d27cf1fe83ec64572c4f9e60d54');
const audit=json(auditFile),frozen=json(lawFile),frozenBinding=json(caseFile).production_answer_binding;
const ledgerBefore=digest(ledger);
const priorFile=join(local,'k10-offline-replay.json');
assert.equal(digest(priorFile),'01cf80cb6681826f6d0f1a9811a502ccb2e1130f0185555dccad2d9f376b89e2');
const prior=new Map(json(priorFile).cases.map(c=>[c.id,c]));
const artifacts=process.env.QX_K10_REPLAY_EVIDENCE;
if(artifacts)mkdirSync(artifacts,{recursive:true});
assert.equal(ledgerBefore,audit.accounting.ledgerSha256);
for(const run of audit.batches){
 const dir=join(baseline,run.id);
 if(run.promptfoo)assert.equal(digest(join(dir,'promptfoo.json')),run.promptfoo);
 for(const s of json(join(dir,'manifest.json')).sourceHashes.filter(x=>/assertions\.js$|legal-knowledge\/campaign\.cjs$/.test(x.path))){
  assert.equal(digest(join(root,'harness',s.path)),s.sha256);
 }
}

function budgetProjection(events){
 const budget=createKnowledgeProgress(),transitions=[],denials=[];
 for(const event of events){
  if(event.type==='tool/call'){
   const {name,arguments:encoded,step}=event.data;
   let args;try{args=JSON.parse(encoded);}catch{args={};}
   if(budget.deny(name,args))denials.push({step,name});
  }
  const before=budget.mode;
  budget.observe(event);
  if(budget.mode!==before)transitions.push({step:event.data.step+1,mode:budget.mode});
 }
 return {transitions,denials};
}

function* recordedResponse(blocks){
 for(const [index,block] of blocks.entries()){
  yield {type:'block-start',index,blockType:block.type};
  if(block.type==='text')yield {type:'text-delta',index,text:block.text};
  if(block.type==='tool-call')yield {type:'tool-call-delta',index,id:block.id,name:block.name,argumentsDelta:block.arguments};
  yield {type:'block-end',index,block};
 }
 yield {type:'finish',reason:{kind:blocks.some(b=>b.type==='tool-call')?'tool-calls':'stop'}};
}

async function contractReplay(r,file,budget,workspace){
 const python=process.env.QX_TEST_PYTHON||join(root,'.local/qa-payload/runtime/python/python.exe');
 const verified=JSON.parse(execFileSync(python,['-X','utf8',join(here,'replay_material_reads.py'),file,workspace],
  {encoding:'utf8',windowsHide:true,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',DEEPSEEK_API_KEY:'',OPENAI_API_KEY:''}}));
 const scope={project:r.finalization.case.case.id,revision:0},fullReads=[];
 let index=0;
 const calls=new Map(),messages=[];
 const materialized=[];
 for(const e of r.events){
  if(e.type==='user/message'){messages.push({...e.data,role:'user'});continue;}
  if(e.type==='tool/call'){calls.set(e.data.callId,e.data.name);continue;}
  if(e.type==='assistant/message'){
   materialized.push({step:e.data.step,blocks:e.data.message.content,messages:[...messages]});
   messages.push(e.data.message);
  }
  if(e.type==='tool/result'){
   let m=e.data.message;
   if(calls.get(m.toolCallId)==='mcp__qx_legal__read_case_material'&&!m.isError){
    const value=verified[index++];
    assert.equal(value.case_id,scope.project);
    if(value.historical_snapshot)assert(!value.payment_review);
    else assert(value.payment_review?.terms?.length>=2);
    fullReads.push(...value.chunks.map(c=>c.read_id));
    m={...m,content:[{type:'text',text:JSON.stringify(value)}]};
   }
   messages.push(m);
  }
 }
 assert.equal(index,verified.length);
 const completed=r.termination==='completed';
 const selected=completed?materialized.at(-1):materialized.find(m=>m.step===budget.transitions.find(t=>t.mode==='final')?.step);
 assert(selected,'expected an archived response for the reserved step');
 const pending=[...selected.messages];
 if(!completed)pending.push({role:'user',source:{kind:'qx-knowledge-budget',form:'notice'},content:[{type:'text',text:'本轮保留答复步骤。'}]});
 const options={messages:pending,sessionId:'frozen-contract-replay',tools:completed?[{name:'read_case_material'}]:[],signal:new AbortController().signal};
 async function deliver(bind,blocks=selected.blocks){
  const output=[];let providerEntered=false;
  for await(const chunk of guardStream(options,()=>{providerEntered=true;return recordedResponse(blocks);},workspace,bind))output.push(chunk);
  const texts=output.filter(c=>c.type==='text-delta').map(c=>c.text);
  return {text:texts.join(''),sourceBlock:texts.find(t=>t.includes('**合同原文核对**')),reason:output.at(-1).reason.kind,providerEntered};
 }
 const current=await deliver(async()=>scope);
 const sideChannel='合成旧案独有付款记录',oldBlocks=[{type:'text',text:sideChannel}];
 const different=await deliver(async()=>({project:'synthetic-foreign',revision:1}),oldBlocks);
 let checks=0;
 const revoked=await deliver(async()=>++checks===1?scope:{project:'synthetic-foreign',revision:1},oldBlocks);
 const material=join(workspace,'合成材料.txt'),kept=readFileSync(material);
 let stale;
 try{writeFileSync(material,'已变更的合成原文');stale=await deliver(async()=>scope,oldBlocks);}
 finally{writeFileSync(material,kept);}
 const hasFinding=text=>text.includes('**合同原文核对**')&&text.includes('60%')&&text.includes('50%')&&text.includes('比例不一致');
 assert(hasFinding(current.text)&&current.reason==='stop');
 assert(!hasFinding(different.text)&&!hasFinding(revoked.text));
 assert(!different.providerEntered);
 for(const denied of [different,revoked,stale])assert(!denied.text.includes(sideChannel)&&!denied.text.includes('60%'));
 const replay=await fullHarnessReplay(r,workspace,verified,file);
 assert(hasFinding(replay.finalText)&&replay.termination==='completed',r.id+': '+JSON.stringify(replay.events.at(-1))+' / '+replay.finalText);
 return {readIds:[...new Set(fullReads)],originalReported: /60[%％]/.test(r.finalText)&&/50[%％]/.test(r.finalText),
  usedArchivedResponseStep:selected.step,type:completed?'saved_final_prose':'saved_tool_request_replayed_at_reserved_step',
  verifiedSection:current.sourceBlock.trim(),reason:current.reason,foreignAndRevokedRawTextWithheld:true,changedSourceWithheld:true,
  harness:{steps:replay.steps,termination:replay.termination,delivered:replay.finalText}};
}

function originalRead(workspace,project,action,args){
 assert(['law_history','history','citation','check_access'].includes(action));
 const python=process.env.QX_TEST_PYTHON||join(root,'.local/qa-payload/runtime/python/python.exe');
 const out=execFileSync(python,['-X','utf8',join(root,'harness/bridge/knowledge.py'),'--workspace',workspace],{
  encoding:'utf8',windowsHide:true,input:JSON.stringify({action,args,project}),
  env:{...process.env,QX_LAW_LIBRARY_ROOT:join(local,'json-sample-library'),QX_LEGACY_ROOT:join(root,'harness/legacy'),
   PYTHONDONTWRITEBYTECODE:'1',DEEPSEEK_API_KEY:'',OPENAI_API_KEY:''}});
 const restored=JSON.parse(out);assert(restored.ok,restored.error);return restored.result;
}

async function fullHarnessReplay(r,workspace,verified=[],originalFile){
 const method='legal-library/workbench/legal-research.md';
 mkdirSync(dirname(join(workspace,method)),{recursive:true});
 copyFileSync(join(root,'harness/workspace-seed',method),join(workspace,method));
 const header=r.events.find(e=>e.type==='request/header').data.header;
 const tools=header.tools.filter(t=>!['skill','read_method_reference'].includes(t.name));
 const prompt=r.events.find(e=>e.type==='user/message'&&e.data.source?.kind==='user').data.content[0].text;
 let step=0;
 const byShape=args=>JSON.stringify(Object.entries(args).sort(([a],[b])=>a.localeCompare(b)));
 const used=new Set(),materialByTrace=new Map();
 let readCursor=0;
 for(const [i,t] of r.trace.entries())if(t.name==='read_case_material'&&!t.result.is_error)materialByTrace.set(i,verified[readCursor++]);
 const steps=new Map(r.events.filter(e=>e.type==='assistant/message').map(e=>[e.data.step,e.data.message.content]));
 if(campaign.cases.find(c=>c.id===r.id)?.route==='kb'){
  cpSync(join(dirname(originalFile),'workspace/knowledge'),join(workspace,'knowledge'),{recursive:true});
 }
 function historyRun(action,args,project){
  assert.equal(project,r.finalization.case.case.id);
  return originalRead(workspace,project,action,args);
 }
 return runAgent({workspace,caseId:r.finalization.case.case.id,skillsRoot:join(root,'harness/config/skills'),tools,prompt,
  historyRun,
  respond:async()=>{step++;const blocks=steps.get(step);assert(blocks,'No saved response for step '+step);return {blocks};},
  execute:async(name,args)=>{
   const i=r.trace.findIndex((row,j)=>!used.has(j)&&(row.name===name||'mcp__qx_legal__'+row.name===name)&&byShape(args)===byShape(row.args));
   assert(i>=0,'Tool result missing in original recording: '+name);used.add(i);
   return materialByTrace.get(i)?{is_error:false,result:materialByTrace.get(i)}:r.trace[i].result;
  }});
}

const cases=[];
for(const original of frozen.live_review){
 const file=resolve(root,original.result_path),r=json(file);
 assert.equal(digest(file),original.result_sha256);
 const score=campaign.evaluate(r,campaign.cases.find(c=>c.id===r.id));
 assert.equal(score.pass,original.mechanical_pass);
 const visible=answerReferences(r.finalText),frozenRefs=frozenBinding.all_final_slots.find(row=>row.case===r.id);
 const refs=[];
 for(const {ref} of frozenRefs.check){
  const saved=r.events.findLast(e=>e.type==='assistant/message'&&e.data.message.content.some(b=>b.type==='text'&&b.text===r.finalText));
  try{
   const binding=savedEvidence(r.events,saved.sessionId||'',saved.seq,ref,{sameTurn:true});
   refs.push({ref,visible:visible.has(ref),quotes:binding.quotes.length,ranges:binding.quoteRanges});
  }catch(e){refs.push({ref,visible:visible.has(ref),quotes:0,error:e.message});}
 }
 const budget=budgetProjection(r.events);
 let payment,kernel;
 const scratch=await mkdtempDisposable(join(tmpdir(),'qx-k10-replay-'));
 try{
  if(r.id.startsWith('law-kb-contract')){
   payment=await contractReplay(r,file,budget,scratch.path);
   kernel={termination:payment.harness.termination,steps:payment.harness.steps};
  }else{
   const replay=await fullHarnessReplay(r,scratch.path,[],file);
   const answer=replay.events.findLast(e=>e.type==='assistant/message');
   const now=[];
   if(answer&&replay.termination==='completed'){
    for(const ref of answerReferences(replay.finalText).keys()){
     try{
      const b=savedEvidence(replay.events,answer.sessionId||'',answer.seq,ref,{sameTurn:true});
      const doc=originalRead(scratch.path,r.finalization.case.case.id,b.action,b.action==='law_history'?{receipt:b.receipt}:{receipt:b.receipt,text:b.text});
      assert.equal(doc.text,b.text);assert(b.quotes.length&&b.quotes.every(q=>doc.text.includes(q)));
      now.push({ref,matched:true,article:b.receipt.native_ref?.article,quoteRanges:b.quoteRanges,quotes:b.quotes});
     }catch(error){now.push({ref,matched:false,reason:error.message});}
    }
   }
   kernel={termination:replay.termination,steps:replay.steps,originalTextPreserved:replay.finalText===r.finalText,finalCitations:now,
    toolErrors:replay.events.filter(e=>e.type==='tool/result'&&e.data.message?.isError).map(e=>({
     step:e.data.step,callId:e.data.message.toolCallId,reason:e.data.message.content.find(b=>b.type==='text')?.text?.slice(0,300)})),
    notice:replay.events.filter(e=>e.type==='user/message'&&e.data?.source?.kind==='qx-knowledge-budget').at(-1)?.data?.content?.[0]?.text};
   if(prior.get(r.id).kernel.termination==='blocked'){
    kernel.partialText=replay.finalText;
    if(artifacts)writeFileSync(join(artifacts,r.id+'.json'),JSON.stringify({caseId:r.finalization.case.case.id,original:original.result_path,
     sessionId:answer.sessionId,seq:answer.seq,events:replay.events,finalText:replay.finalText,recheckErrors:replay.recheckErrors},null,2)+'\n');
   }
   if(r.termination==='completed'){
    assert.equal(kernel.termination,'completed');
    for(const ref of refs.filter(x=>x.quotes>0))assert(now.some(c=>c.ref===ref.ref&&c.matched),'Recovered source lost in current Harness: '+ref.ref);
   }
  }
 }finally{await scratch.remove();}
 cases.push({id:r.id,result:original.result_path,sha256:original.result_sha256,originalTermination:r.termination,
  frozenScore:score.pass,originalBound:frozenRefs.matching_quotes,refs,budget,payment,kernel});
 assert.equal(digest(file),original.result_sha256);
}
assert.equal(cases.length,9);
// These are delivery checks on the frozen inputs, independent of their historical legal scores.
const expectedBindings=new Map([['law-kb-scope',1],['law-kb-guarantee',2],['law-kb-local-version',2]]);
const candidates=cases.flatMap(c=>c.refs);
assert.equal(candidates.length,10);
for(const c of cases){
 const expected=expectedBindings.get(c.id)??0;
 assert.equal(c.refs.filter(r=>r.quotes>0).length,expected,c.id+' archived bindings');
 if(prior.get(c.id).kernel.termination==='blocked'){
  assert.equal(c.kernel.termination,'completed',c.id+' must deliver a partial answer');
  assert.match(c.kernel.partialText,/已核对的原文/);
  assert.match(c.kernel.partialText,/仍需核对/);
  assert.match(c.kernel.partialText,/工具执行记录：/);
  if(c.id==='law-kb-amendment-repeat'){
   assert.deepEqual(c.kernel.toolErrors,[]);
   assert.doesNotMatch(c.kernel.partialText,/读取失败|查询失败|预算受限/u);
   assert.match(c.kernel.partialText,/案件材料读取未取得结果/u);
  }else assert.match(c.kernel.partialText,/失败/);
  assert.match(c.kernel.partialText,/查询成功，返回0条候选/);
  if(c.id==='law-kb-template'){
   assert.match(c.kernel.partialText,/历史样稿.+征求意见稿.+附件二未收到/u);
   assert.match(c.kernel.partialText,/正式公布/u);
   assert.equal(c.kernel.finalCitations.filter(r=>r.ref.startsWith('KB:')).length,1);
   assert.equal(c.kernel.finalCitations.length,4);
   assert.deepEqual(c.kernel.finalCitations.filter(r=>r.ref.startsWith('LAW:')).map(r=>r.article),
    ['第一千一百三十九条','第一千一百零五条','第六百五十八条']);
  }else{
   assert.match(c.kernel.partialText,/2024年2月/u);
   assert.match(c.kernel.partialText,/题述行为时间 3月/u);
   if(c.id==='law-kb-amendment-repeat'){
    // Both dated reads now arrive under the same old LAW label. It cannot choose one receipt.
    assert.deepEqual(c.kernel.finalCitations.map(r=>r.article),['第一条']);
    assert.match(c.kernel.partialText,/1 个引用未通过当前原件、唯一收据或逐字位置核验/u);
   }else{
    assert.match(c.kernel.partialText,/修正案（十二）.+第一项、第八项/u);
    assert.deepEqual(c.kernel.finalCitations.map(r=>r.article),['第一百六十五条','第一条']);
   }
  }
  assert(c.kernel.finalCitations.every(r=>r.matched),c.id+' partial answer bindings');
 }else if(c.id==='law-kb-scope-repeat'){
  // The saved answer named its own KB receipt without an anchored quote. Current delivery verifies its extract.
  const rows=c.kernel.finalCitations;assert.equal(c.refs.length,1);assert.equal(c.refs[0].quotes,0);
  assert.equal(rows.length,1);assert.equal(rows[0].ref,c.refs[0].ref);assert(rows[0].matched);
  assert.match(rows[0].quotes.join('\n'),/付款凭证尚未收到/u);
 }else assert.equal(c.kernel.finalCitations?.filter(r=>r.matched).length??0,expected,c.id+' replayed bindings');
 assert(c.kernel.steps<16,c.id+' exhausted the final response step');
 assert.equal(c.kernel.termination,'completed',c.id);
}
assert.equal(cases.filter(c=>c.payment).length,2);
assert.equal(digest(ledger),ledgerBefore);
assert.equal(digest(priorFile),'01cf80cb6681826f6d0f1a9811a502ccb2e1130f0185555dccad2d9f376b89e2');
console.log(JSON.stringify({type:'offline_saved_trace_replay',ledgerSha256:ledgerBefore,modelRequests:0,
 frozenScore:cases.filter(c=>c.frozenScore).length,originalBound:frozenBinding.population.recognized_with_matching_quote,
 candidates:candidates.length,bound:candidates.filter(r=>r.quotes>0).length,
 partialAnswers:cases.filter(c=>c.kernel.partialText).length,
 partialBindings:cases.filter(c=>c.kernel.partialText).flatMap(c=>c.kernel.finalCitations).filter(r=>r.matched).length,cases},null,2));
