import test from 'node:test';
import assert from 'node:assert/strict';
import {answerEvents,answerReferences,checkContextAccess,contextDocuments,savedEvidence} from './history.mjs';

const id='a'.repeat(64),ref='LAW:'+id,quote='本条取值为150%。';

test('a dated comparison row retains only the timing supported by its own rechecked receipt',async()=>{
  const {guardCitedAnswer}=await import('./history.mjs');
  const scope={project:'synthetic',revision:1},date='2025-04-15',effective='2025-04-01';
  const receipt={kind:'law'},reads=new Map([[ref,{receipt}]]);
  const text='第二条 文书应当载明日期。',cited='「'+text+'」 '+ref;
  const quality={context:{conduct_date:date},time_check:'conduct_on_or_after_amendment',
    relations:[{relation:'amends',effective_from:effective}]};
  const run=(row,q=quality)=>guardCitedAnswer({text:row+'\n\n另有错引「原文未载。」 '+ref,sessionId:'s',scope,reads},
    async()=>({reference:ref,kind:'law',scope,text,quality:q}));
  const header='**'+date+'｜处施行后，本案确定有责**：';
  const kept=await run(header+cited);
  assert(kept.replacement.includes('行为日在修正案施行日或之后。'+cited));
  assert(!kept.replacement.includes('本案确定有责'));
  const heading='**2025‑04‑15**：此次读取时点在修正案施行后，个案判断未经审核：\n';
  const typeset=await run(heading+cited);
  assert(typeset.replacement.includes('行为日在修正案施行日或之后。'+cited));
  assert(!typeset.replacement.includes('个案判断未经审核'));
  assert((await run(heading.replace('04‑15','04‑16')+cited)).missing.some(m=>m.code==='conduct_date_mismatch'));
  assert(!(await run(heading.replace('读取时点','查询时点')+cited)).replacement.includes('行为日在修正案施行日或之后。'+cited));
  const wrong=await run(header.replace(date,'2025-04-16')+cited);
  assert(wrong.missing.some(m=>m.code==='conduct_date_mismatch'));assert.equal(wrong.matched.length,0);
  for(const result of [await run(header.replace('处施行后','处施行前')+cited),
    await run('查询日 '+header+cited),await run(header+'\n另段的引文：'+cited),
    await run(header+cited,{...quality,relations:[]}),
    await run(header+cited,{...quality,relations:[{relation:'amends',effective_from:'2025-05-01'}]}),
    await run(header+'「原文未载。」 '+ref)]){
    assert(!result.replacement.includes('行为日在修正案施行日或之后。'+cited));
  }
});

