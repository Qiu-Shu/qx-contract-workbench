import assert from 'node:assert/strict';
import test from 'node:test';
import {assertDraftSourceFields as check,completeDraftCredit,assertCaseRecordDraft} from './draft-source-fields.mjs';

test('a drafting date, a lease term and the clock do not establish contradictory case records',()=>{
 const source=['租约至2035年6月。编制人温乔，日期2031年12月5日。檩条图纸尚待工程师复核。'];
 const conflict='材料信息与联系单所载日期存在不一致之处，以现场核对为准。';
 const run=(text,docs=source,reply='下周现场核对。')=>check({'项目名称':text},docs,reply);
 assert.throws(()=>run(conflict),/日期/u);
 assert.throws(()=>run(conflict,source,'系统时钟为2026年12月3日。'),/日期/u);
 assert.throws(()=>run('踏勘日期存在冲突。',['现场联系单载明踏勘日期2031年12月5日。','总工回函记载编制日期2031年12月6日。']),/日期/u);
 assert.throws(()=>run(conflict,['联系单原件记载编制日期2031年12月5日。','联系单副本记载编制日期2031年12月05日。']),/日期/u);
 assert.throws(()=>run(conflict,['联系单记载编制日期2031年12月5日。','工程报告记载编制日期2031年12月8日。']),/日期/u);
 assert.doesNotThrow(()=>run(conflict,['联系单原件记载编制日期2031年12月5日。','联系单副本记载编制日期2031年12月8日。']));
 assert.doesNotThrow(()=>run('联系单记有编制日，现场核对不同记录所载日期是否一致。'));
 assert.doesNotThrow(()=>run('如发现日期不一致，记录各版本和来源。'));
 assert.doesNotThrow(()=>run('材料未记载日期矛盾。'));
 assert.doesNotThrow(()=>run('现场联系单与总工回函所载踏勘日期存在冲突。',['现场联系单载明踏勘日期2031年12月5日。','总工回函记载踏勘日期2031年12月6日。']));
});

test('a working or unseen drawing cannot settle a title boundary',()=>{
 const draw={'园区及屋顶产权':'产权边界以图纸标注为准，现场拍照对应位置。'};
 const checkSource=rows=>check(draw,rows,'整理本案现场工作稿。');
 assert.throws(()=>checkSource(['现有檩条图纸尚待工程师复核。']),/权属/u);
 assert.throws(()=>checkSource(['尚未取得产权证附图；施工图仅标注屋面。']),/权属/u);
 assert.doesNotThrow(()=>check({'说明':'带权证原件及证附图与现场界址交叉核对，将差异列为待核。'},[], ''));
 assert.doesNotThrow(()=>check({'说明':'产权边界能否以图纸标注为准，应核对登记原件。'},[], ''));
 assert.doesNotThrow(()=>check({'说明':'产权边界不能以施工图为准。'},[], ''));
 assert.doesNotThrow(()=>check({'说明':'不应仅凭施工图确定产权界址。'},[], ''));
 assert.doesNotThrow(()=>check({'说明':'产权边界以已经核实的不动产登记附图为准。'},['已核对不动产登记附图，图中明确标注本项目界址。'],''));
 assert.doesNotThrow(()=>check({'说明':'产权边界以已查验的证附图为准。'},['权属登记附图已查验。'],''));
 assert.throws(()=>check({'说明':'产权边界以施工图为准。'},['已核对不动产登记附图，图中明确标注本项目界址。'],''),/权属/u);
});

test('the area proposed by the owner supplies neither the land record nor an on-site measurement',()=>{
 const source=['业主称三号厂房屋面归其所有，已出示编号CW-17的不动产权证，拟开放东侧2400平方米。'];
 const draft=value=>({'现场记录及补件':value});
 const checkArea=(s,rows=source)=>check(draft(s),rows,'请带到现场填写。');
 for(const line of ['与证载2400平方米的差异：＿＿＿＿','实测面积为2400㎡。','暂列待办：核对证载2400平方米与实测值的差异']){
   assert.throws(()=>checkArea(line),/面积/u);
 }
 for(const line of ['核对证载面积是否与拟开放2400平方米一致。','现场核对证载面积是否为2400平方米。','屋面东侧2400平方米是否落在证载范围之内。','实测面积：____；证载面积：____；拟开放面积0.24公顷。']){
   assert.doesNotThrow(()=>checkArea(line));
 }
 assert.doesNotThrow(()=>checkArea('与证载2,400平方米的差异。',[...source,'权证载明面积为0.24公顷。']));
 assert.doesNotThrow(()=>checkArea('现场实测面积为2400平方米。',[...source,'现场测得屋面面积为3.6亩。']));
 assert.doesNotThrow(()=>checkArea('现场实测面积为2400平方米。',[...source,'现场测得屋面面积为两千四百平方米。']));
 assert.doesNotThrow(()=>checkArea('现场实测面积为两千四百平方米。',[...source,'现场测得屋面面积为零点二四公顷。']));
 assert.doesNotThrow(()=>checkArea('业主拟开放面积为2400平方米，并非证载2400平方米。'));
 assert.throws(()=>checkArea('证载两千四百平方米。'),/面积/u);
 assert.throws(()=>checkArea('实测面积2400平方米。',[...source,'预计实测面积2400平方米。']),/面积/u);
 assert.throws(()=>checkArea('证载2400平方米。',[...source,'证载面积2400平方英尺。']),/面积/u);
 assert.throws(()=>checkArea('证载2400平方米。',[...source,'权证的登记面积是否为2400平方米尚待核查。']),/面积/u);
 assert.throws(()=>checkArea('证载面积2400平方米。',[...source,'权证记载面积为1800平方米，现场实测2400平方米。']),/面积/u);
});

