import {test} from 'node:test';
import assert from 'node:assert/strict';
import {additionalFindings} from './contract-extra-candidates.mjs';

const fields={group:'key',claim:'value',location:'paragraph_id',quote:'quote'};
const lines=['(b) 押金须在验收后三日免息退回承租人。','* 租户须支付下列费用：','□水费 □电费',
 '2. 财产损害由乙方承担。','但甲方故意造成的除外。','（一）若双方协商一致，','应当书面签订变更协议。'];
const reads=[{case_id:'a',path:'编号正文.txt',sha256:'a'.repeat(64),material_version:1,readArgs:{contract_review:true},
 chunks:[{text:lines.map((l,i)=>'[X-'+(i+1)+'] '+l).join('\n'),read_id:'r',ordinal:0,location:'text:0:chars:0-100'}]}];
const ranked=(i,q,value)=>({row:{key:'payment',value,paragraph_id:'X-'+(i+1),quote:q}});
test('an unselected payment method nominates its unique printed grid for native verification',()=>{
 const method='双方约定以下第   种方式支付：',header='进度 付款时间 付款比例 付款金额（元）';
 const visible=[{key:'payment_method',value:'双方另有约定。',paragraph_id:'P001-L001',quote:'双方另有约定。'}];
 function grids(lines){
  const text=lines.join('\n');
  const input={...reads[0],path:'工程合同.pdf',chunks:[{text,read_id:'read',ordinal:0,page:1,
   location:'page:1:native:chars:0-'+[...text].length}]};
  return additionalFindings([],visible,fields,[input]).filter(c=>c.kind==='pdf_payment_grid');
 }
 const [candidate]=grids([method,header]);
 assert.deepEqual(candidate.source_quotes.map(q=>[q.location,q.quote]),[['P001-L001',method],['P001-L002',header]]);
 assert.equal(candidate.value,method);
 assert.deepEqual(grids([method.replace('   ','一'),header]),[]);
 assert.deepEqual(grids([method,header,header]),[]);
});
test('supplemental printed terms retain their operative wording and require a complete original item',()=>{
 const terms=(words,groups=['price','delivery','term'],existing={})=>{
  const current={...reads[0],chunks:[{read_id:'r',ordinal:0,page:4,location:'page:4:native:chars:0-300',text:words.join('\n')}]};
  const rows=groups.map(key=>({key,paragraph_id:'P004-L001',quote:words[0],value:existing[key]||'已核对其他事项。'}));
  return additionalFindings([],rows,fields,[current]);
 };
 const task=['第一条 服务要求','（一）履约服务要求','1.无偿实地勘察并提供测绘报告。'];
 assert.deepEqual(terms(task).map(r=>r.source_quotes.map(q=>q.quote)),[[task[2],task[1]]]);
 assert.deepEqual(terms(task.map(s=>s.replace('履约服务要求','可选服务要求'))),[]);
 const repair=['1.乙方接到报修通知后免费维修；','保外收取成本费。因迟延造成甲方损失，甲方保留索赔权。'];
 assert.deepEqual(terms(repair,['delivery']).map(r=>r.source_quotes.map(q=>q.quote)),[repair]);
 assert.deepEqual(terms(repair,['delivery'],{delivery:'因迟延造成甲方损失，甲方保留索赔权。'}),[]);
 const performance=['（一）甲方委托乙','方应依据附件的约定向甲方交付设备。'];
 assert.deepEqual(terms(performance).map(r=>r.value),[performance.join('')]);
 assert.deepEqual(terms([performance[0],'□'+performance[1]]),[]);
 const annex=['（二）本合同一式四份，甲乙双方各持两份。本合同附件包括：','（1）附件一：清单。','（2） 。',
  '（三）附件为合同组成部分，具有同等法律效力。'];
 assert.deepEqual(terms(annex).map(r=>r.source_quotes.map(q=>q.quote)),[annex]);
 for(const missing of [annex.slice(0,-1),annex.map(s=>s.replace('（2）','（4）')),
  annex.map(s=>s.replace('各持两份','各持 份')),annex.map(s=>s.replace('（2） 。','（2）□维护手册。'))]){
  assert.deepEqual(terms(missing),[]);
 }
});
test('a mixed PDF fee checklist is nominated from its governing source before ranking can drop it',()=>{
 const quote='(b) 承租人须按本条支付以下费用：';
 const words=['分项（在适用者前加上「✔」号）',quote,'[ ] 人工费','[✓] 送货费','(c) 另计实报。'];
 const current={...reads[0],chunks:[{...reads[0].chunks[0],text:words.map((s,i)=>'[P003-L00'+(i+1)+'] '+s).join('\n')}]};
 const visible=[{key:'payment',value:'付款期限未满。',paragraph_id:'P001-L001',quote:'付款期限未满。'}];
 const result=additionalFindings([],visible,fields,[current]);
 assert.deepEqual(result.map(r=>[r.kind,r.paragraph_id,r.source_quotes]),[['pdf_checked_fees','P003-L002',[{role:'clause',location:'P003-L002',quote}]]]);
});
test('a ranked native-form choice only nominates a complete source anchor for original PDF review',()=>{
 const label='P002-L002', quote='(a) * 不適用／使用者有權退回設備 —';
 const page={...reads[0],chunks:[{...reads[0].chunks[0],text:'[P002-L001] *刪去不適用者\n['+label+'] '+quote}]};
 const row={key:'delivery',value:'用户须赔偿一千元。',paragraph_id:label,quote};
 const [candidate]=additionalFindings([{row}],[],fields,[page]);
 assert.equal(candidate?.kind,'pdf_alternative');
 assert.equal(candidate.value,quote);
 assert.deepEqual(candidate.source_quotes,[{role:'clause',location:label,quote}]);
 assert.deepEqual(additionalFindings([{row:{...row,quote:quote.slice(4)}}],[],fields,[page]),[]);
 assert.deepEqual(additionalFindings([{row}],[row],fields,[page]),[]);
});
test('only complete source clauses can be offered, with conditions and literal evidence',()=>{
 const deposits=ranked(0,lines[0].slice(4),'当日加倍退款。'), terms=ranked(5,'若双方协商一致，应当书面签订变更协议。','甲方单方面可以变更。');
 const rows=additionalFindings([deposits,terms,ranked(1,lines[1],'租户应付水电费。'),ranked(3,lines[3],'乙方全责。')],[],fields,reads);
 assert.deepEqual(rows.map(r=>r.paragraph_id),['X-1','X-6']);
 assert.match(rows[0].value,/验收后三日免息/);
 assert.equal(rows[0].source.sha256,reads[0].sha256);
 assert.ok(rows[1].source_quotes.map(q=>q.quote).join('').includes('若双方协商一致'));
 assert.equal(additionalFindings([deposits],[deposits.row],fields,reads).length,0);
 assert.equal(additionalFindings([deposits],[],fields,[...reads,{...reads[0],path:'另件.txt'}]).length,0);
});