test('partial law answers keep independently checked paragraphs and separate open questions from findings',async()=>{
  const {guardCitedAnswer}=await import('./history.mjs');
  const other='LAW:'+'b'.repeat(64),scope={project:'case-a',revision:0};
  const text='国有公司、企业的董事、经理利用职务便利',date='2024-02-12';
  const reads=new Map([ref,other].map(reference=>[reference,{receipt:{kind:'law',reference}}]));
  const source={kind:'law',scope,title:'合成法规',quality:{context:{conduct_date:date},flags:['older_wording_incomplete_for_current_rule']}};
  const check=(input,body=text)=>guardCitedAnswer({text:input,sessionId:'s',scope,reads},async({receipt})=>({
    ...source,reference:receipt.reference,text:receipt.reference===ref?body:'本办法自2024年3月1日起施行。'}));
  const lead=date+' 的行为日，现有旧条列出了经营主体，是否符合这些身份仍待查明。',line='「'+text+'」 '+ref;
  const problem='「本办法自2024年3月2日起施行。」 '+other;
  const issues='1. **各案的主体性质与职务**未知。随后直接宣布有罪。\n2. **程序状态与追诉时效**未知。';
  const mixed=await check([problem,lead+line,'| 判断 | 当时不构成该罪 |',issues].join('\n\n'));
  assert(mixed.replacement.includes(lead+line));assert.deepEqual([...answerReferences(mixed.replacement)],[[ref,[text]]]);
  assert.match(mixed.replacement,/主体|身份/);assert.match(mixed.replacement,/程序.{0,8}时效/);
  assert.doesNotMatch(mixed.replacement,/随后直接宣布|当时不构成该罪|3月2日/);
  for(const unsafe of [lead+'因此已构成犯罪。',lead.replace('仍待查明','已确认'),
    '是否符合该条件仍待查明。不过本案无需再审。','| 现有旧条明确不予追诉 |']){
    const part=await check(problem+'\n\n'+unsafe+line);
    assert(!part.replacement.includes(unsafe));assert.deepEqual([...answerReferences(part.replacement)],[[ref,[text]]]);
  }
  const wrong=await check(lead.replace(date,'2024-03-12')+line);
  assert(wrong.missing.some(x=>x.code==='conduct_date_mismatch'));assert(!wrong.matched.length);
  assert(!wrong.replacement.includes('2024-03-12 的行为日'));assert(wrong.replacement.includes(line));
  for(const label of ['查询日：2024-03-12','发布日期：2024-03-12','资料原话“2024-03-12 的行为日”']){
    assert.equal((await check(label+'。'+line)).replacement,null);
  }
  const otherLead='本案已构成犯罪。';
  const contaminated=await check(problem+'\n\n'+otherLead+'\n'+lead+line);
  assert(!contaminated.replacement.includes(otherLead));
  const mismatchedRole=await check(problem+'\n\n'+lead+'「款项已经支付。」 '+ref,'款项已经支付。');
  assert(!mismatchedRole.replacement.includes(lead));
  for(const [body,part] of [
    ['本条项下的材料由经理负责保管。','本条项下的材料由经理负责保管。'],
    ['本款所列经营主体不包括董事、经理。','本款所列经营主体不包括董事、经理。'],
    ['本条明确排除以下情形：'+text+'。',text]]){
    const r=await check(problem+'\n\n'+lead+'「'+part+'」 '+ref,body);
    assert(!r.replacement.includes(lead),body);assert.deepEqual(answerReferences(r.replacement).get(ref),[part]);
  }
  for(const claim of ['2024-03-12 案：根据此引文确定本案必然无罪。'+line,
    '2024-03-12 的行为日，'+'合成案情说明。'.repeat(300)+line,
    line+'。'+'合成案情说明。'.repeat(120)+'本次读取的行为日为2024年3月12日。',
    '行为日期为 **2024-03-12**。'+line,line+'。本次读取的行为日为2024年3月12日。',
    '| 2024-03-12 的行为日 | 本案应当适用'+line+' |','| '+line+' | 行为日期：2024年3月12日 |']){
    assert((await check(claim)).missing.some(r=>r.code==='conduct_date_mismatch'),claim);
  }
  for(const claim of ['| 查询日期：2024-03-12 | '+line+' |','| 2024-03-12 的施行日 | '+line+' |',
    '| 2024-03-12 案 | 不同案件 | 2024-02-12 的行为日，'+line+' |',
    '| 2024-03-12 案 | 2024-02-12 的行为日，'+line+' |',
    '判决原话“2024-03-12 案：另行处理。”'+line]){
    assert(!(await check(claim)).missing.some(r=>r.code==='conduct_date_mismatch'),claim);
  }
});

