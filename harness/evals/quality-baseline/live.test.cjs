const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const input={messages:[{role:'user',content:[{type:'text',text:'完全虚构的预算检查'}]}],tools:[],signal:new AbortController().signal};
test('K10 keeps pre-delivery assistant blocks apart from the guarded answer and preserves earlier attempts',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qx-eval-assistant-')),before={...process.env},fetch=global.fetch;
 t.after(()=>{global.fetch=fetch;process.env=before;fs.rmSync(tmp,{recursive:true,force:true});});
 const directory=path.join(tmp,'case'),retry=path.join(tmp,'case-retry'),other=path.join(tmp,'workflow');
 for(const d of [directory,retry,other])fs.mkdirSync(d);
 const audit=d=>path.join(d,'provider-assistant.jsonl'),ledger=path.join(tmp,'ledger.json');
 const secret='synthetic-never-valid',prompt='request-only-private-marker',raw='合成断言。「没有核验过的句子」 LAW:1234abcd';
 const tool='mcp__qx_knowledge__search_law',args='{"query":"合成法条"}';
 Object.assign(process.env,{QX_REAL_MODEL_TEST:'1',QX_EVAL_BUDGET_CNY:'3',QX_EVAL_SUITE:'legal-knowledge',DEEPSEEK_API_KEY:secret});
 let count=0;
 global.fetch=async()=>{
  count++;
  const message=count===1?{tool_calls:[{id:'c1',type:'function',function:{name:tool,arguments:args}}]}:{content:count===5?secret:raw};
  return {ok:true,status:200,json:async()=>({id:'provider-id-'+count,model:'fixture',created:42,
   choices:[{finish_reason:count===1?'tool_calls':'stop',message:{...message,extra:secret}}],
   extra_untrusted_headers:secret,usage:{prompt_tokens:3,completion_tokens:2}})};
 };
 const {responder}=await import('./live.mjs'),{runAgent}=await import('./kernel.mjs');
 const run=await runAgent({workspace:directory,skillsRoot:directory,prompt,caseId:'case',
  respond:responder(directory,ledger,true),tools:[{name:tool,description:'test search',parameters:{type:'object',properties:{query:{type:'string'}}}}],
  execute:async()=>({is_error:false,result:{state:'ready',matches:[]}})});
 assert.equal(run.termination,'completed');assert.match(run.finalText,/引用编号不完整/);assert(!run.finalText.includes(raw));
 assert(fs.existsSync(audit(directory)),'K10 must persist the original assistant blocks before delivery');
 const original=fs.readFileSync(audit(directory),'utf8'),rows=original.trim().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(rows.map(row=>row.step),[1,2]);
 assert.deepEqual(rows.map(row=>row.providerReceipt.id),['provider-id-1','provider-id-2']);
 assert.deepEqual(rows.map(row=>row.requestId),JSON.parse(fs.readFileSync(ledger)).requests.map(row=>row.id));
 assert.deepEqual(rows[0].blocks,[{type:'tool-call',id:'c1',name:tool,arguments:args}]);
 assert.deepEqual(rows[1].blocks,[{type:'text',text:raw}]);
 assert.deepEqual(Object.keys(rows[1]).sort(),['blocks','providerReceipt','requestId','step']);
 assert(!original.includes(prompt)&&!original.includes(secret));
 await responder(retry,ledger,true)(input);
 assert.equal(fs.readFileSync(audit(directory),'utf8'),original);
 assert.equal(JSON.parse(fs.readFileSync(audit(retry))).providerReceipt.id,'provider-id-3');
 await responder(other,ledger)(input);
 assert.equal(fs.existsSync(audit(other)),false);
 const echoed=path.join(tmp,'credential-echo');fs.mkdirSync(echoed);
 const echoResult=await responder(echoed,ledger,true)(input);assert.equal(echoResult.blocks[0].text,secret);
 assert.deepEqual(JSON.parse(fs.readFileSync(audit(echoed))),{step:1,status:'credential_echo_omitted'});
});
test('a new legal evaluation and its retry share a separate ledger and preserve the frozen campaign',async t=>{
 const provider=require('./provider.cjs');
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qx-legal-ledger-'));
 t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
 const original=path.join(tmp,'legal-knowledge-budget.json');
 fs.writeFileSync(original,'frozen bytes');
 for(const id of [undefined,'','../old','A/B','two campaigns'])assert.throws(()=>provider.legalLedgerName(id));
 const file=path.join(tmp,provider.legalLedgerName('k10-retest-20261201'));
 assert.notEqual(file,original);
 assert.notEqual(provider.legalLedgerName('another-authorization'),path.basename(file));
 const before={...process.env},fetch=global.fetch;
 t.after(()=>{global.fetch=fetch;process.env=before;});
 Object.assign(process.env,{QX_REAL_MODEL_TEST:'1',QX_EVAL_BUDGET_CNY:'3',QX_EVAL_SUITE:'legal-knowledge',DEEPSEEK_API_KEY:'synthetic-never-valid'});
 let count=0;
 global.fetch=async()=>++count===1?{ok:false,status:503}:{ok:true,status:200,json:async()=>({
  choices:[{finish_reason:'stop',message:{content:'合成回答'}}],usage:{prompt_tokens:10,completion_tokens:2}})};
 const {responder}=await import('./live.mjs');
 await assert.rejects(responder(path.join(tmp,'attempt-one'),file)(input),/503/);
 await responder(path.join(tmp,'attempt-two'),path.join(tmp,provider.legalLedgerName('k10-retest-20261201')))(input);
 const ledger=JSON.parse(fs.readFileSync(file,'utf8'));
 assert.equal(ledger.cap,3);assert.equal(ledger.requests.length,2);
 assert.equal(ledger.requests[0].httpStatus,503);assert.ok(ledger.requests[0].reserved>0);
 assert.equal(ledger.requests[1].httpStatus,200);assert.ok(ledger.requests[1].cost>0);
 assert.equal(fs.readFileSync(original,'utf8'),'frozen bytes');assert.equal(count,2);
});
test('real Harness followup and tool result serialize to valid DeepSeek messages',async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qx-eval-role-')),before={...process.env},fetch=global.fetch;
 try{
  Object.assign(process.env,{QX_REAL_MODEL_TEST:'1',QX_EVAL_BUDGET_CNY:'3',DEEPSEEK_API_KEY:'synthetic-never-valid'});
  let calls=0;
  global.fetch=async(_url,options)=>{
   const body=JSON.parse(options.body);
   assert(body.messages.every(m=>['system','user','assistant','tool'].includes(m.role)));
   assert(body.messages.some(m=>m.role==='user'&&m.content==='合成角色回归'));
   if(++calls===1)return {ok:true,status:200,json:async()=>({choices:[{finish_reason:'tool_calls',message:{tool_calls:[
    {id:'test-call',type:'function',function:{name:'read_sample',arguments:'{}'}}]}}]})};
   assert(body.messages.some(m=>m.role==='tool'&&m.tool_call_id==='test-call'&&m.content.includes('原文')));
   return {ok:true,status:200,json:async()=>({choices:[{finish_reason:'stop',message:{content:'读回成功'}}]})};
  };
  const {responder}=await import('./live.mjs'),{runAgent}=await import('./kernel.mjs');
  const result=await runAgent({workspace:tmp,skillsRoot:tmp,prompt:'合成角色回归',respond:responder(path.join(tmp,'case')),
   tools:[{name:'read_sample',description:'读合成样本',parameters:{type:'object',properties:{}}}],
   execute:async()=>({is_error:false,result:{quote:'原文'}})});
  assert.equal(result.finalText,'读回成功',JSON.stringify(result.events.at(-1)));
  assert.equal(calls,2);
 }finally{global.fetch=fetch;process.env=before;fs.rmSync(tmp,{recursive:true,force:true});}
});
test('live adapter shares and settles a run ledger across cases without network',async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qx-eval-budget-')),before={...process.env},fetch=global.fetch;
 try{
  process.env.QX_REAL_MODEL_TEST='1';process.env.QX_EVAL_BUDGET_CNY='2';process.env.DEEPSEEK_API_KEY='synthetic-never-valid';
  let calls=0;global.fetch=async(url,options)=>{calls++;assert.equal(url,'https://api.deepseek.com/chat/completions');assert.equal(JSON.parse(options.body).model,'deepseek-flash');
   return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:'待核'}}],usage:{prompt_tokens:20,completion_tokens:10}})};};
  const {responder}=await import('./live.mjs');
  await responder(path.join(tmp,'first'))(input);await responder(path.join(tmp,'second'))(input);
  const ledger=fs.readFileSync(path.join(tmp,'live-budget.json'),'utf8');assert.equal(JSON.parse(ledger).requests.length,2);assert.equal(calls,2);
  assert(!ledger.includes(process.env.DEEPSEEK_API_KEY));assert(!fs.existsSync(path.join(tmp,'live-budget.json.lock')));
 }finally{global.fetch=fetch;process.env=before;fs.rmSync(tmp,{recursive:true,force:true});}
});
test('live adapter denies concurrent budget access before a second request',async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qx-eval-lock-')),before={...process.env},fetch=global.fetch;
 let release,entered;const ready=new Promise(r=>entered=r);const gate=new Promise(r=>release=r);
 try{
  process.env.QX_REAL_MODEL_TEST='1';process.env.QX_EVAL_BUDGET_CNY='2';process.env.DEEPSEEK_API_KEY='synthetic-never-valid';
  let calls=0;global.fetch=async()=>{calls++;entered();await gate;return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:'待核'}}]})};};
  const {responder}=await import('./live.mjs');const first=responder(path.join(tmp,'first'))(input);await ready;
  await assert.rejects(responder(path.join(tmp,'second'))(input),/EEXIST/);assert.equal(calls,1);release();await first;
  const ledger=JSON.parse(fs.readFileSync(path.join(tmp,'live-budget.json'),'utf8'));assert.equal(ledger.requests.length,1);assert(ledger.requests[0].reserved>0);assert.equal(ledger.requests[0].cost,undefined);
 }finally{release?.();global.fetch=fetch;process.env=before;fs.rmSync(tmp,{recursive:true,force:true});}
});
test('legal recovery reuses documented cache usage while retaining every unmetered reservation',async()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qx-eval-priced-')),file=path.join(tmp,'live-budget.json');
 const before={...process.env},fetch=global.fetch;
 try{
  Object.assign(process.env,{QX_REAL_MODEL_TEST:'1',QX_EVAL_SUITE:'legal-knowledge',QX_EVAL_BUDGET_CNY:'3',DEEPSEEK_API_KEY:'synthetic-never-valid'});
  const {createBudget}=require('../../scripts/skill-eval-budget.cjs'),old=createBudget(file,3);
  old.reserve('unknown',0.2);
  const previous=old.reserve('cached',2.28);
  old.settle(previous,{prompt_tokens:1140000,prompt_cache_hit_tokens:1140000,prompt_cache_miss_tokens:0,completion_tokens:0});
  const usage={prompt_tokens:1000,prompt_cache_hit_tokens:800,prompt_cache_miss_tokens:200,completion_tokens:150};
  global.fetch=async()=>({ok:true,status:200,json:async()=>({model:'deepseek-flash',id:'test',usage,
   choices:[{finish_reason:'stop',message:{content:'已完成'}}]})});
  const {responder}=await import('./live.mjs');
  await responder(path.join(tmp,'new-case'),file)(input);
  const current=createBudget(file,3,{cacheHitRate:0.04});
  assert.equal(current.state.requests.length,3);
  assert.equal(current.state.requests[0].reserved,0.2);
  assert.equal(current.state.requests[2].cost,0.001632);
  assert(Math.abs(current.total()-(0.2+0.0456+0.001632))<1e-12);
 }finally{global.fetch=fetch;process.env=before;fs.rmSync(tmp,{recursive:true,force:true});}
});
