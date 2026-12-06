import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createObligationReviewer,pendingObligations,reconcileObligations} from './contract-obligation-review.mjs';

test('a preview stays at three; a later save of that exact preview alone gets the sourced overflow',async()=>{
 const facts=['甲方收到仪器后应出具收据。','乙方应于到期日前交付设备。','甲方不得拆卸仪器。','乙方必须承担运输费用。'];
 const rows=facts.map((value,i)=>({key:'delivery',paragraph_id:'A-'+i,quote:value,value}));
 const source={...read,chunks:[{...read.chunks[0],text:facts.map((v,i)=>'[A-'+i+'] '+v).join('\n')}],obligation_review:{candidates:[]}};
 const messages=history();
 messages[0].content[0].text='请提取这份合同的关键条款。';messages[2].content[0].text=JSON.stringify(source);
 const options={sessionId:'提取后保存',messages},review=createObligationReviewer(()=>assert.fail('only existing clauses'),async()=>{});
 const output=await run(review,options,{type:'text',text:JSON.stringify({items:rows})});
 assert.deepEqual(Object.keys(JSON.parse(output.text)),['items']);
 assert.equal(JSON.parse(output.text).items.length,3);
 const saveCall=content=>({type:'tool-call',id:'写入',name:'mcp__qx_legal__record_case_note',
  arguments:JSON.stringify({case_id:read.case_id,kind:'contract_review',content})});
 const follow={...options,messages:[...messages,{role:'assistant',content:[output]},
  {role:'user',id:'保存指令',source:{kind:'user'},content:[{type:'text',text:'请把刚才的摘要原样保存。'}]}]};
 const saved=JSON.parse((await run(review,follow,saveCall(output.text))).arguments);
 assert.equal(saved.content,output.text);
 assert.equal(saved.extra_clause_candidates.length,1);
 assert.ok(facts.includes(saved.extra_clause_candidates[0].source_quotes[0].quote));
 const other=JSON.stringify({items:rows.slice(0,1)});
 assert.equal(JSON.parse((await run(review,follow,saveCall(other))).arguments).extra_clause_candidates,undefined);
 assert.equal(JSON.parse((await run(review,{...follow,sessionId:'其他会话'},saveCall(output.text))).arguments).extra_clause_candidates,undefined);
 const sameTurn=JSON.parse((await run(review,options,saveCall(JSON.stringify({items:rows})))).arguments);
 assert.deepEqual(sameTurn.extra_clause_candidates,saved.extra_clause_candidates);
 messages[0].content[0].text='提取合同关键条款，每类两项。';
 assert.equal(JSON.parse((await run(review,options,{type:'text',text:JSON.stringify({items:rows})})).text).items.length,2);
 messages[0].content[0].text='请从整份合同提取全部条款，逐条列出。';
 assert.equal(JSON.parse((await run(review,options,{type:'text',text:JSON.stringify({items:rows})})).text).items.length,4);
});

test('saving an exact preview keeps the native mark evidence even without overflow',async()=>{
 const lines=['(a) * 不適用／使用者有權退回設備 —','應提前十五日書面告知。'];
 const text=lines.join('\n'), spans=lines.map((quote,i)=>({start:i?lines[0].length+1:0,end:i?text.length:quote.length,quote}));
 const source={...read,path:'设备.pdf',chunks:[{ordinal:4,page:3,read_id:'图形',text,location:'page:3:native:chars:0-'+text.length}],
  obligation_review:{candidates:[]},pdf_selection_review:{marks:[{kind:'struck_alternative',chunk:4,page:3,read_id:'图形',lines:spans,
   anchor:0,dropped:'不適用',search_text:'不适用',retained:'使用者有權退回設備 —',retained_continuation:lines[1]}]}};
 const messages=history(),original='本项未勾选。';
 messages[0].content[0].text='请核对本案租约原件，把前述审查结果保存到本案。';
 messages[1].content[0].arguments=JSON.stringify({case_id:source.case_id,path:source.path,contract_review:true});
 messages[2].content[0].text=JSON.stringify(source);
 const row={key:'termination',paragraph_id:'P003-L001',value:original,quote:lines[0]};
 let current=true;
 const review=createObligationReviewer(()=>assert.fail('no model needed'),async()=>{if(!current)throw Error('source changed');});
 const options={sessionId:'原件预览',messages};
 const output=await run(review,options,{type:'text',text:JSON.stringify({items:[row]})});
 const corrected=JSON.parse(output.text).items[0].value;
 assert.notEqual(corrected,original);
 const follow={...options,messages:[...messages,{role:'assistant',content:[output]},
  {role:'user',id:'另存',source:{kind:'user'},content:[{type:'text',text:'保存刚才的结果。'}]}]};
 const save=citations=>({type:'tool-call',id:'写入',name:'mcp__qx_legal__record_case_note',arguments:JSON.stringify({
  case_id:read.case_id,kind:'contract_review',content:output.text,citations})});
 const saved=JSON.parse((await run(review,follow,save([]))).arguments);
 assert.deepEqual(saved.citations.map(c=>[c.quote,c.claim,c.read_id]),lines.map(q=>[q,corrected,'图形']));
 assert.equal(saved.extra_clause_candidates,undefined);
 const prefilled=[{...saved.citations[0],claim:original}];
 const again=JSON.parse((await run(review,follow,save(prefilled))).arguments);
 assert.deepEqual(again.citations,saved.citations);
 current=false;
 assert.deepEqual(JSON.parse((await run(review,follow,save([]))).arguments).citations,[]);
});

