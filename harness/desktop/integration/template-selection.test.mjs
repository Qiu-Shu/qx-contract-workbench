import {test} from 'node:test';
import {answeredDraftClarification,stageQuestion,paymentQuestion} from './template-selection.mjs';

test('only an actual answer and an instruction to continue the requested draft resume this task',()=>{
  const stage='确认了，以前只是打电话咨询过，没有立案，也没有裁决。现在要第一次正式提出请求，就按材料里的金额和约定的机构办。';
  const paid='刚核对了银行流水，裁决后只收到6000元，其他再没付过。请只追剩下的本金，把 Word 出好。';
  assert.equal(answeredDraftClarification(stageQuestion,stage),true);
  assert.equal(answeredDraftClarification(paymentQuestion,paid),true);
  assert.equal(answeredDraftClarification(stageQuestion,paid),false);
  assert.equal(answeredDraftClarification(paymentQuestion,'可能收了6000元，先做一个Word。'),false);
  assert.equal(answeredDraftClarification(paymentQuestion,'核对了，实收6000元。'),false);
  for(const change of ['先别出稿，帮我查法。','同时请分析仲裁时效。','另外写一份授权委托书。','换个问题，帮我做证据目录。']){
    assert.equal(answeredDraftClarification(stageQuestion,stage+change),false);
  }
});
import assert from 'node:assert/strict';
import {assertTemplateSelection, isBlockedTemplateFallback, fieldChecklistRequested} from './template-selection.mjs';
import {bindContractTerms} from './template-selection.mjs';

test('contract roles, access and return start bind to explicit statements in the current matter',()=>{
  const fields=['甲方名称','乙方名称','甲方签署人','乙方签署人','甲方签署日期','乙方签署日期','获准接收人','退出办理期限','一般保密期间'];
  const data={'甲方名称':'青竹公司（总经理 李林）','乙方名称':'新禾公司（执行董事 陈华）','获准接收人':'新禾已要求承担义务的会计师',
    '退出办理期限':'七个工作日','一般保密期间':'三年（自每次披露之日起算）'};
  const source=['青竹公司向新禾公司披露资料。青竹联系地址为东街1号，由总经理李林签署。新禾联系地址为西街1号，由执行董事陈华签署。获准接触的只有新禾项目组及其已承担同等义务的会计师。新禾退出磋商后须在七个工作日内退还或销毁资料。一般资料自披露之日起保密三年。双方约定各自在实际签署时手填当日日期。'];
  const bound=bindContractTerms(data,source,'',fields);
  assert.equal(bound['甲方名称'],'青竹公司');
  assert.equal(bound['甲方签署人'],'总经理李林');
  assert.equal(bound['乙方签署人'],'执行董事陈华');
  assert.equal(bound['乙方名称'],'新禾公司');
  assert.match(bound['获准接收人'],/已承担同等义务/u);
  assert.equal(bound['退出办理期限'],'新禾退出磋商后七个工作日内');
  assert.equal(bound['一般保密期间'],data['一般保密期间']);
  assert.match(bound['甲方签署日期'],/＿年.*＿月.*＿日/u);
  assert.equal(bound['甲方签署日期'],bound['乙方签署日期']);
  assert.deepEqual(bindContractTerms(bound,source,'',fields),bound);
  assert.equal(data['甲方签署人'],undefined);
  assert.throws(()=>bindContractTerms({...data,'甲方签署人':'陈华'},source,'',fields),/签署人/u);
  const ambiguous=['青竹公司与新禾公司。青竹联系地址在东街，可能由总经理李林签署。双方待定。'];
  assert.equal(bindContractTerms({'甲方名称':'青竹公司','乙方名称':'新禾公司'},ambiguous,'',fields)['甲方签署人'],undefined);
  assert.equal(bindContractTerms(data,source,'',['项目名称']),data);
  assert.equal(bindContractTerms(data,[],'',fields),data);
});

test('a requested field checklist can record unknowns while legal and mixed assignments stay open',()=>{
 const form={kind:'practice',name:'现场资料与屋顶使用核查表'};
 assert.equal(fieldChecklistRequested(form,'请整理本项目已查清与待核事项，让法务到现场逐项核对、补记并签字。'),true);
 assert.equal(fieldChecklistRequested(form,'现场核对并签字，也请分析施工是否合法。'),false);
 assert.equal(fieldChecklistRequested(form,'参考本所先例，让法务到现场逐项核对、补记并签字。'),false);
 assert.equal(fieldChecklistRequested(form,'用我们所上传的表，让法务到现场逐项核对、补记并签字。'),false);
 assert.equal(fieldChecklistRequested(form,'项目怎么处理？'),false);
 assert.equal(fieldChecklistRequested({kind:'practice',name:'强制执行申请书'},'在现场逐项核对并签字。'),false);
});

test('an unverified procedural stage is not established by model-authored requests', () => {
  const file = ['双方有书面仲裁条款。前办人员尚未确认是否已经受理。'];
  const proposed = {'具体请求':'我方以申请人身份首次请求支付尾款'};
  assert.throws(() => assertTemplateSelection('proc-arbitration-claim',file,'帮我把眼下该交的文件写好。',proposed),/问律师/u);
  assert.doesNotThrow(() => assertTemplateSelection('proc-arbitration-claim',file,'从未立案，现在第一次正式提出请求。',proposed));
  assert.doesNotThrow(() => assertTemplateSelection('proc-arbitration-claim',file,'我们从未向仲裁委员会正式提出仲裁。',proposed));
  assert.doesNotThrow(() => assertTemplateSelection('proc-arbitration-claim',[...file,'另经核实，目前仅咨询，尚未申请仲裁。'],'请继续。',proposed));
  assert.throws(() => assertTemplateSelection('proc-arbitration-claim',file,'听说已经受理。',proposed),/问律师/u);
  assert.throws(() => assertTemplateSelection('proc-arbitration-claim',file,'仲裁庭已组成，我们是被申请人。',proposed),e=>/改选/u.test(e.message)&&!/请先问律师/u.test(e.message));
  assert.doesNotThrow(() => assertTemplateSelection('proc-arbitration-defence',file,'仲裁庭已组成，我们是被申请人。'));
  assert.doesNotThrow(() => assertTemplateSelection('proc-arbitral-award-enforcement',
    [...file,'另附本案生效文书：委员会已作出本案仲裁裁决。'],'请向法院追款。'));
});

