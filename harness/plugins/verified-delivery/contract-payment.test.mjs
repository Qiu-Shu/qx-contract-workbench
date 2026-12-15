import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {paymentConflicts,reviewReadNarration} from './contract-payment.mjs';

function read(index, {prefix='',suffix='',quoted,percent='25',same=false,path='合同.txt',version=1,caseId='c',view=null}={}) {
  const quote=quoted || (same?'附件一 同一预付款':'预付款')+'按合同总价'+percent+'%支付。';
  const id=randomUUID(), location='text:'+index;
  const source={case_id:caseId,path,sha256:'a'.repeat(64),version,revision_mode:view,read_id:id,ordinal:index,
    index,page:null,location,start:Array.from(prefix).length,end:Array.from(prefix+quote).length,quote};
  return {case_id:caseId,path,sha256:source.sha256,material_version:version,revision_mode:view,
    chunks:[{read_id:id,ordinal:index,page:null,location,text:prefix+quote+suffix}],
    payment_review:{schema:1,terms:[{item:'预付款',basis:'合同总价',percent,comparison:'fixed',
      explicit_same:same,payer:'',qualifier:'',contract_label:'',source}],conflicts:[]}};
}

test('same-turn pagination preserves original handles and Unicode ranges for both rates',()=>{
  const a=read(4,{prefix:'😀。'}),b=read(5,{percent:'45',same:true,prefix:'第二条 交付前支付预付款。\n'});
  const found=paymentConflicts([b,a,a],'c');
  assert.equal(found.length,1);
  assert.equal(found[0].left.source.read_id,a.chunks[0].read_id);
  assert.equal(found[0].right.source.quote,'附件一 同一预付款按合同总价45%支付。');
  assert.equal(found[0].left.percent,'25');
});

test('a balance deadline preserves only the exact pair confirmed by the same read',()=>{
  function order(gap) {
    const first='预付款按合同总价的60%支付。',last='附件一：同一笔预付款按合同总价的50%支付。';
    const prefix='购销订单（合成）\n买方甲公司，卖方乙公司。合同总价101元。\n';
    const order=read(0,{prefix,quoted:first,percent:'60',suffix:'\n'+gap+'\n'+last});
    const [left]=order.payment_review.terms;
    const start=Array.from(prefix+first+'\n'+gap+'\n').length;
    order.payment_review.terms.push({...left,percent:'50',explicit_same:true,
      source:{...left.source,start,end:start+Array.from(last).length,quote:last}});
    order.payment_review.conflicts=[{left:0,right:1,status:'different_rates_for_same_payment'}];
    return order;
  }
  for(const gap of ['验收后支付余款。','验收后支付尾款。']) {
    const row=order(gap);
    assert.deepEqual(paymentConflicts([row],'c').map(c=>[c.left.percent,c.right.percent]),[['60','50']]);
    const repeat=structuredClone(row);
    repeat.payment_review.terms.pop();
    repeat.payment_review.conflicts=[];
    assert.equal(paymentConflicts([row,repeat],'c').length,1);
  }
  for (const change of [
    r=>r.payment_review.conflicts=[],
    r=>r.payment_review.conflicts[0].left=1,
    r=>r.payment_review.conflicts[0].status='payment_conditions_or_basis_require_review',
    r=>r.payment_review.terms[1].comparison='qualified',
    r=>r.payment_review.terms[1].source.start++,
    r=>r.payment_review.terms[1].basis='设备总价'
  ]) {
    const row=order('验收后支付余款。');change(row);
    assert.deepEqual(paymentConflicts([row],'c'),[]);
  }
  assert.deepEqual(paymentConflicts([order('验收后支付余款。以下另为采购订单乙。')],'c'),[]);
  assert.deepEqual(paymentConflicts([order('验收后支付定金。')],'c'),[]);
});

test('a shared base and different milestones cannot settle whether two payments are independent',()=>{
 const text='总价为人民币120000元。正文交付后七日内支付合同总价的30%。补充约定验收后十日内支付合同总价的45%。';
 const current={...read(0,{quoted:text}),status:'ready',total_chunks:1};
 const equations='120000×30%=36000元，120000×45%=54000元。';
 const verdict='两条属于冲突约定，不是两笔独立款项。';
 const appendix='\n\n【原文摘录】\n【摘录:0123456789ab】';
 const audit=(v,r=current)=>reviewReadNarration(equations+'\n\n'+v+appendix,[r]);
 for(const claim of [verdict,'两项是两笔独立款项。']){
   const result=audit(claim);
   assert.ok(result.startsWith(equations+'\n\n'+claim));
   assert.match(result,/付款关系待核对.*交付.*验收.*完整协议.*履行记录/u);
   assert.ok(result.endsWith(appendix));
   assert.equal(reviewReadNarration(result,[current]),result);
 }
 for(const v of ['不能认定是两笔独立款项。','是否为两笔独立款项？','对方称：不是两笔独立款项。','“'+verdict+'”','> '+verdict,'如果是两笔独立款项，应先核实。'])
   assert.equal(audit(v),equations+'\n\n'+v+appendix);
 for(const r of [{...current,historical_snapshot:true},{...current,status:'partial'},
   {...current,total_chunks:2},{...current,chunks:[{...current.chunks[0],text:text+'以上两笔为分期付款。'}]}])
   assert.equal(audit(verdict,r),equations+'\n\n'+verdict+appendix);
});