const raw='承运人负责核对货物，交货后，提供签收回单并归档。';
const read={path:'运单.txt',case_id:'案例',sha256:'1'.repeat(64),material_version:1,total_chunks:1,readArgs:{contract_review:true},
 chunks:[{ordinal:7,page:null,location:'第1段',read_id:'读件',text:raw}],
 obligation_review:{candidates:[{text:raw,start:0,end:Array.from(raw).length,chunk:7}]}};
const candidate=pendingObligations([read],['合同总价随交货确认。'])[0];
const pick=async()=>JSON.stringify({checks:[{id:0,status:'binding',group:'delivery',coverage:[]}]});
const draft=JSON.stringify({items:[{key:'delivery_transport',value:'承运人负责运输。',quote:'负责运输',paragraph_id:'第2段'}]});

test('a one-clause source condition and a completed handover remain visible to review',()=>{
 for(const [kind,text] of [['conditional_effect','检测通过后由保管方返还保证金。'],['acknowledged_delivery','委托人确认已收两枚印章。']]){
  const selected={...read,chunks:[{...read.chunks[0],text}],obligation_review:{candidates:[
   {kind,chunk:7,start:0,end:[...text].length,text}
  ]}};
  const pending=pendingObligations([selected],['保管方负责检测。']);
  assert.equal(pending.length,1);
  assert.equal(pending[0].kind,kind);
  assert.deepEqual(pendingObligations([selected],[text]),[]);
  assert.deepEqual(pendingObligations([{...selected,chunks:[{...selected.chunks[0],text:'未'+text}]}],[]),[]);
 }
});

test('actual source bounds, the independent actions, existing rows and group limit are respected',async()=>{
 assert.equal(candidate.label,'第1段');
 assert.deepEqual(pendingObligations([read],[raw]),[]);
 assert.deepEqual(pendingObligations([{...read,historical_snapshot:true}],[]),[]);
 assert.deepEqual(pendingObligations([{...read,chunks:[{...read.chunks[0],text:'新的运单。'}]}],[]),[]);
 const options={draft,candidates:[candidate],ask:pick};
 const updated=await reconcileObligations({...options,request:'整份合同请每类最多列出三项，返回 JSON。'});
 const rows=JSON.parse(updated.draft).items;
 assert.deepEqual(rows[0],JSON.parse(draft).items[0]);
 assert.deepEqual(rows[1],{key:'delivery_source_第1段',value:raw,quote:raw,paragraph_id:'第1段'});
 assert.equal(await reconcileObligations({...options,request:'每类最多列出一项。'}),null);
 assert.equal(await reconcileObligations({...options,request:'每组至多列出1条。'}),null);
 assert.equal(JSON.parse((await reconcileObligations({...options,request:'每类最多列出2项。'})).draft).items.length,2);
 const full=JSON.parse(draft);
 full.items.push({...full.items[0],key:'delivery_label'},{...full.items[0],key:'delivery_check'});
 full.items.push(...['a','b','c','d'].map(k=>({...full.items[0],key:'payment_'+k})));
 assert.equal(await reconcileObligations({...options,draft:JSON.stringify(full),request:'每类最多列出三项。'}),null);
 assert.equal(await reconcileObligations({...options,request:'整份合同',ask:async()=>'{"add":[{"id":8}]}'}),null);
 for(const status of ['optional','uncertain','scope']){
  const ask=async()=>JSON.stringify({checks:[{id:0,group:'delivery',status,coverage:[]}]});
  assert.equal(await reconcileObligations({...options,request:'整份合同',ask}),null);
 }
 const complete=JSON.stringify({items:[{key:'delivery_work',value:raw,paragraph_id:'第1段',quote:'收取货物'}]});
 const evidence=[{row:0,source:'核对货物',assertion:'核对货物'},{row:0,source:'提供签收回单',assertion:'提供签收回单'}];
 const ask=async()=>JSON.stringify({checks:[{id:0,group:'delivery',status:'binding',coverage:evidence}]});
 assert.equal(await reconcileObligations({...options,request:'整份合同',draft:complete,ask}),null);
 assert.equal(JSON.parse((await reconcileObligations({...options,request:'整份合同',ask})).draft).items.length,2);
});

