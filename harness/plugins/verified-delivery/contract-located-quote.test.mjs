import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareLocatedContractQuotes } from './contract-located-quote.mjs';
const locatedContractQuote=(row,layout,reads)=>prepareLocatedContractQuotes(reads)(row,layout);

const fields={location:'paragraph_id',quote:'quote',claim:'value'};
const reading=text=>({path:'合同.txt',sha256:'a'.repeat(64),material_version:2,readArgs:{contract_review:true},
 chunks:[{ordinal:0,read_id:'r1',text}]});
function locate(quote,label,reads){
 return locatedContractQuote({paragraph_id:label,quote,value:'原结论原样保留'},fields,reads);
}

test('the reported paragraph establishes the unique expanded literal for a repeated excerpt',()=>{
 const excerpt='期限为7个月，乙方无偿配合。';
 const read=reading('[H-L001] '+excerpt+'\r\n[H-L002] 4.4 服务完成时间：'+excerpt);
 const found=locate(excerpt,'H-L002',[read,read]);
 assert.equal(found.text,'4.4 服务完成时间：'+excerpt);
 assert.equal(Array.from(read.chunks[0].text).slice(found.start,found.end).join(''),found.text);
 assert.equal(found.read_id,'r1');
 assert.equal(locate(excerpt,'H-L001',[read]),null);
 assert.equal(locate(excerpt,'H-L002',[read,{...read,path:'附件.txt'}]),null);
});

test('restore original unchecked marks and horizontal spaces only on the exact reported row',()=>{
 const read=reading('𠀀\r\n[P006-L012] 9．工期：本工程工期为 \uF0A3日 \uF0A3工作日，自 年\n[D-P023] □ 有，試用期為 __________ *天 /星期 /月');
 const restored=locate('9．工期：本工程工期为 日 工作日，自 年','P006-L012',[read]);
 assert.equal(restored.text,'9．工期：本工程工期为 \uF0A3日 \uF0A3工作日，自 年');
 assert.equal(Array.from(read.chunks[0].text).slice(restored.start,restored.end).join(''),restored.text);
 assert.equal(locate('□ 有，試用期為 __________ *天 / 星期 / 月','D-P023',[read]).text,'□ 有，試用期為 __________ *天 /星期 /月');
});

test('leave altered substantive choices, punctuation, incorrect labels and unproven duplicate readings alone',()=>{
 const read=reading('[D-P001] ☑ 本合同的含税总价为10元。\n[D-P002] △ 本合同的含税总价为10元。');
 assert.equal(locate('本合同的含税总价为10元。','D-P001',[read])?.text,'☑ 本合同的含税总价为10元。');
 for(const quote of ['本合同的含税总价为11元。','本合同的含税总价为10元？','☐ 本合同的含税总价为10元。']){
  assert.equal(locate(quote,'D-P001',[read]),null);
 }
 assert.equal(locate('需要审查的条款','D-P003',[read]),null);
 assert.equal(locate('本合同的含税总价为10元。','D-P001',[{...read,historical_snapshot:true}]),null);
});

test('a blank field between adjacent article headings can cite its actual preceding heading',()=>{
 const read=reading('[D-P012] 第三条  担保责任\n[D-P013] 。\n[D-P014] 第四条  附件');
 const row={paragraph_id:'D-P013',quote:'第三条  担保责任',value:'第三条“担保责任”的内容未填写。'};
 const found=locatedContractQuote(row,fields,[read]);
 assert.equal(found.label,'D-P012');
 assert.equal(found.text,'第三条  担保责任');
 assert.equal(locatedContractQuote({...row,value:'应由乙方提供担保。'},fields,[read]),null);
 for(const changed of [read.chunks[0].text.replace('。','无。'),read.chunks[0].text.replace('第四条  附件','签署日期'),
  read.chunks[0].text+'\n[D-P024] 第三条  担保责任']){
  assert.equal(locatedContractQuote(row,fields,[reading(changed)]),null);
 }
});