test('continuing one case-record draft cannot establish new statutory authority or invent an acceptance report',()=>{
 const source=['双方在协议第18条约定提交仲裁。8月11日验收。现有合同、签收单、回款明细和催款函。'];
 const checkDraft=data=>assertCaseRecordDraft(data,source,'按约定的机构和材料出稿。',['委托人基础登记.txt']);
 assert.throws(()=>checkDraft({'事实与理由':'依据《中华人民共和国民法典》第五百七十七条关于违约的规定，应承担仲裁费。'}),/法条/u);
 assert.throws(()=>checkDraft({'证据及证明事项':'3．验收记录（8月11日）：证明验收事实。'}),/验收/u);
 assert.throws(()=>checkDraft({'金额计算':'系据本案所附合同、签收单及回款明细记载的欠款。'}),/登记/u);
 assert.doesNotThrow(()=>checkDraft({'理由':'依双方《管件协议》第18条约定申请仲裁，具体法律依据待核。',
   '证据':'据登记记载，8月11日验收；验收凭证待调取。登记列有合同、签收单、回款明细和催款函。'}));
 assert.doesNotThrow(()=>assertCaseRecordDraft({'证据':'验收记录及合同；据本案所附合同记载。'},source,'',['合同.pdf','验收记录.pdf']));
});

test('checking a bank statement does not put it in the filing attachments',()=>{
 const data={'申请附件':'裁决书、送达凭证、银行流水（收款明细）'};
 const sources=['附件含裁决书、送达凭证。'];
 assert.throws(()=>check(data,sources,'已核对银行流水，实际收到6000元。'),/附件/u);
 assert.doesNotThrow(()=>check({'申请附件':'裁决书、送达凭证。银行流水待补。'},sources,'已核对银行流水。'));
 assert.doesNotThrow(()=>check(data,[...sources,'附件另有银行流水。'],''));
 assert.doesNotThrow(()=>check(data,sources,'银行流水也附上。'));
 assert.doesNotThrow(()=>check(data,sources,'',['本案银行流水.pdf']));
});

test('a payment after the award can precede expiry of its performance period',()=>{
 const file=['裁决履行期限已经届满。本案财务记载裁决后曾付款。'];
 const reply='裁决后累计付了6000元。';
 const data={'送达及程序情况':'履行期限届满后，被执行人仅于裁决后付款6000元。'};
 assert.throws(()=>check(data,file,reply),/付款时间/u);
 assert.doesNotThrow(()=>check({'送达及程序情况':'履行期限已经届满。裁决后支付6000元。'},file,reply));
 assert.doesNotThrow(()=>check(data,file,'已确认履行期限届满后支付6000元。'));
});

test('a named signer and signed instructions do not establish a completed corporate seal',()=>{
 const data={'撤回原因及意思表示':'申请人经公司法定代表人陈岚签字并加盖公章确认，自愿撤回。'};
 const source=['法定代表人陈岚代表公司签署盖章，拟提交日期为2031年12月5日。'];
 assert.throws(()=>check(data,source,'请按已经签过的意见办理。'),/公章/u);
 assert.doesNotThrow(()=>check(data,source,'撤回意见原件已加盖公司公章。'));
 assert.doesNotThrow(()=>check({'签署人':'公司（盖章），法定代表人（签字）','撤回原因及意思表示':'根据签署的意见自愿撤回。'},source,''));
});

test('an on-site record distinguishes absent copies from events and unnamed managers from a named firm',()=>{
 const sources=['业主出示了编号X-01的权证。'];
 const facts={'园区及屋顶产权':'仅出示，未取得复印件。待核：清河物业或园区管理主体对屋面是否主张权利。'};
 assert.throws(()=>check(facts,sources,''),e=>e.message.includes('物业')&&e.message.includes('复印件'));
 assert.doesNotThrow(()=>check({'园区及屋顶产权':'已出示权证，卷内未见复印件。待核物业服务人或园区管理主体（如有）的意见。'},sources,''));
 assert.doesNotThrow(()=>check(facts,[...sources,'清河物业为管理方。现场未取得复印件。'],''));
});