function history(){
 const args={case_id:read.case_id,path:read.path,contract_review:true};
 return [{role:'user',id:'请求',source:{kind:'user'},content:[{type:'text',text:'全面合同审查并保存，保留已有首稿。'}]},
  {role:'assistant',content:[{type:'tool-call',name:'mcp__qx_legal__read_case_material',id:'读取',arguments:JSON.stringify(args)}]},
  {role:'tool',toolCallId:'读取',source:{kind:'tool',callId:'读取'},content:[{type:'text',text:JSON.stringify(read)}]}];
}

test('a blank acceptance record does not determine whether acceptance occurred',async()=>{
 const quoted='□已验收',signature='签字确认：';
 const value='本表已验收一栏未勾选，签字栏也未填写，因此验收尚未完成。';
 async function review(text,claim=value,quote=quoted,label='D-P002',focused=false,native=false){
  const messages=history();
  messages[0].content[0].text=focused?'请核对本合同原件的验收栏并保存。':'请完整提取本合同的关键条款并保存。';
  const source={...read,chunks:[{...read.chunks[0],text,...(native&&{location:label})}],obligation_review:{candidates:[]}};
  messages[2].content[0].text=JSON.stringify(source);
  const item={key:'acceptance',paragraph_id:label,quote,value:claim};
  const args={case_id:read.case_id,kind:'contract_review',content:JSON.stringify({items:[item]}),citations:[{path:read.path,quote,claim}]};
  const output=await run(createObligationReviewer(()=>assert.fail('source-only correction'),async()=>{}),{sessionId:'现场核验',messages},
   {type:'tool-call',id:'存档',name:'mcp__qx_legal__record_case_note',arguments:JSON.stringify(args)});
  const saved=JSON.parse(output.arguments);
  return {claim:JSON.parse(saved.content).items[0].value,refs:saved.citations};
 }
 const form=['[D-P001] 验收记录','[D-P002] '+quoted,'[D-P003] '+signature,'[D-P004] 配送方式'].join('\n');
 const result=await review(form);
 assert.match(result.claim,/仅凭此栏不能确定实际验收状态/u);
 assert.doesNotMatch(result.claim,/验收尚未完成/u);
 assert.deepEqual(result.refs.map(c=>c.quote),[quoted,signature]);
 assert.ok(result.refs.every(c=>c.claim===result.claim&&c.read_id===read.chunks[0].read_id));
 for(const claim of ['该栏未签，验收尚未完成。','验收框未勾选。据此认定尚未验收。','该栏未签字，因而本次尚未进行验收。']){
  assert.match((await review(form,claim,quoted,'D-P002',true)).claim,/仅凭此栏不能确定实际验收状态/u);
 }
 const grid='送货人签字：王某\t验收记录\t'+quoted+'\n'+signature;
 const word=await review(grid,value,quoted,'word/document.xml:body/tbl[1]/tr[1]:grid:0',true,true);
 assert.deepEqual(word.refs.map(c=>[...grid].slice(c.start,c.end).join('')),[quoted,signature]);
 for(const [source,statement,q] of [
  [form,'本栏未勾选、未签字，不能视为已完成验收。'],
  [form.replace(quoted,'☑已验收'),'甲方勾选了已验收。','☑已验收'],
  [form.replace(signature,signature+'王某 2026年2月3日'),'验收栏已签字并注明日期。'],
  [form.replace(quoted,'验收尚未完成。'),'补充协议明确约定验收尚未完成。','验收尚未完成。'],
  [form, '甲方明确告知尚未验收。本栏未勾选。'],
  [form+'\n[D-P005] 现场记录载明实际尚未验收。','本栏未签，甲方另据现场记录确认，验收尚未完成。'],
  [form,'验收栏未勾选，按约定视为尚未验收。'],
  [form.replace(quoted,'□未验收 ☑已验收'),value],
  [form.replace(signature,'送货人签字：'),value],
  [form.replace(signature,signature+'李某'),value],
  [form.replace('配送方式','李某'),value],
  [form.replace('配送方式','2026年2月3日'),value],
 ]){
  assert.equal((await review(source,statement,q)).claim,statement);
 }
});