test('normal delivery keeps a complete faithful answer and separates exact extracts from broken claims',async()=>{
  const {guardCitedAnswer}=await import('./history.mjs');
  const kb='KB:11111111-1111-1111-1111-111111111111:0:123456abcdef:123456abcdef1234';
  const scope={project:'owner',revision:2},reads=new Map([[kb,{receipt:{kind:'kb'}}],[ref,{receipt:{kind:'law'}}]]);
  const material='公证模板（历史样稿）提到旧程序条号，须重新核对。附录为征求意见稿，所引附件二未收到。';
  const law='本法施行。附件所列规定保留。',call=async({receipt})=>({scope,kind:receipt.kind,
    reference:receipt.kind==='kb'?kb:ref,text:receipt.kind==='kb'?material:law});
  const check=(text,recheck=call,extra={})=>guardCitedAnswer({text,sessionId:'session',scope,reads,...extra},recheck);
  const valid='本案材料如下。\n\n「'+material+'」 '+kb;
  assert.equal((await check(valid)).replacement,null);
  const justQuotes=await check(valid,call,{onlyVerifiedQuotes:true});
  assert.deepEqual([...answerReferences(justQuotes.replacement)],[[kb,[material]]]);
  assert.doesNotMatch(justQuotes.replacement,/本案材料如下|缺失或未通过/);
  assert.deepEqual(justQuotes.missing,[]);
  assert.equal((await check('本段没有引用。',call,{onlyVerifiedQuotes:true})).replacement,null);
  const mixed=valid+'\n\n法源 LAW:aaaaaaaa…bbbb。\n\n「本法……保留。」 '+ref+'\n\n未经证明的正文结论。';
  const guarded=await check(mixed);
  assert.deepEqual(guarded.matched.map(r=>r.reference),[kb]);
  assert.deepEqual(guarded.missing.map(r=>r.code),['incomplete_id','quote_mismatch']);
  assert.deepEqual([...answerReferences(guarded.replacement)],[[kb,[material]]]);
  assert.doesNotMatch(guarded.replacement,/未经证明的正文结论|本法……保留|aaaaaaaa…/);
  const alone=await check(valid+'\n\n另有出处 '+kb);
  assert(alone.missing.some(x=>x.code==='quote_missing'));
  const other=await check(valid,async req=>({...await call(req),scope:{project:'foreign',revision:2}}));
  const changed=await check(valid,async()=>{throw Error('内部路径');});
  for(const r of [other,changed]){
    assert.equal(r.matched.length,0);assert.doesNotMatch(r.replacement,/公证模板|KB:|内部路径/);
  }
  const duplicated=await check(valid,async req=>({...await call(req),text:material+'\n'+material}));
  assert.equal(duplicated.matched.length,0);
  assert.equal((await check('格式示例：`'+ref+'`')).replacement,null);
});

test('final access checks retained search snippets and derived summaries even without a usable read receipt',async()=>{
  const doc='11111111-1111-1111-1111-111111111111',entry='22222222-2222-2222-2222-222222222222';
  const scope={project:'case',revision:2},messages=[],checks=[];
  const pair=(name,id,data,isError=false)=>[
    {role:'assistant',content:[{type:'tool-call',id,name}]},
    {role:'tool',source:{kind:'tool',callId:id},toolCallId:id,isError,content:[{type:'text',text:JSON.stringify(data)}]}];
  messages.push(...pair('mcp__qx_knowledge__search_knowledge','search',{matches:[{document_id:doc,excerpt:'检索摘要'}]}),
    {role:'user',content:[{type:'text',text:'继续'}]},...pair('mcp__qx_knowledge__read_knowledge','failed',{error:'失效'},true),
    ...pair('knowledge_start','summary',{memory:JSON.stringify({layer1:[{id:entry}]})}));
  let visible=true,derived=true,changed=false,resolves=0;
  const services={resolveScope:async()=>{resolves++;return changed&&resolves%2===0?{...scope,revision:3}:scope;},
    checkDocuments:async(p,ids)=>{checks.push(['documents',p,ids]);return visible;},
    checkEntries:async(p,ids)=>{checks.push(['entries',p,ids]);return derived;}};
  const check=(overrides={})=>checkContextAccess(services,{sessionId:'session',scope,messages,...overrides});
  assert.equal(await check(),true);
  assert.deepEqual(checks,[['entries','case',[entry]],['documents','case',[doc]]]);
  visible=false;assert.equal(await check(),false);visible=true;derived=false;assert.equal(await check(),false);derived=true;
  const blocks=[{type:'text',text:JSON.stringify({matches:[{document_id:doc,excerpt:'旧宿主摘要'}]})}];
  const oldSearch=data=>pair('mcp__qx_knowledge__search_knowledge','old',data);
  visible=false;assert.equal(await check({messages:oldSearch(blocks)}),false);
  visible=true;assert.equal(await check({messages:oldSearch(blocks)}),true);
  for(const unsupported of [[...blocks,{type:'image',data:'AA=='}],{future:{excerpt:'缺少来源'}}]){
    assert.equal(await check({messages:oldSearch(unsupported)}),false);
    assert.equal(await check({messages:pair('knowledge_recall','derived',unsupported)}),false);
  }
  assert.equal(await check({messages:pair('knowledge_read','derived',{error:'未命中'})}),true);
  derived=false;assert.equal(await check({messages:pair('knowledge_recall','derived',[{id:entry,title:'现有派生条目'}])}),false);derived=true;
  messages.push(...pair('mcp__qx_knowledge__read_knowledge','read',{document_id:doc,chunks:[{receipt:{snapshot_sha256:'a'}},{receipt:{snapshot_sha256:'b'}}]}));
  visible=false;assert.equal(await check(),false);visible=true;
  changed=true;resolves=0;assert.equal(await check({messages:[]}),false);
});

