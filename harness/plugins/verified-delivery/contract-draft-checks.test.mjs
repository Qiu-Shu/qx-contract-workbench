import test from 'node:test';
import assert from 'node:assert/strict';
import {applyDraftChecks} from './contract-draft-checks.mjs';

const fields={group:'key',claim:'value',location:'paragraph_id',quote:'quote'};
function example(){
 const lines=['3.收款方式','□现金： 。','□转账： 。','4.其他约定','停工期间无须付费。','逾期应支付利息。'];
 const text=lines.map((s,i)=>'[A-L00'+i+'] '+s).join('\n');
 const span=i=>({chunk:0,start:text.indexOf(lines[i]),end:text.indexOf(lines[i])+lines[i].length,text:lines[i]});
 const read={case_id:'test',path:'receipt.txt',sha256:'1'.repeat(64),material_version:1,readArgs:{contract_review:true},
  chunks:[{ordinal:0,location:'完整原文',read_id:'r',text}],obligation_review:{draft_checks:[
   {kind:'choice_set',group:'payment',sections:[span(0)],spans:[span(1),span(2)]},
   ...[4,5].map(i=>({kind:'clause',group:'payment',sections:[span(3)],spans:[span(i)]}))]}};
 return {read,rows:[1,2].map(i=>({key:'payment',value:'第'+i+'种支付方式未勾选，账号空白。',paragraph_id:'A-L00'+i,quote:lines[i]}))};
}
test('reuse one unselected menu, keep both existing explanations and quotes, add only up to cap',()=>{
 const {rows,read}=example();const original=structuredClone(rows);
 const result=applyDraftChecks({rows,fields,reads:[read],groups:['payment'],limit:2,prior:[]});
 assert.equal(rows.length,2);
 assert.ok(original.every(r=>rows[0].value.includes(r.value)));
 assert.ok(rows[0].value.includes('未勾选'));
 assert.match(rows[0].value,/（A-L002）□转账/u);
 assert.equal(rows[1].value,'停工期间无须付费。');
 assert.deepEqual(result.decisions.map(d=>d.status),['merged','added','capacity']);
 for(const cite of result.amendments.flatMap(a=>a.citations))
  assert.equal([...read.chunks[0].text].slice(cite.start,cite.end).join(''),cite.quote);
 const again=structuredClone(rows);applyDraftChecks({rows,fields,reads:[read],groups:['payment'],limit:2,prior:[]});
 assert.deepEqual(rows,again);
});
test('stale, fabricated, mixed-source and mixed-mark findings cannot be used; independent full rows survive',()=>{
 for(const mutate of [r=>r.historical_snapshot=true, r=>r.readArgs.contract_review=false,
  r=>r.obligation_review.draft_checks.forEach(c=>c.spans[0].start++),
  r=>r.chunks[0].read_id='',r=>{r.obligation_review.draft_checks[0].spans[0].text='☑现金';}]){
  const {rows,read}=example();const old=structuredClone(rows);
  mutate(read);applyDraftChecks({rows,fields,reads:[read],groups:['payment'],limit:2,prior:[]});
  assert.deepEqual(rows,old);
 }
 const {rows,read}=example();const old=structuredClone(rows);
 applyDraftChecks({rows,fields,reads:[read,{...read,path:'other.txt'}],groups:['payment'],limit:2,prior:[]});
 assert.deepEqual(rows,old);
});
test('report all operative text in the finding and preserve the separate quote of the second warranty promise',()=>{
 const {read}=example();const lines=['一、质量保证','1.乙方保证货物为全新合格货物。','2.乙方应确保货物已经通过出厂质量检验。'];
 const text=lines.map((t,i)=>'[A-L00'+i+'] '+t).join('\n');read.chunks[0].text=text;
 const span=i=>({chunk:0,start:text.indexOf(lines[i]),end:text.indexOf(lines[i])+lines[i].length,text:lines[i]});
 read.obligation_review.draft_checks=[{kind:'clause',group:'acceptance',sections:[span(0)],spans:[span(1),span(2)]}];
 const rows=[];applyDraftChecks({rows,fields,reads:[read],groups:['acceptance'],limit:1});
 assert.match(rows[0].value.split('\n')[0],/全新合格货物.*通过出厂质量检验/u);
 assert.ok(rows[0].value.includes('（A-L002）'+lines[2]));
});
test('an added examination requires the same concrete examination, numbered sibling and current anchored finding',()=>{
 const {read}=example();const lines=['一、甲方的权利','1.2甲方可以要求乙方进行检测。','1.3甲方付费并取得乙方书面同意，方可增加与项目有关的检测项目。'];
 const text=lines.map((t,i)=>'[A-L00'+i+'] '+t).join('\n');read.chunks[0].text=text;
 const span=i=>({chunk:0,start:text.indexOf(lines[i]),end:text.indexOf(lines[i])+lines[i].length,text:lines[i]});
 read.obligation_review.draft_checks=[1,2].map(i=>({kind:'clause',group:'acceptance',sections:[span(0)],spans:[span(i)]}));
 const original={key:'acceptance',value:'甲方可要求检测。',paragraph_id:'A-L001',quote:lines[1]};
 const rows=[{...original}];
 applyDraftChecks({rows,fields,reads:[read],groups:['acceptance'],limit:1});
 assert.equal(rows.length,1);assert.ok(rows[0].value.includes('甲方付费并取得乙方书面同意'));
 const unrelated=[{...original,paragraph_id:'A-L003'}];
 applyDraftChecks({rows:unrelated,fields,reads:[read],groups:['acceptance'],limit:1});
 assert.equal(unrelated[0].value,original.value);
});
test('a bare amount, decimal quantity, or party word is never stripped as a list ordinal',()=>{
 for(const text of ['5000元由乙方于签约日支付。','2.5小时内由甲方提供技术人员。','一方书面通知对方后可终止。']){
  const {read}=example();read.chunks[0].text=text;
  read.obligation_review.draft_checks=[{kind:'clause',group:'payment',sections:[],spans:[{chunk:0,start:0,end:text.length,text}]}];
  const rows=[];applyDraftChecks({rows,fields,reads:[read],groups:['payment'],limit:1});
  assert.equal(rows[0].value,text);
 }
});
test('a quote from the last sentence of a numbered item cannot attest its unreported preceding duties',()=>{
 const {read}=example();const lead='（二）乙方必须遵守国家和地方的质量标准。严禁提供受潮变质的物资。';
 const last='甲方或委托人按照清单验收所有供货。';
 function run(text,claim,quote=last.slice(1,-2),label='page:2:native:chars:0-100',extraRows=[]){
  read.chunks[0]={ordinal:0,location:label,read_id:'r',text};
  const flat=text.split('\n').map(s=>s.replace(/^\[P\d+-L\d+\]\s*/u,'')).join('');
  read.obligation_review.draft_checks=[{group:'acceptance',kind:'clause',sections:[],spans:[{chunk:0,start:0,end:text.length,text:flat}]}];
  const row={key:'acceptance',paragraph_id:label,quote,value:claim}, rows=[row,...extraRows];
  const result=applyDraftChecks({rows,fields,reads:[read],groups:['acceptance'],limit:3});
  return {row,rows,added:result.amendments[0]?.citations[0],status:result.decisions[0].status};
 }
 const found=run(lead+last,'甲方或委托人按照清单验收。');
 assert.equal(found.status,'supplemented');assert.equal(found.rows.length,1);
 assert.match(found.row.value.split('\n')[1],/乙方必须遵守.*严禁提供/u);
 assert.equal(found.added.quote,lead);
 const tagged=run('[P002-L002] '+lead+'\n[P002-L003] '+last,'甲方或委托人按照清单验收。',last.slice(1,-2),'P002-L003');
 assert.equal(tagged.status,'supplemented');
 for(const {row,added} of [
  run(lead+last,'甲方或委托人验收；乙方应遵守质量标准，禁止供应受潮变质的物资。'),
  run(lead+'但甲方或委托人按照清单验收所有供货时除外。','甲方或委托人按照清单验收。'),
  run('（二）附件可供参考。'+last,'甲方或委托人按照清单验收。'),
  run(lead+last,'未经确认，款项待核。'),
  run(lead+last,'甲方或委托人按照清单验收。',last.slice(1,-2),'page:2:native:chars:0-100',
    [{key:'acceptance',paragraph_id:'page:2:native:chars:0-100',quote:last.slice(1,-2),value:'乙方确认已履约。'}])
 ]){
  assert.equal(added,undefined,row.value);
 }
});