test('cross-check explicit same-base equations and derived sums without deciding whether payments stack',()=>{
 const body='总价为人民币120000元。交付后支付合同总价的30%。补充约定验收后支付合同总价的45%。';
 const current={...read(0,{quoted:body}),status:'ready',total_chunks:1};
 const equations='口径一：120000×30%＝36000元。口径二：120,000 × 45% = 54,000元。';
 const bad=equations+'差额＝18000元。若两条分别付款，则合计75000元，占比62.5%。';
 const audit=(answer,source=current)=>reviewReadNarration(answer,[source]);
 const result=audit(bad);
 assert.ok(result.startsWith(bad));
 const bases='冲突：两条款的比例、基数与起算点均不同，因此仍需核对。按30%计算为36000元，按45%计算为54000元，差额为18000元。';
 const aligned=audit(bases);
 assert.ok(aligned.startsWith(bases));
 assert.match(aligned,/材料对照.*30%.*45%.*同一基数.*120000元/u);
 assert.equal(audit(aligned),aligned);
 for(const other of [bases.replace('比例、基数与起算点','比例与起算点'),bases.replace('均不同','是否不同？'),
    bases.replace('45%','40%'),bases.replace('冲突：','对方称：'),'“'+bases+'”','> '+bases,bases.replace('两条款','不能说两条款'),
    bases.replace('冲突：','不能说：'),bases.replace('冲突：','错误示例：')])
  assert.equal(audit(other),other);
 for(const other of [body.replace('合同总价的45%','剩余价款的45%'),body.replace('合同总价的45%','税后合同总价的45%'),
    body+'补充合同总价另行确定。'])
  assert.equal(audit(bases,{...read(0,{quoted:other}),status:'ready',total_chunks:1}),bases);
 assert.equal(audit(bases,{...current,status:'partial'}),bases);
 assert.equal(reviewReadNarration(bases,[current,current]),bases);
 assert.match(result,/算术复核.*90000元.*75%.*不代表/u);
 assert.equal(audit(result),result);
 for(const wrong of [equations+'差额为12000元。',equations+'合计90000元，占比70%。',
    equations+'合计75000元，占比75%。',equations.replace('36000','33000')+'差额18000元。',
    equations+'合计75%即75000元。','30% = 36000 元；45% = 54000 元；差额为 17000 元。',
    '|甲|120000×30%|36000元|\n|乙|120000×45%|54000元|\n|差额|—|17000元|']){
  assert.match(audit(wrong),/算术复核.*36000元.*54000元.*18000元/u);
 }
 const decimal='合同总价为200.80元。支付合同总价的12.5%，另付合同总价的25%。';
 assert.match(audit('200.80×12.5%=25.10元，200.80×25%=50.20元。合计70元。',
    {...read(0,{quoted:decimal}),status:'ready',total_chunks:1}),/75\.30元.*37\.5%/u);
 for(const pass of [equations+'差额18000元。合计90,000元，占比75%。',equations+'分期时合计75%即90000元。',
   bad.replace('120,000','240000'),bad.replace('45%','55%'),bad.replaceAll('元','美元'),
   bad.replace('口径二','\n\n其他合同'),bad.replace('若两条分别付款','另计税费后'),equations+'含税合计100000元。',
   '「'+bad+'」','> '+bad,'\x60\x60\x60\n'+bad+'\n\x60\x60\x60','“'+bad+'”','材料原文载明：'+bad,
   equations+'「合计75000元，占比62.5%」',equations+'合计金额未确定。',
   equations+'第一笔占比30%。',equations+'违约金合计2000元。',equations+'已付合计50000元。',
   equations+'另加10000元，合计100000元。',equations+'据对方主张，两笔合计80000元。']){
  assert.equal(audit(pass),pass,pass);
 }
 for(const source of [{...current,historical_snapshot:true},{...current,status:'partial'},{...current,total_chunks:2},
  {...current,chunks:[{...current.chunks[0],text:body.replace('120000','130000')}]},
  {...current,chunks:[{...current.chunks[0],text:body+'另有合同总价为90000元。'}]},
  {...current,chunks:[{...current.chunks[0],text:body+bad}]}])assert.equal(audit(bad,source),bad);
 assert.equal(reviewReadNarration(bad,[current,{...current,path:'其他合同.txt'}]),bad);
});