test('a verified multi-step obligation competes with background rows when its category is full',async()=>{
 const rows=['运输表编号印在封面。','包装标签颜色另附。','交接说明列于目录。'].map((value,i)=>({key:'delivery_'+i,value,quote:value,paragraph_id:'A-'+i}));
 const options={request:'全面提取合同，每类最多列出三项',draft:JSON.stringify({items:rows}),reads:[read],candidates:[candidate],ask:pick};
 const updated=await reconcileObligations(options);
 assert.ok(updated);
 assert.equal(JSON.parse(updated.draft).items.length,3);
 assert.equal(updated.added[0],candidate);
 assert.ok(JSON.parse(updated.draft).items.some(x=>x.value===raw));
 const ordered=await reconcileObligations({...options,request:options.request+'，保持原有顺序'});
 assert.equal(ordered,null);
 const messages=history();
 messages[0].content[0].text=options.request+'并保存。';
 const args={case_id:read.case_id,kind:'contract_review',content:options.draft,citations:rows.map(r=>({claim:r.value,quote:r.quote}))};
 const call={type:'tool-call',id:'写入',name:'mcp__qx_legal__record_case_note',arguments:JSON.stringify(args)};
 const response=await run(createObligationReviewer(pick,async()=>{}),{messages,sessionId:'复核满组'},call);
 const note=JSON.parse(response.arguments);
 assert.deepEqual(new Set(note.citations.map(c=>c.claim)),new Set(JSON.parse(note.content).items.map(r=>r.value)));
});

test('a sourced receipt replaces one rendering of that receipt without taking a second slot',async()=>{
 const source='乙方確認收到三套測試用儀器。';
 const rd={...read,chunks:[{...read.chunks[0],text:source}],obligation_review:{candidates:[
   {chunk:7,start:0,end:[...source].length,text:source,kind:'acknowledged_delivery'}]}};
 const receipt=pendingObligations([rd],[])[0];
 const asserted={key:'delivery_signed',value:'清单载明乙方确认收到三套测试用仪器。',quote:source,paragraph_id:receipt.label};
 const independent={key:'delivery_ship',value:'设备由承运人运往指定地点。',quote:'承运人运往指定地点',paragraph_id:'第2段'};
 const base={request:'整份合同每类最多列出2项',draft:JSON.stringify({items:[asserted,independent]}),reads:[rd],candidates:[receipt],ask:pick};
 const result=await reconcileObligations(base);
 assert.deepEqual(JSON.parse(result.draft).items,[{...asserted,value:source},independent]);
 const physical='未经对方同意，双方不得挪作他用。';
 const badGroup=async()=>JSON.stringify({checks:[{id:0,status:'binding',group:'confidentiality',coverage:[]}]});
 const note=JSON.stringify({items:[{...independent,key:'confidentiality_one'}]});
 assert.equal(await reconcileObligations({...base,draft:note,candidates:[{...receipt,text:physical,kind:'conditional_effect'}],ask:badGroup}),null);
});

test('a prohibition is not itself a termination right and a separate actor may already appear later in the claim',async()=>{
 const row={key:'termination_notice',quote:'违约处理',paragraph_id:'X-01',
  value:'甲方迟延交货时乙方可解除合同；乙方逾期交单超过（空白）日的，甲方有权解除合同并追究乙方违约责任。'};
 const base={request:'整份合同每类最多列出三项',draft:JSON.stringify({items:[row]}),
  ask:async()=>JSON.stringify({checks:[{id:0,status:'binding',group:'termination',coverage:[]}]})};
 for(const text of ['未经同意，双方不得转借设备。','乙方逾期交单超过 日的，甲方有权解除合同并追究乙方的违约责任。']){
  assert.equal(await reconcileObligations({...base,candidates:[{...candidate,kind:'conditional_effect',text}]}),null);
 }
});
async function* stream(block){
 yield {type:'block-start',index:0,blockType:block.type};
 if(block.type==='text')yield {type:'text-delta',index:0,text:block.text};
 else yield {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments};
 yield {type:'block-end',index:0,block};yield {type:'finish',reason:{kind:block.type==='text'?'stop':'tool-calls'}};
}
const scope=async()=>({project:read.case_id,revision:0});
async function run(review,options,block,binding=scope){
 const events=[];
 for await(const c of review(options,()=>stream(block),'test-workspace',binding))events.push(c);
 return events.find(c=>c.type==='block-end').block;
}