test('arbitration draft omits unsupported denials and preserves known signing identity without signing',()=>{
  const file=['委托人要求支付28,600元。经办底稿的日期为2031年12月5日，由法定代表人曹琳签章。转接备注：客户曾与机构联系，程序进度未登记。'];
  const lawyer='以前只是打电话咨询过，没有立案，也没有裁决。现在要第一次正式提出请求。';
  const draft={'履行与争议经过':'双方未就争议达成和解，亦无其他仲裁或司法程序。','我方身份及送达信息':'申请人蒲棠管件有限公司，法定代表人姓名待补。'};
  assert.throws(()=>check(draft,file,lawyer),e=>['和解','其他仲裁程序','其他司法程序','曹琳','无需向律师追问'].every(s=>e.message.includes(s)));
  const corrected={'履行与争议经过':'此前曾向机构咨询，现拟正式申请仲裁。','我方身份及送达信息':'申请人蒲棠管件有限公司。底稿载明拟签章人为法定代表人曹琳。'};
  assert.doesNotThrow(()=>check(corrected,file,lawyer));
  assert.throws(()=>check({...corrected,提交日期:'2031年12月5日'},file,lawyer),/底稿日期/);
  assert.doesNotThrow(()=>check({...corrected,提交日期:'2031年12月5日'},file,lawyer+'拟提交日期为2031年12月5日。'));
  assert.doesNotThrow(()=>check({'履行与争议经过':'双方未达成和解，亦无其他仲裁或司法程序。'},['此前没有和解，亦无其他仲裁及诉讼。'],''));
});

test('qualified unknowns, other parties and a confirmation number do not become common admissions',()=>{
  assert.doesNotThrow(()=>check({'申请人信息':'按案卷仅知公司名称。','说明':'材料未记载是否达成和解，待核。'},['被申请人经核实，由法定代表人林禾签章。'],''));
  const original=['原件载有结清确认函编号BYY-603及到账回单。'];
  const joint={'撤回原因':'双方已出具结清确认函（编号BYY-603）。'};
  assert.throws(()=>check(joint,original,''),/确认函/);
  assert.doesNotThrow(()=>check({'撤回原因':'结清确认函编号BYY-603。'},original,''));
  assert.doesNotThrow(()=>check(joint,original,'确认函由双方共同出具。'));
  assert.throws(()=>check(joint,original,'双方签署结清确认函。'),/确认函/);
  assert.throws(()=>check({'说明':'双方未达成和解。'},['材料未记载是否和解。'],''),/和解/);
});

test('existing combined credit gains only the unique date attached to that same preparer',()=>{
  const field='编制人及日期',source=['踏勘拟在2034年9月1日举行。编制人林青，日期2034年8月16日。'];
  assert.equal(completeDraftCredit({[field]:'林青'},source,'')[field],'林青　2034年8月16日');
  const full={[field]:'林青　2034年8月16日'};
  assert.equal(completeDraftCredit(full,source,''),full);
  const other={[field]:'罗港'};
  assert.equal(completeDraftCredit(other,source,''),other);
  const one={[field]:'林青'};
  assert.equal(completeDraftCredit(one,[...source,'编制人林青，底稿日期2034年8月18日。'],''),one);
  assert.equal(completeDraftCredit(one,['预计递交日期2034年8月16日。'],''),one);
  assert.deepEqual(completeDraftCredit({},source,'',[field]),{[field]:'林青　2034年8月16日'});
  assert.deepEqual(completeDraftCredit({},source,'',['提交日期']),{});
  assert.deepEqual(completeDraftCredit({},[...source,'编制人林青，日期2034年9月2日。'],'',[field]),{});
});

test('a field visit cannot impute a spoken consent, an unverified term or a different structural member',()=>{
 const source=['承租人仅同意踏勘，尚未同意施工。檩条图纸待查。'];
 assert.throws(()=>check({'租赁及授权':'目前仅有口头/未书面踏勘同意。运营期（通常20年以上）。',
  '现场记录及补件':'桅条/结构异常：____。'},source,''),e=>/口头/.test(e.message)&&/期限/.test(e.message)&&/檩条/.test(e.message));
 assert.doesNotThrow(()=>check({'租赁及授权':'案卷未见书面踏勘同意，拟核对运营期与租期。','现场记录及补件':'檩条及结构异常：____。'},source,''));
});
test('a relative field visit date and a proposed project do not identify a day or appoint a contractor',()=>{
 const source=['项目拟开放出租厂房的屋顶。编制日期2031年12月5日。'];
 const request='下周到现场核对、补记并签字。';
 const data={'租赁及授权':'承租人只同意踏勘','项目名称':'工业园屋面（承包人拟建设项目）','用途与收件人':'供法务、总工于2026年12月5日现场踏勘。'};
 assert.throws(()=>check(data,source,request),e=>/踏勘日期/.test(e.message)&&/承包人/.test(e.message));
 assert.doesNotThrow(()=>check({...data,'项目名称':'工业园屋面','用途与收件人':'供法务、总工下周现场踏勘。'},source,request));
 assert.doesNotThrow(()=>check(data,[...source,'承包人拟建设该项目。'],request+'已约定于2026年12月5日现场踏勘。'));
});