test('contract read statistics distinguish source pages, total and returned chunks, including an empty next read',()=>{
  const first={...read(0),status:'ready',total_chunks:1,page_count:null,readArgs:{limit:6}};
  const empty={...first,chunks:[],readArgs:{start:3,limit:6}};
  const original='| 用 `read_case_material` 读取 `合同.txt`（limit=6） | 共1页共4个片段，本次读到1个 | 本材料全文仅1个片段 |';
  const actual=reviewReadNarration(original,[first,empty]);
  assert.doesNotMatch(actual,/共1页|共4个片段/);
  assert.match(actual,/页数未提供/);assert.match(actual,/共1个片段/);assert.match(actual,/本次读到1个/);assert.match(actual,/本材料全文仅1个片段/);
  const returned='使用 read_case_material 读取 合同.txt（start=3），本次返回3个片段。';
  assert.match(reviewReadNarration(returned,[first,empty]),/本次返回0个片段/);
  const mistakenUnit='| 用 `read_case_material` 读取（start=3） | start=3 超出全文65字范围，属于无效续读，不是材料缺失 |';
  assert.doesNotMatch(reviewReadNarration(mistakenUnit,[first,empty]),/超出全文65字范围/);
  const correct='本材料全文仅1个片段，页数未知。';
  assert.equal(reviewReadNarration(correct,[first]),correct);
});

test('read narration respects named materials, quotation boundaries, scoped pages and limited review',()=>{
  const a={...read(0),status:'ready',page_count:null,total_chunks:1,readArgs:{}};
  const b={...read(0,{path:'附件.pdf'}),status:'ready',page_count:5,total_chunks:8,readArgs:{}};
  const quoted='在附件中，原文记载「本材料共1页共4个片段」。是否已经完整审查，仍待核对。';
  assert.equal(reviewReadNarration(quoted,[a,b]),quoted);
  const attachment='合同附件原文载明：本材料共1页共4个片段。';
  assert.equal(reviewReadNarration(attachment,[a,b]),attachment);
  const explicit='用 read_case_material 读取 附件.pdf：共5页共8个片段，本次返回1个片段。';
  assert.equal(reviewReadNarration(explicit,[a,b]),explicit);
  assert.doesNotMatch(reviewReadNarration(explicit.replace('共8','共18'),[a,b]),/共18个片段/);
  const paged={...b,total_chunks:2,readArgs:{page:3}};
  const pageOnly='使用 read_case_material 读取 附件.pdf（page=3），本材料全文共2个片段。';
  assert.doesNotMatch(reviewReadNarration(pageOnly,[paged]),/全文共2个片段/);
  const correctPage='用 read_case_material 读取 附件.pdf（page=3），本页共2个片段，返回1个。';
  assert.equal(reviewReadNarration(correctPage,[paged]),correctPage);
  const partialFile={...b,status:'partial'};
  const incomplete='读取结果：本材料全文共8个片段，当前可用8个片段。';
  const scoped=reviewReadNarration(incomplete,[partialFile]);
  assert(!scoped.includes('全文共8个片段')&&scoped.includes('当前可用8个片段'));
  assert.match(reviewReadNarration(incomplete.replace('可用8','可用18'),[partialFile]),/当前可用8个片段/);
  const partial='我尚未完成全面审查，未读附件二。';
  assert.equal(reviewReadNarration(partial,[a]),partial);
  const denial='我尚未处理任何案件材料或合同内容；目前唯一完成的是确定要使用的审查方法，即 qx-contract-review 合同审查方法；下一步需要确认付款期限。';
  const corrected=reviewReadNarration(denial,[a]);
  assert.doesNotMatch(corrected,/尚未处理任何|唯一完成/);assert.match(corrected,/下一步需要确认付款期限/);
  assert.doesNotMatch(reviewReadNarration('目前唯一完成的是确定审查方法。',[a]),/唯一完成/);
  assert.equal(reviewReadNarration(denial,[{...a,chunks:[]}]),denial);
  assert.equal(reviewReadNarration('> '+denial,[a]),'> '+denial);
  const excerpt='附件摘录「\n'+denial+'\n」。';
  assert.equal(reviewReadNarration(excerpt,[a]),excerpt);
});