test('source-only extraction retains the entire verified conditional clause when the model wrote no such row',async()=>{
 const quote='保证金（如有）在维保期满后由采购方无息退还给供应方。';
 const line='[A-17] '+quote;
 const material={...read,chunks:[{...read.chunks[0],text:line}],obligation_review:{candidates:[],
  literal_clauses:[{group:'payment',mechanism:'refund',text:quote,chunk:7,start:7,end:7+[...quote].length}]}};
 const messages=history();
 messages[0].content[0].text='从整份合同完整提取原文约定，每类最多列出三项。';
 messages[2].content[0].text=JSON.stringify(material);
 const row={key:'payment_first',paragraph_id:'A-16',value:'首期为五百元。',quote:'五百元'};
 const args={case_id:read.case_id,kind:'contract_review',content:JSON.stringify({items:[row]}),citations:[]};
 const call={type:'tool-call',id:'写入',name:'mcp__qx_legal__record_case_note',arguments:JSON.stringify(args)};
 const options={messages,sessionId:'原文摘录'};
 const reviewer=createObligationReviewer(()=>assert.fail('a literal clause needs no model decision'),async()=>{});
 const saved=JSON.parse((await run(reviewer,options,call)).arguments);
 const rows=JSON.parse(saved.content).items;
 assert.equal(rows.length,2);
 assert.deepEqual(rows[0],row);
 assert.equal(rows[1].value,quote);assert.equal(rows[1].quote,quote);assert.equal(rows[1].paragraph_id,'A-17');
 assert.equal(saved.citations.length,1);assert.equal(saved.citations[0].read_id,read.chunks[0].read_id);
 for(const bad of [{...material,historical_snapshot:true},{...material,chunks:[{...material.chunks[0],text:'错'+line}]}]){
  messages[2].content[0].text=JSON.stringify(bad);assert.deepEqual(await run(reviewer,options,call),call);
 }
 messages[2].content[0].text=JSON.stringify(material);
 messages[0].content[0].text='只就违约金条款给一个谈判建议。';
 assert.deepEqual(await run(reviewer,options,call),call);
});

test('timed support details qualify only the same attested service standard and retain each local citation',async()=>{
 const header='（三）运维服务标准',basis='运维服务范围须包含原厂网络监测。',detail='7×12小时技术支持，三十分钟内响应，四小时内到场。';
 const repair='平台报障后六小时内恢复，届时无法恢复的须提供替代设备。',warranty='平台保修自系统上线日起生效。';
 const text='[A-01] '+header+'\n[A-02] 1.'+basis+'\n[A-03] 2.'+detail+'\n[A-04] 3.'+repair+'\n[A-05] '+warranty;
 const pos=s=>({text:s,start:text.indexOf(s),end:text.indexOf(s)+s.length});
 const clues=[detail,repair].map(s=>({...pos(s),group:'delivery',mechanism:'service_level',chunk:7,section:pos(header),scope:pos(basis)}));
 const material={...read,chunks:[{...read.chunks[0],text}],obligation_review:{candidates:[],literal_clauses:clues}};
 const messages=history(), reviewer=createObligationReviewer(()=>assert.fail('verified support terms need no model'),async()=>{});
 messages[0].content[0].text='从整份合同完整提取原文约定。类别为 term（期限）、delivery（交付）。每类最多列出三项。';
 messages[2].content[0].text=JSON.stringify(material);
 const row={key:'term_platform',value:warranty+basis,paragraph_id:'A-05',quote:warranty};
 const options={messages,sessionId:'质保服务'},args={case_id:read.case_id,kind:'contract_review',content:JSON.stringify({items:[row]}),citations:[]};
 const call={type:'tool-call',id:'保存',name:'mcp__qx_legal__record_case_note',arguments:JSON.stringify(args)};
 const saved=JSON.parse((await run(reviewer,options,call)).arguments),[amended]=JSON.parse(saved.content).items;
 assert.equal(JSON.parse(saved.content).items.length,1);
 assert.equal(amended.value,row.value+'\n'+detail+'\n该项原文（A-03）2.'+detail+'\n（A-04）'+repair);
 assert.deepEqual(saved.citations.map(c=>[c.quote,c.start,c.end]),['2.'+detail,repair].map(s=>[s,pos(s).start,pos(s).end]));
 const single=value=>({type:'text',text:JSON.stringify({items:[{...row,value}]})});
 const noMatch=JSON.parse((await run(reviewer,options,single(warranty))).text).items;
 assert.equal(noMatch[0].value,warranty);assert.equal(noMatch.length,3);
 assert.equal(noMatch[1].quote,'2.'+detail);assert.ok(noMatch[1].value.endsWith('：'+detail));
 messages[2].content[0].text=JSON.stringify({...material,obligation_review:{literal_clauses:clues.map(c=>({...c,scope:{...c.scope,start:1}}))}});
 assert.deepEqual(await run(reviewer,options,call),call);
});