test('a live turn rechecks its actual tool result and scope before returning evidence',async()=>{
  const {recheckCurrentRead}=await import('./history.mjs');
  const [call,result]=make();call.data.step=result.data.step=1;result.sourceEventSeqs=[call.seq];
  const data=JSON.parse(result.data.message.content[0].text);data.citation_label=ref;
  data.receipt.receipt_sha256='b'.repeat(64);result.data.message.content[0].text=JSON.stringify(data);
  const start={seq:0,type:'turn/start',data:{turn:1}};
  const surface={session:{id:'live'},inheritedEventCount:0,events:[result]};
  let starts=[start],scope={project:'a',revision:2},calls=0,readback;
  const query={listEvents:async()=>starts,readSurface:async()=>surface,
    readEvent:async({seq})=>({target:[start,call,result].find(e=>e.seq===seq)})};
  const request={sessionId:'live',scope:{...scope},receipt:structuredClone(data.receipt)};
  const run=async(action,args,project)=>{calls++;assert.equal(project,'a');assert.equal(action,'law_history');
    assert.deepEqual(args.receipt,data.receipt);readback?.();
    return {state:'historical_read',text:quote,title:'合成法规',native_ref:data.receipt.native_ref,coverage:{start:0,end:quote.length},quality:{legal_status:'unknown'}};};
  const check=(changes={})=>recheckCurrentRead(query,async()=>scope,run,{...request,...changes});
  assert.equal((await check()).reference,ref);
  assert.equal((await check()).text,quote);
  surface.session.id='qx-content-watch';scope={project:'lawyer-content',revision:2};
  const publicResult=await recheckCurrentRead(query,async()=>scope,async()=>({state:'historical_read',text:quote,native_ref:data.receipt.native_ref}),
    {sessionId:surface.session.id,scope,receipt:data.receipt},async()=>scope.project);
  assert.equal(publicResult.reference,ref);
  await assert.rejects(check({sessionId:surface.session.id,scope,receipt:{kind:'kb',citation:'KB:private'}}));
  surface.session.id='live';scope={...request.scope};
  const before=calls;
  await assert.rejects(check({receipt:{...request.receipt,receipt_sha256:'c'.repeat(64)}}));
  assert.equal(calls,before);
  surface.inheritedEventCount=3;await assert.rejects(check());surface.inheritedEventCount=0;
  result.sourceEventSeqs=[];await assert.rejects(check());result.sourceEventSeqs=[call.seq];
  readback=()=>{scope={project:'a',revision:4};};await assert.rejects(check(),/归属|范围/);scope={...request.scope};
  readback=()=>{starts=[start,{seq:3,type:'turn/start',data:{turn:2}}];};await assert.rejects(check());starts=[start];
  readback=()=>{surface.events=[];};await assert.rejects(check());surface.events=[result];
  const ac=new AbortController();ac.abort();await assert.rejects(check({signal:ac.signal}));
});


