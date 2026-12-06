import {test} from 'node:test';
import assert from 'node:assert/strict';
import {additionalFindings} from './contract-extra-candidates.mjs';

const fields={group:'key',claim:'value',location:'paragraph_id',quote:'quote'};
function expand(lines,i,quote,visible=[]){
 const read={case_id:'z',path:'材料.pdf',sha256:'a'.repeat(64),material_version:1,readArgs:{contract_review:true},
  chunks:[{ordinal:0,read_id:'read',page:1,location:'page:1:native:chars:0-999',text:lines.join('\n')}]};
 const row={key:'payment',value:'模型声称无条件付款。',paragraph_id:'P001-L'+String(i+1).padStart(3,'0'),quote};
 return additionalFindings([{row}],visible,fields,[read]).map(r=>r.source_quotes.map(s=>s.quote));
}

test('an amount-only receipt and a mid-line timed payment anchor need complete governing words',()=>{
 const receipt=['收款人确认收到履约保证金','人民币 1,200 元','交付人确认收到原件'];
 assert.deepEqual(expand(receipt,1,receipt[1]),[receipt.slice(0,2)]);
 assert.deepEqual(expand(['若验收合格，','收款人确认收到履约保证金','人民币 1,200 元'],2,receipt[1]),[]);
 assert.deepEqual(expand([receipt[0],'人民币 ______ 元'],1,'人民币 ______ 元'),[]);
 const terms=['(e) 如甲方已提交发票和验收报告，','乙方须在甲方提供上述两项凭证','后的11日内，支付经核实的款项。'];
 assert.deepEqual(expand(terms,2,'提供上述两项凭证\n后的11日内，支付经核实的款项。'),[terms]);
 const visible={key:'payment',value:'经核实的款项，在甲方交两项凭证后11日内付清。',
  paragraph_id:'P001-L003',quote:'后的11日内，支付经核实的款项。'};
 assert.deepEqual(expand(terms,2,'提供上述两项凭证\n后的11日内，支付经核实的款项。',[visible]),[],
  'one wrapped duty does not acquire a second display row merely because it occupies several physical lines');
 assert.deepEqual(expand(terms,2,'提供付款账号后的11日内，支付经核实的款项。'),[]);
});

test('recover the parent and each alternative of an anchored nested default remedy',()=>{
 const lines=['(a) 若有以下情形，甲方有权收回设备 —','(i) 乙方逾期12日未付款（但依约暂缓付款的除外）；或',
  '(ii) 擅自将设备转租给第三人。','(b) 收回设备后租用关系终止。'];
 assert.deepEqual(expand(lines,1,lines[1]),[lines.slice(0,3)]);
 const displayed=lines.slice(0,3).map((s,i)=>({key:'termination',value:s,paragraph_id:'P001-L00'+(i+1),quote:s}));
 assert.deepEqual(expand(lines,1,lines[1],displayed.slice(2)),[lines.slice(0,3)],'one alternative cannot cover its sibling or the governing condition');
 assert.deepEqual(expand(lines,1,lines[1],displayed),[],'all matching printed spans have already been cited');
 assert.deepEqual(expand(lines,1,lines[1],[{...displayed[0],value:lines[2],quote:lines.slice(0,3).join('\n')}]),[lines.slice(0,3)],'a long citation alone does not deliver both assertions');
 assert.deepEqual(expand(lines,1,lines[1],[{...displayed[0],value:lines.slice(0,3).join(''),quote:lines.slice(0,3).join('\n')}]),[]);
 assert.deepEqual(expand(lines,1,lines[1],[{...displayed[0],quote:lines[0]+'\n[P001-L004] '+lines[1]+'\n'+lines[2]}]),[lines.slice(0,3)]);
 assert.deepEqual(expand(lines.slice(0,2),1,lines[1]),[]);
 assert.deepEqual(expand(['(a) 若有以下情形，甲方有权收回设备 —',lines[1],'[ ] '+lines[2],lines[3]],1,lines[1]),[]);
});