test('a split prohibition keeps two independently anchored excerpts and the same claim when saved',async()=>{
 const left='任何一方不得将对方提供的图',right='纸转让给第三方或用于合同外的项目。';
 const line='[P013-L029] 📝。'+left+'\n[P014-L001] — 14 —\n[P014-L002] '+right;
 const span=(text,paragraph_id)=>({chunk:7,start:[...line.slice(0,line.indexOf(text))].length,
  end:[...line.slice(0,line.indexOf(text)+text.length)].length,text,paragraph_id});
 const clue={group:'confidentiality',mechanism:'information_use',text:left+right,
  spans:[span(left,'P013-L029'),span(right,'P014-L002')]};
 const material={...read,chunks:[{...read.chunks[0],text:line}],obligation_review:{candidates:[],literal_continuations:[clue]}};
 const messages=history();
 messages[0].content[0].text='从整份合同完整提取原文约定。类别为 confidentiality（保密）、delivery（交付）。';
 const args={case_id:read.case_id,kind:'contract_review',content:draft,citations:[]};
 const call={type:'tool-call',id:'保存',name:'mcp__qx_legal__record_case_note',arguments:JSON.stringify(args)};
 const options={messages,sessionId:'实引两页'};
 const reviewer=createObligationReviewer(()=>assert.fail('two verified page excerpts require no provider'),async()=>{});
 messages[2].content[0].text=JSON.stringify(material);
 const saved=JSON.parse((await run(reviewer,options,call)).arguments);
 const [a,b]=JSON.parse(saved.content).items;
 assert.equal(a.value,'承运人负责运输。');assert.equal(b.quote,left);assert.equal(b.paragraph_id,'P013-L029');
 assert.ok(b.value.startsWith(left+right));assert.ok(b.value.includes('P014-L002'));
 assert.deepEqual(saved.citations.map(c=>[c.claim,c.quote]),[[left+right,left],[left+right,right]]);
 for(const change of [line.replace('— 14 —','— 77 —'),line.replace('P014-L002','P024-L002'),line.replace('📝','xx')]){
  messages[2].content[0].text=JSON.stringify({...material,chunks:[{...material.chunks[0],text:change}]});
  assert.deepEqual(await run(reviewer,options,call),call);
 }
});

test('the tax amount filled in a form qualifies only the anchored total with that same amount',async()=>{
 const total='合同总金额为人民币贰拾万元整。', amount='贰拾万元';
 const quote='固定总价合同。含税服务费用为：人民币（大写）元（贰拾万元）。';
 const text='[H-L008] '+total+'\n[H-L012] '+quote;
 const clue={group:'price',mechanism:'stated_amount_field',context_only:true,qualifier:quote.split('。')[1],
  amount,text:quote,chunk:7,start:text.indexOf(quote),end:text.length};
 const material={...read,chunks:[{...read.chunks[0],text}],obligation_review:{candidates:[],literal_clauses:[clue]}};
 const messages=history(), reviewer=createObligationReviewer(()=>assert.fail('verified form read needs no model'),async()=>{});
 messages[0].content[0].text='从整份合同完整提取约定，每类取前三项。';
 messages[2].content[0].text=JSON.stringify(material);
 const row={类别:'价款',结论:total,位置:'H-L008',引文:total},options={messages,sessionId:'金额凭证'};
 const answer=r=>({type:'text',text:JSON.stringify({items:[r]})});
 const [result]=JSON.parse((await run(reviewer,options,answer(row))).text).items;
 assert.equal(result.类别,row.类别);assert.equal(result.引文,row.引文);
 assert.equal(result.结论,total+'\n价格形式栏填值原文（H-L012）'+quote);
 for(const mismatch of [{...row,结论:'合同总金额为人民币叁拾万元整。'},{...row,位置:'H-L999'}]){
  assert.deepEqual(await run(reviewer,options,answer(mismatch)),answer(mismatch));
 }
});