test('formats from stored answers retain only a uniquely anchored original quote',()=>{
  const rows=[
    [quote+' `'+ref+'`',quote],
    ['“'+quote+'” ['+ref+'](https://example.invalid/receipt)',quote],
    ['> '+quote+'\n> （'+ref+'；本案材料 合成材料.txt 第0段）',quote],
    ['> “'+quote+'”\n> —— 引用 '+ref,quote],
    ['> “'+quote+'”\n> `'+ref+'`',quote],
    ['唯一实际读回的原句（'+ref+'，某法第一条）：\n\n> “'+quote+'”',quote],
  ];
  for(const [body,expected] of rows){
    const actual=savedEvidence(make(body),'s',3,ref,{sameTurn:true});
    assert.deepEqual(actual.quotes,[expected],body);
    assert.deepEqual(actual.quoteRanges,[{start:0,end:quote.length}],body);
  }
  const unsupported='材料“未收到”，不得改写。';
  const suggested=make('「'+unsupported+'」 '+ref);
  const exact=JSON.parse(suggested[1].data.message.content[0].text);
  exact.receipt.native_ref.quote=unsupported;suggested[1].data.message.content[0].text=JSON.stringify(exact);
  assert.deepEqual(savedEvidence(suggested,'s',3,ref,{sameTurn:true}).quotes,[unsupported]);
  const e=make('> “材料‘未收到’，不得改写。”\n> 引用 '+ref);
  const payload=JSON.parse(e[1].data.message.content[0].text);payload.receipt.native_ref.quote=unsupported;
  e[1].data.message.content[0].text=JSON.stringify(payload);
  assert.throws(()=>savedEvidence(e,'s',3,ref),/原文/);
  for(const body of ['示例：`'+ref+'`','> '+'```'+'js\n> '+ref+'\n> '+'```',
    '代码示例：\n“'+quote+'” `'+ref+'`',
    '[隐藏](private "“'+quote+'” '+ref+'")','<pre>“'+quote+'” '+ref+'</pre>']){
    assert.equal(answerReferences(body).size,0,body);
  }
  for(const body of ['> “'+quote+'”\n> “含义不同。”\n> 引用 '+ref,'引用原句（'+ref+'）：\n\n> “'+quote+'”\n> “另一段。”',
    '> “'+quote+'”\n\n这是评论\n\n引用编号：`'+ref+'`']){
    assert.deepEqual(savedEvidence(make(body),'s',3,ref).quotes,[],body);
  }
});

test('two identical reads bind once; conflicting text, multiple source positions and receipt versions fail closed',()=>{
  const repeated=make();repeated[2].seq=5;
  const call=structuredClone(repeated[0]),result=structuredClone(repeated[1]);
  call.seq=3;result.seq=4;call.data.callId=result.data.message.toolCallId='b';
  repeated.splice(2,0,call,result);
  assert.deepEqual(savedEvidence(repeated,'s',5,ref,{sameTurn:true}).quotes,[quote]);
  const p=JSON.parse(result.data.message.content[0].text);
  p.receipt.native_ref.generation_id='other';call.data.arguments=JSON.stringify({generation_id:'other',record_id:'record'});
  result.data.message.content[0].text=JSON.stringify(p);
  assert.throws(()=>savedEvidence(repeated,'s',5,ref,{sameTurn:true}),/唯一/);
  const duplicateText=make();const d=JSON.parse(duplicateText[1].data.message.content[0].text);
  d.receipt.native_ref.quote=quote+quote;duplicateText[1].data.message.content[0].text=JSON.stringify(d);
  assert.throws(()=>savedEvidence(duplicateText,'s',3,ref),/唯一/);
});

