import test from 'node:test';
import assert from 'node:assert/strict';
import {referencedConditions} from './contract-referenced-condition.mjs';

const fields={group:'key',claim:'value',quote:'quote',location:'paragraph_id'};
const makeRow=(key,value,paragraph_id,quote)=>Object.freeze({key,value,paragraph_id,quote});
const read=(text,path='测试协议.txt')=>({case_id:'示例',path,sha256:'a'.repeat(64),material_version:2,
 readArgs:{contract_review:true},chunks:[{ordinal:0,location:'第1段',read_id:'实际回执',text}]});
const apply=(rows,originalRows,reads)=>referencedConditions({rows,originalRows,fields,reads});
const ref=makeRow('breach_x','买方未遵守第8(b)条时，卖方可以解除协议。','P002-L005','(c) 买方未遵守第8(b)条时，卖方可以解除协议。');
const condition=makeRow('payment_x','货单盖章交回后买方应在约定时间付款。','P002-L002','(b) 如卖方交回已签署并盖章的货单，买方须于收到后十日内支付余款。');
const clause=['[P002-L001] 8.','[P002-L002] (b) 如卖方交回已签署并盖章的货单，',
 '[P002-L003] 买方须于收到后十日内支付余款。','[P002-L005] '+ref.quote].join('\n');

test('the cited subclause can carry its exact payment precondition when the source row fell outside the limit',()=>{
 const [result]=apply([ref],[condition,ref],[read(clause),read(clause)]);
 assert.equal(result.row,ref);assert.ok(result.claim.startsWith(ref.value));assert.ok(result.claim.includes('P002-L002'));
 assert.ok(result.claim.includes('如卖方交回已签署并盖章的货单'));assert.equal(result.source.quote,condition.quote);
 assert.equal(result.source.read_id,'实际回执');assert.equal(result.source.version,2);
 assert.deepEqual(apply([condition,ref],[condition,ref],[read(clause)]),[]);
 assert.deepEqual(apply([ref],[condition,ref],[read(clause.replace('8.','7.'))]),[]);
 assert.deepEqual(apply([ref],[condition,ref],[read(clause),read(clause,'另一份协议.txt')]),[]);
 assert.deepEqual(apply([ref],[condition,ref],[read(clause.replace('如卖方交回','如第三人交回'))]),[]);
 assert.deepEqual(apply([ref],[condition,ref],[read(clause.replace('[P002-L005]','[P002-L004] (b) 如双方同意另行协商。\n[P002-L005]'))]),[]);
 assert.deepEqual(apply([ref],[condition,ref],[{...read(clause),historical_snapshot:true}]),[]);
});

test('a checked source sentence fills only the payee in a visibly unselected form',()=>{
 const quote='□保证金：丙方在  年 月 日前向甲方支付保证金  元。';
 const row=makeRow('payment','保证金选项未勾选；丙方支付保证金的日期和金额未填写。','D-P011',quote);
 const results=apply([row],[row],[read('[D-P011] '+quote)]);
 assert.equal(results[0].claim,'保证金选项未勾选；丙方向甲方支付保证金的日期和金额未填写。');
 assert.equal(results[0].source.quote,quote);
 for(const text of [quote.replace('□','☑'),quote.replace('丙方','甲方'),quote.replace('向甲方','向乙方')]){
  assert.deepEqual(apply([row],[row],[read('[D-P011] '+text)]),[]);
 }
 const changed={...row,value:'丙方须支付保证金。'};
 assert.deepEqual(apply([changed],[changed],[read('[D-P011] '+quote)]),[]);
});

test('an expressly stated alternative trigger survives in front of the existing choice and blank fields',()=>{
 const quote='3．双方不愿通过协商解决，或者协商不成的，';
 const row=makeRow('dispute','协商不成时按所选方式处理，选择序号及机构名称留空。','D-P021',quote);
 const result=apply([row],[row],[read('[D-P021] '+quote+'\n[D-P022] 按下列第 种方式处理。')]);
 assert.ok(result[0].claim.includes('双方不愿通过协商解决'));assert.ok(result[0].claim.includes('协商不成'));
 assert.ok(result[0].claim.endsWith('选择序号及机构名称留空。'));assert.equal(result[0].source.quote,quote);
 assert.deepEqual(apply([row],[row],[read('[D-P021] 双方应先协商。')]),[]);
});

test('a qualified exception keeps each expressly referenced list with its own receipt and exact wording',()=>{
 const lines=['9.','(a) 供方须维护以下项目 —','(i) 窗；及','(ii) 门。',
  '(b) 供方亦须维护其提供的器具。','(c) 如有关项目损坏，是因以下的人故意或疏忽的作为所引',
  '致的，则供方无须根据第9(a)或9(b)条负责有关项目的维护 —','(i) 客户；或','(ii) 受雇人。','10.'];
 const text=lines.map((s,i)=>'[P003-L0'+String(i+1).padStart(2,'0')+'] '+s).join('\n');
 const row=makeRow('acceptance','如有关人士故意或疏忽导致损坏，供方无须根据第9(a)或9(b)条维护有关项目。',
  'P003-L006',lines[5].replace(/引$/u,'导'));
 const [r]=apply([row],[row],[read(text)]);
 assert.equal(r.quote,lines.slice(5,9).join(''));assert.equal(r.sources.length,3);
 assert.ok(r.sources.some(s=>s.quote===lines.slice(1,4).join('')));
 assert.ok(r.sources.some(s=>s.quote===lines[4]));assert.ok(r.claim.includes('受雇人')||r.quote.includes('受雇人'));
 for(const changed of [text.replace('或9(b)','或8(b)'),text.replace('受雇人。','受雇人；'),
   text.replace('(ii) 门。','(iii) 门。'),text.replace('(b) 供方','(a) 供方'),text.replace('作为所引','作为所致')])
  assert.deepEqual(apply([row],[row],[read(changed)]),[]);
 assert.deepEqual(apply([row],[row],[read(text),read(text,'另一材料.txt')]),[]);
});