test('a disambiguated excerpt replaces its old save receipt and points at the exact read offsets',async()=>{
 const short='服务期限为十个月，自验收之日起算。',full='4.2服务期限：'+short;
 const text='[H-L006] '+short+'\n[H-L016] '+full;
 const material={...read,chunks:[{...read.chunks[0],text}],obligation_review:{candidates:[]}};
 const messages=history();messages[2].content[0].text=JSON.stringify(material);
 messages[0].content[0].text='从整份合同完整提取约定并保存本案。';
 const row={key:'term',value:short,paragraph_id:'H-L016',quote:short};
 const args={case_id:read.case_id,kind:'contract_review',content:JSON.stringify({items:[row]}),citations:[{path:read.path,claim:short,quote:short}]};
 const call={type:'tool-call',id:'保存',name:'mcp__qx_legal__record_case_note',arguments:JSON.stringify(args)};
 const reviewer=createObligationReviewer(()=>assert.fail('an exact excerpt needs no model'),async()=>{});
 const saved=JSON.parse((await run(reviewer,{messages,sessionId:'保存唯一引文'},call)).arguments);
 const [fixed]=JSON.parse(saved.content).items;
 assert.deepEqual(fixed,{...row,quote:full});assert.equal(saved.citations.length,1);
 const [source]=saved.citations;assert.equal(source.quote,full);assert.equal(source.read_id,read.chunks[0].read_id);
 assert.equal(Array.from(text).slice(source.start,source.end).join(''),full);
});

test('a per-category limit applies to delivered rows even without obligation candidates',async()=>{
 const messages=history();
 messages[0].content[0].text='全面合同审查，每类只取前三项，按原文顺序输出。';
 const material={...read,obligation_review:{candidates:[]}};
 messages[2].content[0].text=JSON.stringify(material);
 const rows=Array.from({length:5},(_,i)=>({key:'delivery_'+i,value:'交付内容'+i,quote:'摘引'+i,paragraph_id:'段'+i}));
 const text='\x60\x60\x60json\n'+JSON.stringify({doc_id:'示例',items:rows})+'\n\x60\x60\x60';
 const reviewer=createObligationReviewer(()=>assert.fail('ranking needs no model'),async()=>{});
 const options={messages,sessionId:'限额'};
 const result=await run(reviewer,options,{type:'text',text});
 assert.ok(result.text.startsWith('\x60\x60\x60json\n'));
 assert.deepEqual(JSON.parse(result.text.split('\x60\x60\x60json\n')[1].split('\n\x60\x60\x60')[0]),{doc_id:'示例',items:rows.slice(0,3)});
 const args={kind:'contract_review',case_id:read.case_id,content:JSON.stringify({items:rows}),
   citations:rows.map(r=>({claim:r.value,quote:r.quote,path:'运单.txt'})),request_id:'一次保存'};
 const call={type:'tool-call',id:'写入',name:'mcp__qx_legal__record_case_note',arguments:JSON.stringify(args)};
 const saved=JSON.parse((await run(reviewer,options,call)).arguments);
 assert.equal(saved.request_id,args.request_id);
 assert.deepEqual(JSON.parse(saved.content).items,rows.slice(0,3));
 assert.deepEqual(saved.citations,args.citations.slice(0,3));
 const withNote=rows.map((r,i)=>i===1?{...r,note:'签字栏原样'}:r);
 const withNoteResult=await run(reviewer,options,{type:'text',text:JSON.stringify({items:withNote})});
 assert.deepEqual(JSON.parse(withNoteResult.text).items,withNote.slice(0,3));
 messages[0].content[0].text='全面审查合同，按原文顺序列出全部。';
 assert.deepEqual(await run(reviewer,options,call),call);
 for(const text of ['全面审查合同，不要每类只取前三项。','全面审查合同，每类不限于前三项。','全面审查合同，每类前三项作摘要，但请给完整清单。']){
  messages[0].content[0].text=text;
  assert.deepEqual(await run(reviewer,options,call),call);
 }
});
test('direct JSON and real save argument share the review, and a declined or failed review preserves the draft',async()=>{
 const options={messages:history(),sessionId:'会话'};
 const review=createObligationReviewer(pick,async()=>{});
 const final=await run(review,options,{type:'text',text:draft});
 assert.equal(JSON.parse(final.text).items.length,2);
 const before={case_id:read.case_id,content:'已核对价款。',kind:'contract_review',request_id:'重试',citations:[{path:'原稿.txt',quote:'原摘录'}]};
 const call={type:'tool-call',id:'保存',name:'mcp__qx_legal__record_case_note',arguments:JSON.stringify(before)};
 let consulted=0,checks=0;
 const reviewSave=createObligationReviewer(async()=>{consulted++;return pick();},async()=>{checks++;});
 const saved=JSON.parse((await run(reviewSave,options,call)).arguments);
 assert.ok(saved.content.startsWith(before.content));assert.ok(saved.content.endsWith(raw));assert.equal(saved.request_id,before.request_id);
 assert.equal(saved.citations[1].quote,raw);assert.deepEqual(saved.citations[0],before.citations[0]);
 assert.deepEqual(await run(reviewSave,options,call),call);assert.equal(consulted,1);assert.equal(checks,2);
 const truncated={...call,arguments:call.arguments.slice(0,-3)};
 assert.deepEqual(await run(createObligationReviewer(()=>assert.fail('should not request'),()=>{}),options,truncated),truncated);
 const failing=createObligationReviewer(async()=>{throw Error('预算耗尽');},async()=>{});
 assert.deepEqual(await run(failing,options,call),call);
 const stale=createObligationReviewer(()=>assert.fail('stale source'),async()=>{throw Error('材料已变化');});
 assert.deepEqual(await run(stale,options,call),call);
});

