import test from 'node:test';
import assert from 'node:assert/strict';
import {prioritizeContractRows} from './contract-priority.mjs';

const fields={group:'key',claim:'value',quote:'quote',location:'paragraph_id'};
function row(key,value,location){
 return Object.freeze({key,value,paragraph_id:location,quote:value.slice(0,15)});
}
function picked(data,limit=3){return prioritizeContractRows(data,fields,limit);}

test('filled consideration and a separate secured transfer take precedence over repeating a price breakdown',()=>{
 const data=[
  row('price_1','月服务费为人民币6,000元，包含管理费、维护费和人工费。','A'),
  row('price_2','包含管理费、维护费和人工费。','B'),
  row('price_3','服务费在服务期内不得上调。','C'),
  row('price_4','委托人须于签约当日向受托人支付人民币3,000元履约保证金，受托人已确认收讫。','D')
 ];
 const result=picked(data);
 assert.deepEqual(new Set(result),new Set([data[0],data[2],data[3]]));
 assert.deepEqual(data.map(r=>r.paragraph_id),['A','B','C','D']);
});

test('a conditional extension right changes the term, a signature date by itself does not',()=>{
 const data=[
  row('term_1','服务期由2030年2月1日开始，至2031年1月31日届满。','A'),
  row('term_2','本合同于2030年1月15日由双方签订。','B'),
  row('term_3','试用期由2030年2月1日开始，至2月7日届满。','C'),
  row('term_4','首期服务期限届满时，委托方有权按原条件续订一年。','D')
 ];
 assert.deepEqual(new Set(picked(data)),new Set([data[0],data[2],data[3]]));
});

test('an unselected payment menu yields to an operative settlement sequence, with its source intact',()=>{
 const data=[
  row('payment_1','可选电汇、票据或另行协商，付款方式栏尚未勾选。','A'),
  row('payment_2','甲方分两期支付服务费：签约后付六成，验收后付四成。','B'),
  row('payment_3','所有款项应汇入受托人的专用账户，不得向个人付款。','C'),
  row('payment_4','承运人每次收款均须出具凭证；委托人付清尾款后，承运人须交付最终结清证明。','D')
 ];
 assert.deepEqual(new Set(picked(data)),new Set(data.slice(1)));
});

test('mentioning a deposit or renewal as unselected does not displace an actual right',()=>{
 const data=[
  row('term_a','试运行自交付之日起持续三个月。','A'),
  row('term_b','本协议经双方签章后生效。','B'),
  row('term_c','软件许可失效时，本协议提前到期。','C'),
  row('term_d','押金、续租、延长服务期均为未勾选的备选项。','D')
 ];
 assert.deepEqual(new Set(picked(data)),new Set(data.slice(0,3)));
});

test('remedies with distinct triggers compete as distinct mechanisms even when phrased alike',()=>{
 const data=[
  row('termination_1','因承运人严重迟延交货，委托方有权书面通知解除合同。','A'),
  row('termination_2','因承运人丢失交付物，委托方有权书面通知解除合同。','B'),
  row('termination_3','因委托方拖欠运费，承运人有权书面通知解除合同。','C'),
  row('termination_4','双方解约后，应在归档表登记办理日期。','D')
 ];
 assert.deepEqual(new Set(picked(data)),new Set(data.slice(0,3)));
});

test('limits apply per supplied category, do not rewrite claims and leave in-budget drafts alone',()=>{
 const other=row('payment_in_other_group','需按首期付款安排。','Z');
 const data=[row('price_one','价格1。','A'),other,row('price_two','价格2。','B')];
 assert.strictEqual(picked(data,3),data);
 assert.strictEqual(picked(data,0),data);
 const result=picked(data,1);
 assert.deepEqual(result,[data[0],other]);
});

test('distinct user categories keep separate limits even where the same duration rules apply',()=>{
 const data=[row('生效_a','生效日由签章确定。','A'),row('期限_b','自签日起算。','B')];
 assert.strictEqual(picked(data,1),data);
});

