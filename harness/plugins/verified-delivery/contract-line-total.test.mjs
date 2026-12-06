import test from 'node:test';
import assert from 'node:assert/strict';
import { verifiedLineTotal } from './contract-line-total.mjs';

const fields={group:'key',claim:'value',location:'paragraph_id',quote:'quote'};
const quote='合同总价（元） 15.74';
const value='合同总价为15.74元（大写：壹拾伍元柒角肆分），由2项商品成交单价合计构成：第1项复印纸2箱5.27元；第2项墨盒1件5.20元。';
const row={key:'price_total',value,paragraph_id:'P003-L008',quote};
const text=['采购数','量','单位 成交单价','1 彩色复印纸','2 箱 5.27','2 激光墨盒','1 件 5.20',quote]
 .map((s,i)=>'[P003-L00'+(i+1)+'] '+s).join('\r\n');
const read=t=>({case_id:'case',path:'采购.txt',sha256:'v1',material_version:1,readArgs:{contract_review:true},chunks:[{text:t,read_id:'r',ordinal:0}]});

test('correct only the arithmetic wording of an itemized total proven by an observed complete price table',()=>{
 const changed=verifiedLineTotal(row,fields,[read(text),read(text)]);
 assert.equal(changed?.claim,value.replace('成交单价合计','按数量与成交单价计算的各项金额合计'));
 assert.equal(changed.source.text,quote);
 assert.equal(changed.source.label,row.paragraph_id);
 assert.equal(Array.from(text).slice(changed.source.start,changed.source.end).join(''),quote);
 assert.equal(verifiedLineTotal({...row,value:changed.claim},fields,[read(text)]),null);
});
test('preserve the claim on incomplete, ambiguous, or inconsistent evidence',()=>{
 for(const t of [text.replace('1 件 5.20','2 件 5.20'),text.replace('2 箱 5.27','2 包 5.27'),
  text.replace('2 激光墨盒','3 激光墨盒'),text.replace('2 激光墨盒','2 激光硒鼓'),
  text.replace('成交单价','行总额'),text.replace('采购数','税'),text.replace('P003-L005','P003-L015'),
  text.replace('15.74','15.73'),text.replace('1 件 5.20','1 件 5.20\r\n[P003-L007] 3 件 25.60')]){
  assert.equal(verifiedLineTotal(row,fields,[read(t)]),null,t);
 }
 for(const changed of [value.replace('2项商品','3项商品'),value.replace('2箱','3箱'),value.replace('第2项','第1项'),
   value.replace('元；第2项墨盒1件5.20元','元'),value.replace('15.74','15.73')]){
  assert.equal(verifiedLineTotal({...row,value:changed},fields,[read(text)]),null,changed);
 }
 assert.equal(verifiedLineTotal({...row,paragraph_id:'P003-L009'},fields,[read(text)]),null);
 assert.equal(verifiedLineTotal(row,fields,[{...read(text),historical_snapshot:true}]),null);
 assert.equal(verifiedLineTotal(row,fields,[read(text),{...read(text),path:'附件.txt'}]),null);
});
test('when adding unit prices also gives the total the wording is not proven wrong',()=>{
 const t=text.replace('2 箱','1 箱').replace('15.74','10.47');
 assert.equal(verifiedLineTotal({...row,quote:'合同总价（元） 10.47',
  value:value.replace('15.74','10.47').replace('2箱','1箱')},fields,[read(t)]),null);
});