test('the cited sentence and another party never substitute for the claim; oversized or unrelated calls pass through',async()=>{
 const options={messages:history(),sessionId:'表格'};
 const wrong=JSON.stringify({items:[{key:'delivery_status',paragraph_id:'第1段',value:raw.replace('承运人','托运人'),quote:raw}]});
 let count=0;
 const reviewer=createObligationReviewer(async()=>{count++;return '{"add":[]}';},async()=>{});
 await run(reviewer,options,{type:'text',text:wrong});assert.equal(count,1);
 await run(reviewer,options,{type:'text',text:JSON.stringify({items:[{claim:raw,quote:'交货后'}]})});assert.equal(count,1);
 const huge={type:'text',text:'大'.repeat(1500000)};
 assert.deepEqual(await run(reviewer,options,huge),huge);assert.equal(count,1);
 const other={type:'tool-call',name:'mcp__qx_legal__read_case_note',id:'读回',arguments:'{}'};
 assert.deepEqual(await run(reviewer,options,other),other);assert.equal(count,1);
 const foreign={...options,messages:history()};
 const small={type:'text',text:wrong};
 assert.deepEqual(await run(reviewer,foreign,small,async()=>({project:'另一案',revision:0})),small);assert.equal(count,1);
 const ctrl=new AbortController();ctrl.abort();
 await assert.rejects(run(reviewer,{...options,signal:ctrl.signal},small),/abort/i);assert.equal(count,1);
});

test('a full group retains an independently sourced definition with its only operative use',async()=>{
 const base={key:'delivery_pack',paragraph_id:'A-01',value:'货物按件包装。',quote:'货物按件包装。'};
 const def={key:'delivery_definition',paragraph_id:'A-02',value:'货物交接指验收合格后，双方当面交接货物。',quote:'货物交接：是指验收合格后，双方当面交接货物。'};
 const operative={key:'delivery_sign',paragraph_id:'A-03',value:'验收合格后双方办理货物交接，并填写签收凭证。',quote:'双方办理货物交接，并填写签收凭证。'};
 async function audit(rows,{sourceRows=rows,extraMaterial=null,sourceMaterial=read}={}){
  const source=sourceRows.map(r=>'['+r.paragraph_id+'] '+r.quote).join('\n');
  const archive={...sourceMaterial,chunks:[{read_id:'读件2',ordinal:1,text:source,location:'原段'}]};
  return reconcileObligations({request:'整份合同，每类最多列出三项',draft:JSON.stringify({items:rows}),
   reads:extraMaterial?[archive,extraMaterial]:[archive],candidates:[candidate],ask:pick});
 }
 const merged=await audit([base,def,operative]),items=JSON.parse(merged.draft).items;
 assert.equal(items.length,3);assert.equal(merged.merged[0].from,1);assert.equal(merged.merged[0].to,2);
 assert.deepEqual(items[0],base);assert.equal(items[1].quote,operative.quote);
 assert.ok(items[1].value.startsWith(operative.value));assert.ok(items[1].value.includes(def.value));
 assert.ok(items[1].value.includes(def.paragraph_id));assert.ok(items[1].value.includes(def.quote));
 assert.equal(items[2].value,raw);
 assert.equal(await audit([base,def,operative],{sourceRows:[base,operative]}),null);
 assert.equal(await audit([base,def,operative],{sourceMaterial:{...read,path:'另一份合同'}}),null);
 assert.equal(await audit([base,def,{...operative,value:operative.value.replace('验收合格后','通知后')}]),null);
 assert.equal(await audit([{...base,value:'货物交接同时要记册。',quote:'货物交接同时要记册。'},def,operative]),null);
 for(const body of ['未验收视为确认。','双方须支付费用。','超过20日为逾期。','若有质量异议，双方协商。']){
  assert.equal(await audit([base,{...def,value:'货物交接指'+body,quote:'货物交接：是指'+body},operative]),null);
 }
});