test('a differently worded mirror wage right only collapses with the same parties and terms',()=>{
 const body=['2.甲方的义务','2.1应当按照本合同约定及时足额支付乙方服务报酬。',
  '1.乙方的权利','1.1有权要求甲方按时足额支付服务报酬。','1.2有权要求甲方足额支付服务报酬。'];
 const span=i=>({text:body[i],raw:body[i],label:'X-'+i});
 const entry=(i,context,value)=>({row:{key:'payment',paragraph_id:'X-'+i,quote:body[i],value},
  role:span(context),check:{kind:'clause',sections:[],spans:[span(i)]}});
 const entries=[entry(1,0,'甲方的义务：应当按照本合同约定及时足额支付乙方服务报酬。'),
  entry(3,2,'乙方的权利：有权要求甲方按时足额支付服务报酬。'),
  entry(4,2,'乙方的权利：有权要求甲方足额支付服务报酬。')];
 assert.deepEqual(additionalFindings(entries,[],fields,reads).map(x=>x.paragraph_id),['X-1','X-4']);
});

test('a service time inside a numbered section retains that section and does not acquire a guessed party',()=>{
 const visible=[{key:'delivery',value:'完成设备交接。',paragraph_id:'X-4',quote:'设备已交接。'}];
 const lines=['第一条 维保服务','（一）售后服务标准','1.三天内提供维修服务。','（二）可选服务','1.四天内提供维修服务。'];
 const read={...reads[0],chunks:[{...reads[0].chunks[0],text:lines.map((s,i)=>'[X-'+(i+1)+'] '+s).join('\n')}]};
 const extras=additionalFindings([],visible,fields,[read]);
 assert.deepEqual(extras.map(e=>e.paragraph_id),['X-3']);
 assert.deepEqual(extras[0].source_quotes.map(p=>p.quote),[lines[2],lines[1]]);
 assert.doesNotMatch(extras[0].value,/甲方|乙方/u);
});

test('overlapping reads refer to one character address and a continuation has to be on the next physical line',()=>{
 const prefix='[P002-L001] 第一条 违约责任\n',head='2.因发货方的原因造成损失，乙方应予以相应赔',tail='偿，双方协商处理。';
 const suffix='[P002-L002] '+head+'\n[P002-L003] '+tail;
 const chunk=(offset,text)=>({text,read_id:'r',ordinal:offset,location:'text:'+offset+':chars:0-'+[...text].length});
 const a={...reads[0],chunks:[chunk(0,prefix+suffix.slice(0,6)),chunk(prefix.length+6,suffix.slice(6))]};
 const b={...reads[0],chunks:[chunk(prefix.length,suffix)]};
 const row={key:'breach',value:'双方协商处理。',paragraph_id:'P002-L002',quote:head};
 assert.deepEqual(additionalFindings([{row}],[],fields,[a,b])[0].source_quotes.map(p=>p.quote),[head,tail]);
 const gap={...a,chunks:[chunk(0,(prefix+suffix).replace('P002-L003','P002-L004'))]};
 assert.deepEqual(additionalFindings([{row}],[],fields,[gap]),[]);
 const duplicate={...b,chunks:[chunk(900,suffix)]};
 assert.deepEqual(additionalFindings([{row}],[],fields,[a,duplicate]),[]);
});