test('confirm the quoted amount, currency and unit before comparing a percentage across pages',()=>{
  const declared = (index, literal, currency, value) => {
    const same = index !== 0, percent = same ? '50' : '25';
    const quoted = '合同总价'+literal+'，'+(same ? '同一' : '')+'预付款按合同总价'+percent+'%支付。';
    const payload = read(index, {quoted, percent, same});
    payload.payment_review.terms[0].basis_amount = {literal, currency, value};
    return payload;
  };
  const lhs = declared(0, '2000元', '元', '2000');
  assert.deepEqual(paymentConflicts([lhs, declared(1, '1000元', '元', '1000')], 'c'), []);
  assert.deepEqual(paymentConflicts([read(0), declared(1, '1000元', '元', '1000')], 'c'), []);
  assert.equal(paymentConflicts([lhs, declared(1, '0.2万元', '元', '2000')], 'c').length, 1);
  const usd = declared(0, '0.1万美元', 'USD', '1000');
  assert.equal(paymentConflicts([usd, declared(1, 'USD1,000.00', 'USD', '1000')], 'c').length, 1);
  assert.deepEqual(paymentConflicts([usd, declared(1, '1000欧元', 'EUR', '1000')], 'c'), []);
  assert.deepEqual(paymentConflicts([lhs, declared(1, '2000元', 'CNY', '2000')], 'c'), []);
  assert.deepEqual(paymentConflicts([lhs, declared(1, '1000元', '元', '2000')], 'c'), []);
  const missing = declared(1, '1000元', '元', '1000');
  delete missing.payment_review.terms[0].basis_amount;
  assert.deepEqual(paymentConflicts([lhs, missing], 'c'), []);
});

test('audit cited contract character ranges using the unique exact quote in the identified read chunk',()=>{
  const quote='第二条 交付前支付预付款。';
  const fixture=(text,path='合同.txt')=>{
    const item=read(0,{path});item.chunks[0].text=text;return {...item,status:'ready',total_chunks:1,page_count:null};
  };
  const line='| ② | '+quote+' | 片段0，字符3–16 | 保留约定 |';
  const crlf=fixture('😀甲\r\n'+quote),lf=fixture('😀甲\n'+quote);
  assert.equal(reviewReadNarration(line,[crlf]),line.replace('3–16','4–17'));
  assert.equal(reviewReadNarration(line,[lf]),line);
  const prose='原文「'+quote+'」（片段0，字符 [3, 16)）';
  assert.equal(reviewReadNarration(prose,[crlf]),prose.replace('[3, 16)','[4, 17)'));
  const parenthesized='原文「'+quote+'」（片段0，字符3–16）';
  assert.equal(reviewReadNarration(parenthesized,[crlf]),parenthesized.replace('3–16','4–17'));
  assert.equal(reviewReadNarration(line,[crlf,crlf]),line.replace('3–16','4–17'));
  assert.match(reviewReadNarration(line,[fixture(quote+quote)]),/字符范围待核/);
  assert.match(reviewReadNarration(line,[crlf,fixture('x'+quote,'附件.txt')]),/字符范围待核/);
  const named=line.replace('片段0','合同.txt 片段0');
  assert.equal(reviewReadNarration(named,[crlf,fixture('x'+quote,'附件.txt')]),named.replace('3–16','4–17'));
  const unread=line.replace('片段0','未读附件.docx 片段0');
  assert.match(reviewReadNarration(unread,[crlf]),/未读附件.docx 片段0，字符范围待核/);
  const unbound=line.replace('片段0','合同.txt 版本2，片段0');
  assert.match(reviewReadNarration(unbound,[crlf]),/版本2，片段0，字符范围待核/);
  assert.match(reviewReadNarration(line.replace('支付','扣除'),[crlf]),/扣除预付款。 \| 片段0，字符范围待核/);
  const content='> 本行保留原稿「'+quote+'」（片段0，字符3–16）';
  assert.equal(reviewReadNarration(content,[crlf]),content);
});

test('a different matter, another contract, missing spans, a stale view or altered anchors cannot establish a conflict',()=>{
  const base=read(0);
  const options={percent:'45',same:true};
  const normal=read(1,options);
  for (const candidate of [read(2,options),read(1,{...options,path:'另一个合同.txt'}),
    read(1,{...options,caseId:'外案'}),read(1,{...options,version:2}),read(1,{...options,view:'accepted_view'}),
    read(1,{...options,prefix:'另一个项目。\n'}),read(1,{...options,percent:'25'}),read(1,{...options,same:false})]) {
    assert.deepEqual(paymentConflicts([base,candidate],'c'),[]);
  }
  for (const change of [
    r=>r.payment_review.terms[0].percent='88',
    r=>r.payment_review.terms[0].source.start++,
    r=>r.payment_review.terms[0].source.read_id=randomUUID(),
    r=>r.payment_review.terms[0].comparison='qualified',
    r=>r.payment_review.terms[0].basis='结算价',
    r=>r.payment_review.terms[0].payer='乙方',
    r=>r.payment_review.terms[0].contract_label='另签',
    r=>r.historical_snapshot=true,
    r=>r.payment_review.terms[0].source.index=null
  ]) {
    const candidate=structuredClone(normal);change(candidate);
    assert.deepEqual(paymentConflicts([base,candidate],'c'),[]);
  }
});