test('orders an oversubscribed group by priority, keeping equal ranks and other categories in order',()=>{
 const data=[row('price_a','合同封面列有费用项目。','A'),row('other_a','第一项。','E'),
  row('price_b','附录包含收费项目。','B'),row('other_b','第二项。','F'),
  row('price_c','合同为固定包干价900元。','C'),row('price_d','约定安装价300元。','D')];
 assert.deepEqual(picked(data),[data[4],data[1],data[5],data[3],data[0]]);
});

test('a complete due date and recipient outrank the duplicate unqualified obligation, even if the duplicate is first',()=>{
 const data=[row('payment_a','承租人须向出租人支付服务费。','A'),
  row('payment_b','委托人承担转账费用。','B'),
  row('payment_c','逾期后仍须出具付款凭证。','C'),
  row('payment_d','每月3日为付款日；承租人须向出租人支付服务费。','D')];
 assert.ok(!picked(data).includes(data[0]));
 assert.ok(picked(data).includes(data[3]));
});

test('different rates, a different beneficiary or a conditional statement are not duplicates',()=>{
 const data=[row('payment_a','甲方支付1.50元。','A'),row('payment_b','甲方支付150元。','B'),
  row('payment_c','乙方支付150元。','C'),row('payment_d','付款方式栏空白。','D')];
 assert.deepEqual(new Set(picked(data)),new Set(data.slice(0,3)));
 const rule=row('payment_rule','委托方须向服务商付款。','E');
 const qualified=row('payment_variant','如发生迟延，委托方须向服务商付款；但发生不可抗力时免除。','F');
 const choice=row('payment_menu','付款选项尚未勾选。','G');
 assert.deepEqual(new Set(picked([rule,qualified,choice],2)),new Set([rule,qualified]));
 const rates=['基础费率为-1.5%。','基础费率为1.5%。','基础费率为15%。','基础费率为1.5%。'];
 const quotes=rates.map((s,i)=>row('price_'+i,s,String(i)));
 assert.deepEqual(picked(quotes),quotes.slice(0,3));
});

test('the option flag of an ancillary term does not erase a fixed service period',()=>{
 const data=[row('term_a','服务协议于2024年1月1日订立。','A'),
  row('term_b','免付使用费的期限由4月1日开始，4月5日届满；免付期间的杂费适用项目尚未勾选。','B')];
 assert.deepEqual(picked(data,1),[data[1]]);
});

test('a per-day blank remedy has no fixed rate, unlike a stated multiple or a free repair remedy',()=>{
 const data=[
  row('breach_a','因经营方迟延交付，每逾期一天向客户赔偿【空白】元。','A'),
  row('breach_b','经营方供应的器材属于假冒产品的，经营方应按器材价款的叁倍赔偿。','B'),
  row('breach_c','器材质量不符合合同约定的，客户有权要求无偿更换；因此逾期交付由经营方承担责任。','C')
 ];
 assert.deepEqual(new Set(picked(data,2)),new Set(data.slice(1)));
});

test('a post-termination settlement is not a default that creates a termination right',()=>{
 const data=[
  row('termination_a','协议如提前终止，买方须于终止当日清缴尚未付的所有款项。','A'),
  row('termination_b','如买方未付价款且经催告仍不支付，卖方可解除合同。','B'),
 ];
 assert.deepEqual(picked(data,1),[data[1]]);
});

test('notice and evidence needed for an exemption and cumulative remedies are substantive effects',()=>{
 const info=row('breach_a','供货方违反约定应承担相应责任。','A');
 const exemption=row('breach_b','因运输中断经核实可部分免除责任，但应及时通知并提供书面证明。','B');
 assert.deepEqual(picked([info,exemption],1),[exemption]);
 const rate=row('breach_c','因缺少装箱单，供货方每日应支付100元违约金。','C');
 const defaultRemedies=row('breach_d','供货方严重违约的，采购方可以解除合同并收取合同价10%的违约金。','D');
 assert.deepEqual(picked([rate,defaultRemedies],1),[defaultRemedies]);
});