test('a grounded intermediate extraction can nominate the complete original item after it disappears from the draft',()=>{
 const head='9．承包人未经许可先行使用标的物的，',tail='视为已完成验收并交付。';
 const raw='[P003-L005] '+head+'\r\n[P003-L006] '+tail;
 const stored=raw.slice(raw.indexOf('承包人')),chunk={ordinal:2,text:raw,location:'text:500:chars:0-'+[...raw].length,read_id:'issued'};
 const read={...reads[0],chunks:[chunk]},source={path:read.path,sha256:read.sha256,version:read.material_version};
 const item={group:'acceptance_deemed',case_id:read.case_id,source,chunk:2,start:raw.indexOf('承包人'),end:raw.length,quote:stored,location:chunk.location};
 const visible=[{key:'acceptance_standard',value:'双方根据标准清点验收。',paragraph_id:'P001-L005',quote:'验收标准见附件。'}];
 const extra=(r,i)=>additionalFindings([],visible,fields,[r],[i]);
 const [got]=extra(read,item);
 assert.deepEqual(got?.source_quotes.map(z=>[z.location,z.quote]),[['P003-L005',head],['P003-L006',tail]]);
 assert.equal(got.key,'acceptance');
 const prior={...visible[0],paragraph_id:'P003-L005',quote:head+'\n'+tail};
 assert.deepEqual(additionalFindings([],[prior],fields,[read],[item]),[],'one default quote can cover several physical lines');
 assert.deepEqual(additionalFindings([],[{...visible[0],value:'见正文。\n补引（P003-L005）'+head+tail}],fields,[read],[item]),[]);
 // A tool label from a different question is never sufficient to reclassify the source.
 assert.deepEqual(additionalFindings([],[{...visible[0],key:'dispute'}],fields,[read],[{...item,group:'dispute_other'}]),[]);
 for(const bad of [{...item,start:item.start+1},{...item,source:{...source,version:2}},{...item,case_id:'other'},
     {...item,quote:stored.replace('未经许可','已经许可')},{...item,group:'payment_hidden'}])assert.deepEqual(extra(read,bad),[]);
 const gap=raw.replace('P003-L006','P003-L007');
 assert.deepEqual(extra({...read,chunks:[{...chunk,text:gap}]},{...item,quote:gap.slice(item.start)}),[]);
 for(const body of [
  '[P003-L005] 第五条 验收规定\r\n[P003-L006] 甲方应验收。',
  '[P003-L005] 甲方应于验收合格 月后付款。']){
  const start=body.indexOf('] ')+2,c={...chunk,text:body,location:'text:500:chars:0-'+body.length};
  assert.deepEqual(extra({...read,chunks:[c]},{...item,start,end:body.length,location:c.location,quote:body.slice(start)}),[]);
 }
});

test('a checked paragraph cut between adjacent receipt chunks keeps the original condition and consequence together',()=>{
 const label='H-L071',prefix='[H-L071] ',head='4.一方未经许可披露对方资料，',tail='给对方造成损失时，应承担赔偿责任。';
 const text=prefix+head;
 const first={ordinal:0,read_id:'a',text,location:'text:0:chars:0-'+text.length};
 const second={ordinal:1,read_id:'b',text:tail,location:'text:'+text.length+':chars:0-'+tail.length};
 const spans=[{label,chunk:0,start:prefix.length,end:text.length,raw:head,read_id:'a'},
   {label:second.location,chunk:1,start:0,end:tail.length,raw:tail,read_id:'b'}];
 const entry={row:{key:'breach',paragraph_id:label,quote:head,value:head+tail},check:{kind:'clause',sections:[],spans}};
 const extra=(a,b)=>additionalFindings([entry],[],fields,[{...reads[0],chunks:[a]},{...reads[0],chunks:[b]}]);
 const [got]=extra(first,second);
 assert.deepEqual(got?.source_quotes,[{location:label,quote:head+tail,role:'clause'}]);
 assert.deepEqual(extra(first,{...second,location:'text:800:chars:0-'+tail.length}),[]);
 assert.deepEqual(extra({...first,text:text+'\n'},second),[]);
 assert.deepEqual(extra(first,{...second,text:tail.replace('赔偿','免除')}),[]);
});