const make=(body='“'+quote+'” '+ref)=>[
  {seq:1,type:'tool/call',data:{turn:1,name:'mcp__qx_knowledge__read_law',callId:'a',arguments:JSON.stringify({generation_id:'generation',record_id:'record'})}},
  {seq:2,type:'tool/result',data:{turn:1,message:{role:'tool',toolCallId:'a',content:[{type:'text',text:JSON.stringify({state:'read',receipt:{kind:'law',native_ref:{citation_id:id,generation_id:'generation',record_id:'record',quote}}})}]}}},
  {seq:3,type:'assistant/message',data:{turn:1,message:{role:'assistant',content:[{type:'text',text:body}]}}}
];
test('saved answers bind successful calls, original quote, range identity and session',()=>{
  assert.equal(savedEvidence(make(),'s',3,ref).text,quote);
  for(const body of ['“取值为50%。” '+ref,'“50%” '+ref,'“合成” '+ref,'其他回答。']){
    assert.throws(()=>savedEvidence(make(body),'s',3,ref));
  }
  const missing=make();missing[0].data.name='mcp__qx_knowledge__search_law';
  assert.throws(()=>savedEvidence(missing,'s',3,ref));
  const foreign=make();foreign[1].sessionId='other';
  assert.throws(()=>savedEvidence(foreign,'s',3,ref));
  const swapped=make();swapped[0].data.arguments='{"generation_id":"other","record_id":"record"}';
  assert.throws(()=>savedEvidence(swapped,'s',3,ref));
  assert.throws(()=>savedEvidence(make(),'s',2,ref));
});
test('code blocks and hidden destinations do not create evidence; malformed visible identifiers are reported',()=>{
  assert.deepEqual([...answerReferences('示例：`'+ref+'`\n```\n'+ref+'\n```\nhttps://example.invalid/'+ref+'\nLAW:fake').keys()],['LAW:fake']);
});

test('rehydrates only the actual call referenced by a saved visible result',async()=>{
  const [call,result,answer]=make();result.sourceEventSeqs=[1];
  const payload=JSON.parse(result.data.message.content[0].text);payload.citation_label=ref;
  result.data.message.content[0].text=JSON.stringify(payload);
  let reads=0;
  const query={readSurface:async()=>({events:[result,answer]}),readEvent:async args=>{
    assert.deepEqual(args,{sessionId:'s',seq:1,before:0,after:0});reads++;return {target:call};
  }};
  assert.equal(savedEvidence(await answerEvents(query,'s',3),'s',3,ref).text,quote);
  assert.equal(reads,1);
  call.data.callId='different';assert.throws(()=>savedEvidence([result,answer],'s',3,ref));
  assert.equal((await answerEvents(query,'s',3)).length,2);
});

test('model history guards cached list, search and read documents, ignoring user-authored and unrelated results',()=>{
  const identifier=c=>[8,4,4,4,12].map(n=>c.repeat(n)).join('-');
  const ids=['a','b','c','d'].map(identifier);
  const pairs=[
    ['list_knowledge',{documents:[{id:ids[0]}]}],['search_knowledge',{matches:[{document_id:ids[1]}]}],
    ['read_knowledge',{document_id:ids[2]}],['read_knowledge_citation',{document_id:ids[3]}],
    ['search_law',{matches:[{id:identifier('e')}]}]
  ];
  const messages=pairs.flatMap(([name,data],i)=>[
    {role:'assistant',content:[{type:'tool-call',id:'call'+i,name:'mcp__qx_knowledge__'+name}]},
    {role:'tool',toolCallId:'call'+i,content:[{type:'text',text:JSON.stringify(data)}]}]);
  messages.push({role:'user',content:[{type:'tool-call',id:'outside',name:'mcp__qx_knowledge__read_knowledge'}]},
    {role:'tool',toolCallId:'outside',content:[{type:'text',text:JSON.stringify({document_id:identifier('f')})}]});
  assert.deepEqual([...contextDocuments(messages)],ids);
});

