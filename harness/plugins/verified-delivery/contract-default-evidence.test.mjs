import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareDefaultEvidence} from './contract-default-evidence.mjs';
import {referencedConditions} from './contract-referenced-condition.mjs';

const fields={location:'position',quote:'quote',claim:'claim'};
const receipt=text=>({readArgs:{contract_review:true},path:'条款.txt',sha256:'1'.repeat(64),material_version:1,case_id:'A',
 chunks:[{ordinal:0,read_id:'receipt',text}]});

test('a confirmed wrapped modal keeps the full consequence and its literal receipt offsets',()=>{
 const text='[P001-L001] 合同约定\n[P001-L002] 若验收不合格，委托方有\n[P001-L003] 权要求承包方修理。';
 const r={position:'P001-L002',quote:'若验收不合格，委托方有',claim:'若验收不合格，委托方有权要求承包方修理。'};
 const a=prepareDefaultEvidence([receipt(text)])(r,fields);
 assert.equal(a.parts[0].text,'若验收不合格，委托方有\n权要求承包方修理。');
 assert.equal(text.slice(a.parts[0].start,a.parts[0].end),a.parts[0].raw);
 assert.equal(prepareDefaultEvidence([receipt(text.replace('L003','L005'))])(r,fields),undefined);
 assert.equal(prepareDefaultEvidence([receipt(text.replace('权要求承包方修理','权委托代为送达'))])(r,fields),undefined);
 const physical=text.replace(/^\[P\d+-L\d+\] /gmu,'').replaceAll('\n','\r\n');
 const native={...receipt(physical),path:'实物.pdf'};
 Object.assign(native.chunks[0],{page:1,location:'page:1:native:chars:0-'+physical.length});
 assert.equal(prepareDefaultEvidence([native])(r,fields).parts[0].text,a.parts[0].text);
});

test('no reanchoring over repeated quotations, different numbers or absent receipts',()=>{
 const ident='项目数量提交12份，文本具有同等效力。';
 const quote=ident.replace('12','1 2'),r={position:'P001-L002',quote,claim:quote};
 const a=receipt('[P001-L001] '+ident+'\n[P001-L002] 其余条款。');
 assert.equal(prepareDefaultEvidence([a])(r,fields),undefined);
 r.quote=ident;
 assert.equal(prepareDefaultEvidence([receipt(a.chunks[0].text+'\n[P001-L003] '+ident)])(r,fields),undefined);
 assert.equal(prepareDefaultEvidence([{...a,historical_snapshot:true}])(r,fields),undefined);
});

test('preserve explicit duration and distinguish a selected referenced option',()=>{
 const quote='本合同自签章之日起生效。',claim='本合同自签章之日起生效；履行期间以约定服务日期为准。';
 const r={position:'P001-L001',quote,claim};
 assert.equal(prepareDefaultEvidence([receipt('[P001-L001] '+quote)])(r,fields).claim,quote);
 assert.equal(prepareDefaultEvidence([receipt('[P001-L001] '+quote+'\n[P001-L002] 履行期间以约定服务日期为准。')])(r,fields),undefined);
 const ref='不符合本合同第二条约定的检验标准，甲方可解除合同。';
 const row={position:'H-L009',quote:ref,claim:ref};
 const lines='[H-L001] 第二条 检验标准\n[H-L002] 1.检验标准\n[H-L003] □国家标准\n[H-L004] □另行约定\n[H-L005] 2.其他\n[H-L006] 第三条 交付\n[H-L009] '+ref;
 const check=t=>referencedConditions({rows:[row],originalRows:[row],fields,reads:[receipt(t)]});
 assert.match(check(lines)[0].claim,/具体适用标准待确认/u);
 assert.equal(check(lines.replace('□另行','☑另行')).length,0);
});