test('unreconciled money blocks enforcement even with a principal, a formula, or a prior installment', () => {
  const file=['裁决主文载明货款75,000元。以前到账1000元。另有一笔回款金额未核实。'];
  const id='proc-arbitral-award-enforcement';
  for (const balance of ['应执行75,000元，已付默认为零','本金75000元减去实际还款，回款待核']) {
    assert.throws(() => assertTemplateSelection(id,file,'追剩余本金。',{'执行余额与计算':balance}),/实际已付多少/u);
  }
  assert.throws(() => assertTemplateSelection(id,file,'已收2万元，还有一笔回款金额未核对。'),/实际已付多少/u);
  assert.throws(() => assertTemplateSelection(id,file,'可能只付过2万元。'),/实际已付多少/u);
  assert.doesNotThrow(() => assertTemplateSelection(id,file,'经核对，累计实收2万元，再无其他还款。',{'执行余额与计算':'本金75,000元减20,000元，余额55,000元'}));
  assert.throws(() => assertTemplateSelection(id,file,'目前确认总计收到人民币2万元。',{'执行余额与计算':'本金75000元减还款金额待补'}),/待核扣项/u);
  assert.doesNotThrow(() => assertTemplateSelection(id,[...file,'最新双方核对：截至今日累计已付20,000元。'],'请用双方核对的金额。',{'执行余额与计算':'共计55,000元'}));
});

test('an unrelated note or another registered document can still be prepared', () => {
  assert.doesNotThrow(() => assertTemplateSelection('contract-pe-confidentiality',['审批进展待确认。'],'先约定资料保密。'));
  assert.doesNotThrow(() => assertTemplateSelection('app-judgment-enforcement',['财产线索不详。'],'本金账已核清。'));
  assert.equal(isBlockedTemplateFallback({filename:'仲裁申请-文字版.docx'},'proc-arbitration-claim'),true);
  assert.equal(isBlockedTemplateFallback({filename:'通用草稿.docx'},'proc-arbitration-claim'),true);
  assert.equal(isBlockedTemplateFallback({filename:'仲裁案件授权委托书.docx'},'proc-arbitration-claim'),false);
  assert.equal(isBlockedTemplateFallback({template_id:'dd-financial-schedules'},'proc-arbitral-award-enforcement'),false);
});

test('arbitration claim distinguishes a listed exhibit from dispatch, receipt and payment',()=>{
  const file=['委托人要求对方支付余款，承担案件处理费。现有催款函、货物签收单和回款明细。'];
  const check=(source,data,reply='请按该委托制作')=>assertTemplateSelection('proc-arbitration-claim',[...file,...source],reply,data);
  assert.throws(()=>check([],{'履行与争议经过':'申请人曾向被申请人催款。','具体请求':'承担本案仲裁费用（含案件处理费）。','证据及证明事项':'催款函——证明已催告；签收单证明交交付。'}),e=>/催告/u.test(e.message)&&/案件处理费/u.test(e.message)&&/交交付/u.test(e.message));
  assert.throws(()=>check([],{'证据及证明事项':'回款明细——证明已付款项及余额。'}),/回款/u);
  assert.doesNotThrow(()=>check([],{'履行与争议经过':'卷中列有催款函，寄送和签收待核。','具体请求':'承担案件处理费。','证据及证明事项':'回款明细用于核对价款余额。'}));
  assert.doesNotThrow(()=>check(['申请人已向被申请人寄出催款函，是否签收待核。'],{'履行与争议经过':'申请人曾向被申请人催款。'}));
  assert.throws(()=>check(['申请人已寄出催款函，但尚未收到签收确认。'],{'履行与争议经过':'被申请人已签收催款函。'}),/签收/u);
  assert.throws(()=>check(['我方收到对方发来的催款函。'],{'履行与争议经过':'我方已向对方发出催款函。'}),/催告/u);
  assert.throws(()=>check(['我方已签收催款函。无法确认被申请人已签收催款函。'],{'履行与争议经过':'被申请人已签收催款函。'}),/签收/u);
  assert.doesNotThrow(()=>check(['催款函签收回执载明被申请人已签收该函。对方已支付部分货款。'],{'履行与争议经过':'被申请人已签收催款函。','证据及证明事项':'回款明细证明已付款项。'}));
  assert.doesNotThrow(()=>check([],{'具体请求':'请求对方承担全部仲裁费用。'},'另确认：请主张由对方承担全部仲裁费用。'));
  assert.throws(()=>check(['对方要求我方承担全部仲裁费用。'],{'具体请求':'请求对方承担仲裁费用。'}),/案件处理费/u);
  assert.throws(()=>assertTemplateSelection('proc-arbitration-claim',['委托人要求对方承担案件处理费，不请求其他仲裁费用。'],'请出稿',{'具体请求':'承担本案仲裁费用。'}),/案件处理费/u);
  assert.doesNotThrow(()=>check([],{'具体请求':'承担案件处理费，不请求其他仲裁费用。'}));
});