test('D07 compares checked present-case material receipt facts without asserting payment or lawyer support',async()=>{
  const {guardCitedAnswer,answerReferences}=await import('./history.mjs');
  const ref='KB:11111111-1111-4111-8111-111111111111:0:123456789abc:0123456789abcdef';
  const scope={project:'case-a',revision:1};
  async function check(claim,source,quote=source,variant={}){
    const receipt={kind:'kb',project:scope.project,...variant};
    const text=claim+'\n\n「'+quote+'」 '+ref;
    return guardCitedAnswer({text,sessionId:'s',scope,reads:new Map([[ref,{receipt}]])},
      async()=>({reference:ref,kind:'kb',text:source,scope,quality:receipt.source_quality}));
  }
  for(const [claim,source] of [
    ['本案已收到付款凭证。','本案付款凭证尚未收到。'],
    ['本案未收到支付凭证。','本案已经收到付款凭证。'],
    ['原告已经收悉验收报告。','原告尚未接收到验收报告。'],
    ['本所尚未收到合同原件。','本所已收到合同原件。'],
    ['截至2024年2月12日，本案尚未收到付款凭证。','截至2024-02-12，本案已收到付款凭证。']]){
    const r=await check(claim,source);
    assert(r.missing.some(x=>x.code==='receipt_fact_conflict'),claim);
    assert.deepEqual(answerReferences(r.replacement).get(ref),[source]);
    assert.match(r.replacement,/收件|接收/);assert(!r.replacement.includes(claim));
  }
  const negative='本案付款凭证尚未收到。';
  for(const text of ['本案付款凭证尚未收到。','被告已收到付款凭证。','本案已收到发票。','本案已付款。',
    '本案未付款。','本案已提交付款凭证。','若本案已收到付款凭证，则另行登记。','对方称：“本案已收到付款凭证。”',
    '另案已收到付款凭证。','2024年3月，本案已收到付款凭证。','本案后来已收到付款凭证。',
    '是否已经收到付款凭证，尚需核实。','以下为假设：\n本案已收到付款凭证。','若条件成就：\n\n本案已收到付款凭证。']){
    assert.equal((await check(text,negative)).replacement,null,text);
  }
  assert.equal((await check('本案已收到付款凭证。','在本条件成立时，本案付款凭证尚未收到。',negative)).replacement,null);
  assert.equal((await check('本案已收到付款凭证。','对方称：“本案付款凭证尚未收到。”',negative)).replacement,null);
  assert.equal((await check('本案已收到付款凭证。',negative,negative,{project:'*'})).replacement,null);
  const both='本案付款凭证尚未收到。款项已到账。';
  const contrary=await check('本案付款凭证尚未收到，款项尚未到账。',both);
  assert(contrary.missing.some(x=>x.code==='receipt_fact_conflict'));
  assert.deepEqual(answerReferences(contrary.replacement).get(ref),[both]);
  const inferred=await check('本案付款凭证尚未收到，所以款项尚未到账。',negative);
  assert(inferred.missing.some(x=>x.code==='receipt_fact_inference'));
  const reversed=await check('本案付款凭证尚未收到。',negative+'后来又收到了。',negative);
  assert(reversed.missing.some(x=>x.code==='receipt_fact_unsettled'));
  assert.equal((await check('甲方收到验收报告，因此乙方已付款。',negative)).replacement,null);
  assert.equal((await check('本案已收到付款凭证。',negative,negative,{source_quality:{allowed_use:'private_review'}})).replacement,null);
});

test('D07 retains cited words and flags conflicting same-turn files even when only one is cited',async()=>{
  const {guardCitedAnswer,answerReferences}=await import('./history.mjs');
  const scope={project:'A',revision:1},refs=['a','b'].map(c=>'KB:11111111-1111-4111-8111-111111111111:0:123456789abc:'+c.repeat(16));
  const quotes=['甲方已收悉银行回单。','甲方尚未收到银行回单。'];
  const reads=new Map(refs.map((ref,i)=>[ref,{receipt:{kind:'kb',project:'A',i}}]));
  const read=async({receipt})=>({reference:refs[receipt.i],scope,kind:'kb',text:quotes[receipt.i]});
  for(const i of [0,1]){
    const text=quotes[i]+'\n\n「'+quotes[i]+'」 '+refs[i];
    const out=await guardCitedAnswer({text,sessionId:'s',scope,reads},read);
    assert(out.missing.some(issue=>issue.code==='receipt_fact_unsettled'));
    const [claimed,review]=out.replacement.split('**本轮独立核验的撤回依据**');
    assert.deepEqual([...answerReferences(claimed)],[[refs[i],[quotes[i]]]]);
    assert.deepEqual([...answerReferences(review)],[[refs[1-i],[quotes[1-i]]]]);
    assert.deepEqual(out.matched.map(m=>m.reference),[refs[i]]);
  }
  const q=await guardCitedAnswer({text:'甲方尚未收到银行回单。',sessionId:'s',scope,reads:new Map([Array.from(reads)[0]]),
    independentQuotes:[{reference:refs[0],quote:quotes[0]}]},read);
  assert(q.missing.some(issue=>issue.code==='receipt_fact_conflict'));
  assert.doesNotMatch(q.replacement,/甲方尚未收到银行回单/);
});

