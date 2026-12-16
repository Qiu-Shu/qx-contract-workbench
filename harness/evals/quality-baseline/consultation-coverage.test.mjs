import test from 'node:test';
import assert from 'node:assert/strict';
import {consultationNeeds,provisionKey,reviewConsultation} from '../../desktop/integration/consultation.mjs';

// Minimum retrieval targets, not a score for a model's prose or legal correctness.
const questions=[
  ['什么是婚前财产？','民法典1063'],
  ['领证前财产协议怎么约定？','民法典1065'],
  ['婚后工资属于夫妻共同财产吗？','民法典1062'],
  ['婚前个人债务婚后谁承担？','解释一33'],
  ['夫妻共同债务是怎么认定的？','民法典1064'],
  ['夫妻分别财产约定对债权人有效吗？','民法典1064','民法典1065'],
  ['婚前买房婚后共同还贷怎么办？','解释一78'],
  ['结婚后房产加名各一半吗？','解释二5'],
  ['婚后父母出资买房有哪些注意事项？','解释二8'],
  ['领证前可以互查征信吗？','征信业管理条例18'],
  ['结婚登记前重大疾病需要告知吗？','民法典1053'],
  ['男女两个人结婚之前，类似财产公证那种列表儿，法律上还有啥注意事项？','民法典1062','民法典1063','民法典1064','民法典1065','解释一33'],
  ['违约金如何约定？','民法典585'],
  ['买卖合同的定金能退吗？','民法典587'],
  ['合同中定金有没有上限？','民法典586'],
  ['定金和违约金能同时主张吗？','民法典588'],
  ['定金合同什么时候成立？','民法典586'],
  ['对方不交货能否双倍返还定金？','民法典587'],
  ['合同约定违约金太高怎么办？','民法典585'],
  ['合同违约金与定金怎么选？','民法典588'],
  ['收了定金不履行合同如何处理？','民法典587'],
  ['公司可以约定两次试用期吗？','劳动合同法19'],
  ['试用期工资怎么算？','劳动合同法20'],
  ['劳动合同中试用期能有多久？','劳动合同法19'],
  ['只签试用期合同可以吗？','劳动合同法19'],
  ['试用期薪酬可以低于最低工资吗？','劳动合同法20'],
  ['入职后多久要签书面劳动合同？','劳动合同法10'],
  ['没签劳动合同能要双倍工资吗？','劳动合同法10','劳动合同法82'],
  ['公司未签书面劳动合同要赔二倍工资吗？','劳动合同法82'],
  ['劳动合同试用期有哪些限制？','劳动合同法19'],
  ['试用期可以不给工资吗？','劳动合同法20'],
  ['民间借贷的利率上限是多少？','民间借贷规定25'],
  ['自然人借款没约定利息如何处理？','民法典680'],
  ['朋友借钱给我，未约定利息怎么算？','民法典680'],
  ['个人借款合同何时成立？','民法典679'],
  ['民间借贷约定高额利息有效吗？','民间借贷规定25'],
  ['自然人之间借款的利息约定不明怎么办？','民法典680'],
  ['民间借贷利率能超过四倍吗？','民间借贷规定25'],
  ['自然人之间借钱何时成立合同？','民法典679'],
  ['借条没写利息怎么办？','民法典680'],
  ['民间借贷利息有上限吗？','民间借贷规定25'],
  ['什么是保证合同？','民法典681'],
  ['一般保证人什么时候可以拒绝承担责任？','民法典687'],
  ['保证合同怎么签字？','民法典685','民法典687'],
  ['保证期间一般多久？','民法典692'],
  ['连带责任保证怎么规定？','民法典688'],
  ['没有约定保证方式怎么办？','民法典686'],
  ['签保证合同有哪些注意事项？','民法典685','民法典687'],
  ['保证方式约定不明按哪一种处理？','民法典686'],
  ['一般保证有哪些法定例外？','民法典687'],
  ['保证期间约定不明怎么办？','民法典692'],
  ['法定继承顺序是什么？','民法典1127'],
  ['遗产如何在同一顺序继承人中分配？','民法典1130'],
  ['代位继承有哪些条件？','民法典1128'],
  ['自书遗嘱需要签字吗？','民法典1134'],
  ['打印遗嘱需要见证人吗？','民法典1136'],
  ['代书遗嘱怎么写？','民法典1135'],
  ['第一顺序继承人包括谁？','民法典1127'],
  ['兄弟姐妹是第几顺序继承人？','民法典1127'],
  ['法定继承份额如何分？','民法典1130'],
];
for(const [question,...expected] of questions)test('核对检索范围 · '+question,()=>{
  const result=consultationNeeds(question);
  for(const key of expected)assert.ok(result.some(item=>item.key===key),key);
  assert.equal(new Set(result.map(i=>i.key)).size,result.length);
});
test('match a precise authority and article, never a similar title, tampered citation or wrong book',()=>{
 assert.equal(provisionKey('最高人民法院关于适用《中华人民共和国民法典》婚姻家庭编的解释（一）','第三十三条'),'解释一33');
 assert.equal(provisionKey('中华人民共和国民法典','第一千零六十四条'),'民法典1064');
 for(const title of ['其他法律','民法典解读','民法典（草案）','合同'])assert.equal(provisionKey(title,'第1064条'),undefined);
 assert.equal(provisionKey('民法典','第1064条之一'),undefined);
 assert.deepEqual(consultationNeeds('婚前财产公证要带什么？').map(i=>i.key),['民法典1063']);
 assert.deepEqual(consultationNeeds('劳动合同能约定违约金吗？').map(i=>i.key),['劳动合同法25']);
 assert.deepEqual(consultationNeeds('整理婚礼场地清单'),[]);
});
test('draft-only gaps and risky claims are visible, not claims from a quotation or counterexample',()=>{
 const question='结婚前需要注意什么？';
 const review=t=>reviewConsultation(question,t,new Set(['民法典1065']));
 assert.match(review('只有相对人知道该约定的，才以该方个人财产清偿。'),/1064条/);
 assert.match(review('双方可以互查征信报告。'),/本人|书面同意/);
 assert.match(review('婚前个人债务一律由对方举证。'),/债权人|举证/);
 assert.match(review('房产加名一定各占一半。'),/登记|加名/);
 assert.match(review('婚前财产协议必须公证。'),/公证/);
 assert.match(reviewConsultation('一般保证有何例外？','债务人举证证明财产不足。',new Set(['民法典687'])),/债权人/);
 assert.equal(reviewConsultation('什么是婚前财产？','“婚前协议必须公证”是误区。',new Set(['民法典1063'])),'');
 assert.equal(reviewConsultation('什么是婚前财产？','建议各自保管付款凭证。',new Set(['民法典1063'])),'');
 assert.equal(reviewConsultation('操作说明','建议备份。',new Set()),'');
});