test('D07 considers checked current-case reads when a definite assertion has no KB citation',async()=>{
  const {guardCitedAnswer}=await import('./history.mjs');
  const kb='KB:11111111-1111-4111-8111-111111111111:0:123456789abc:'+('a'.repeat(16)),law='LAW:'+('b'.repeat(64));
  const scope={project:'case-a',revision:3},receipt={kind:'kb',project:scope.project},statute={kind:'law'};
  const kbText='本案付款凭证尚未收到。',lawText='本法施行。';
  const reads=new Map([[kb,{receipt}],[law,{receipt:statute}]]);
  const read=async req=>req.receipt===receipt?{kind:'kb',scope,text:kbText,reference:kb}:{kind:'law',scope,text:lawText,reference:law};
  const check=(text,entries=reads,recheck=read)=>guardCitedAnswer({text,sessionId:'s',scope,reads:entries},recheck);
  const claim='本案已收到付款凭证。',lawLine='「'+lawText+'」 '+law;
  for(const text of [claim,claim+'\n\n'+lawLine]){
    const guarded=await check(text);
    assert(guarded.missing.some(x=>x.code==='receipt_fact_conflict'));
    assert(!guarded.replacement.includes(claim));assert(!guarded.matched.some(x=>x.reference===kb));
    if(text.includes(law))assert.deepEqual(guarded.matched.map(x=>x.reference),[law]);
  }
  for(const other of ['付款凭证是否收到，仍待核实。','本案付款凭证尚未收到。','本案已收到发票。'])
    assert.equal((await check(other)).replacement,null);
  assert.equal((await check(claim,new Map([[law,{receipt:statute}]]))).replacement,null);
  assert.equal((await check(claim,reads,async req=>({...await read(req),scope:{project:'other',revision:3}}))).replacement,null);
});

test('a withdrawal links only its uniquely located conflicting source, separately from the model citations',async()=>{
  const {guardCitedAnswer,answerReferences}=await import('./history.mjs');
  const refs=['a','b'].map(c=>'KB:11111111-1111-4111-8111-111111111111:0:123456789abc:'+c.repeat(16));
  const law='LAW:'+'c'.repeat(64),scope={project:'case-a',revision:0},quote='本案付款凭证尚未收到。',lawText='本法施行。';
  const reads=new Map([...refs,law].map((ref,i)=>[ref,{receipt:{kind:i===2?'law':'kb',project:scope.project,i}}]));
  const line='「'+lawText+'」 '+law;
  async function check(text,kb=quote+'附注另有事项。',foreign=false){
    const originals=[kb,'本案已收到不相关的鉴定报告。',lawText];
    return guardCitedAnswer({text,sessionId:'s',scope,reads},async({receipt})=>({
      kind:receipt.kind,reference:[...refs,law][receipt.i],text:originals[receipt.i],scope:foreign&&receipt.i===0?{project:'foreign',revision:0}:scope}));
  }
  const lead='本案已收到付款凭证。';
  for(const text of [lead,lead+'\n\n'+line]){
    const result=await check(text);
    assert.deepEqual(answerReferences(result.replacement).get(refs[0]),[quote]);
    assert(!result.replacement.includes('附注')&&!result.replacement.includes('鉴定报告')&&!result.replacement.includes(refs[1]));
    assert.match(result.replacement,/独立核验/);
    assert(!result.matched.some(r=>r.reference===refs[0]));
    if(text.includes(law))assert.deepEqual(answerReferences(result.replacement).get(law),[lawText]);
  }
  const unclear=await check(lead+'\n\n'+line,quote+quote);
  assert(!unclear.replacement.includes(refs[0]));assert.match(unclear.replacement,/唯一定位/);
  assert.equal((await check(lead+'\n\n'+line,quote,true)).replacement,null);
});
