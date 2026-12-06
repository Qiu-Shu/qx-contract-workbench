// Check explicit unresolved facts in the bound-case read, independently of the
// model's paraphrase of the task or the fields it proposes to write.
export const stageQuestion = '目前仅咨询、已正式受理，还是已经作出裁决？';
export const paymentQuestion = '截至目前，实际已付多少本金，或经核对尚欠多少本金？';
export function requestsFieldChecklist(request){
  return /现场|踏勘/u.test(request)&&/核对|查验|待核|核查|勘查/u.test(request)&&
    /补记|填写|会签|签字|做(?:成|一份).{0,8}(?:表|清单|记录)/u.test(request)&&
    !/分析|查询|查法|合规|合法|法条|法律依据|法律意见|法律适用|提供结论|评估|另(?:外|做|拟|行)|分别|两份|知识库|本所|我们所|律所(?:内部|上传|范本|模板|先例|经验)/u.test(request);
}
export function fieldChecklistRequested(form,request){
  return form?.kind==='practice'&&/(?:核查|查验|核验|核对|勘查|踏勘|调查)(?:工作)?(?:表|清单|记录)/u.test(form.name)&&requestsFieldChecklist(request);
}
const arbitrationStages = new Map([
  ['proc-arbitration-claim', 'initiate'],
  ['proc-arbitration-defence', 'pending'],
  ['proc-arbitration-counterclaim', 'pending'],
  ['proc-arbitral-award-enforcement', 'award'],
]);
const unresolved = /未(?:登记|记载|记录|核(?:对|实|清)|查清|确认|明确|查明|说明)|待(?:补充|核(?:实|对|清)?|查(?:证|清)?|确认|明确)|尚不(?:清楚|明确)|不(?:清楚|确定|明确|详)|未知|不明|需.{0,8}(?:核实|确认|查清)/u;
const stageSubject = /程序|进度|阶段|进展|立案|受理|作出裁决|是否.{0,6}裁决/u;
const paymentSubject = /还款|回款|已收|已付|已偿|实收|实付|付过|曾付|曾.{0,3}支付|履行金额|清偿额|未清.{0,4}(?:金额|本金)|剩余本金|尚欠|执行余额|实际到账/u;
const money = /(?:[￥¥]\s*\d+(?:\.\d+)?|(?:\d+(?:\.\d+)?|[零〇一二三四五六七八九十百千万亿两壹贰叁肆伍陆柒捌玖拾佰仟]+)\s*(?:万|亿)?[元圆])/u;
const paymentFact = /(?:收到|付过|偿还了?|归还了?|付了|支付了|曾付款|回款|实付|已付|实收|已收|还了|已还|已到账|已清偿|到账|剩余本金|尚欠|尚余|未清偿本金|执行余额)/u;
const zeroPayment = /(?:分文未付|尚未(?:付过款|支付任何|偿还任何)|未(?:发生|收到)任何(?:还款|付款|款项)|已(?:全部|全额)(?:付清|清偿|到账))/u;
const hypothetical = /^(?:若|假如|假设|如已|如未|是否|例如|举例)|可能|大概|大约|记不清|未经核实|听说|据称/u;

function sentences(text) {
  return (text || '').replace(/(?<=\d)[,，](?=\d{3}(?:\D|$))/gu, '').split(/[。；;！？!?\n]+/u);
}

// Copy a negotiated field only when a single affirmative, attributable source statement supplies it.
export function bindContractTerms(data,readTexts,userText,fields=[]){
  if(!data||!fields.includes('甲方签署人')||!fields.includes('乙方签署人'))return data;
  const lines=[...readTexts,userText].flatMap(sentences).map(t=>t.trim()).filter(t=>t&&!/是否|尚待确认|有待确认|未经确认|暂定|可能|不由|拟由|如由|假如/u.test(t));
  if(!lines.length)return data;
  const result={...data};
  function unique(key,values){
    const matches=[...new Set(values.filter(Boolean))];
    if(matches.length>1)throw Error('本案原件对“'+key+'”有多种记载，请核对适用于本次签署的条件。');
    return matches[0];
  }
  const sides=['甲方','乙方'];
  const parties=sides.map(side=>String(data[side+'名称']||'').split(/[（(]/u)[0].trim());
  for(const [i,side] of sides.entries()){
    const key=side+'签署人',party=parties[i];
    if(!party||!lines.some(line=>line.includes(party)))continue;
    const signers=lines.flatMap(line=>{
      const m=line.match(/由\s*((?:法定代表人|执行董事|总经理|董事长|授权代表|负责人)\s*[\p{Script=Han}]{2,5}?)\s*(?:代表(?:公司)?)?(?:签署|签章|签字)/u);
      if(!m||/(?:未|不|不再|暂不)由|(?:待|未)(?:定|核实|确认)/u.test(line))return [];
      const label=line.match(/^([\p{Script=Han}]{2,32}?)(?:的)?(?:联系地址|通知地址|联系邮箱|通知邮箱|签署人)/u)?.[1];
      const ids=sides.filter((s,j)=>line.includes(s)||parties[j]&&
        (line.includes(parties[j])||label&&parties[j].startsWith(label)));
      return ids.length===1&&ids[0]===side?[m[1].replace(/\s/gu,'')]:[];
    });
    const signer=unique(key,signers);
    if(!signer)continue;
    const supplied=String(data[key]||'').replace(/\s/gu,'');
    if(supplied&&!/待填|待补|待核|待确认|未定|留空|未知|未提供/u.test(supplied)&&!signer.endsWith(supplied)&&supplied!==signer)
      throw Error('本案已读原件记载'+side+'签署人为'+signer+'，请将其填在签署人栏。实际手签位置和签署日期另行处理。');
    result[key]=signer;
    const annotated=String(data[side+'名称']).match(/[（(]([^()（）]+)[）)]$/u);
    if(annotated&&annotated[1].replace(/\s/gu,'')===signer)result[side+'名称']=party;
  }
  if(lines.some(line=>/(?:双方.{0,10}各自|双方均).{0,16}实际签署.{0,12}手填.{0,6}日期/u.test(line))){
    for(const side of sides)if(fields.includes(side+'签署日期'))result[side+'签署日期']='＿＿＿＿年＿＿月＿＿日';
  }
  if(fields.includes('获准接收人')){
    const permitted=unique('获准接收人',lines.map(s=>s.match(/^(?:获准接触的只有|允许接触的仅限|获准接收人(?:仅限|限于|为))\s*([^，,。；;]{2,160})$/u)?.[1]));
    if(permitted)result['获准接收人']=permitted;
  }
  if(fields.includes('退出办理期限')){
    const periods=lines.map(s=>s.match(/^([^，,。；;]{2,45}?(?:退出(?:磋商|谈判)|终止(?:洽谈|磋商)|书面要求)(?:之日起|后))[，,]?\s*(?:须|应|应当|必须)(?:在|于)?([0-9零〇一二三四五六七八九十百两]+个?(?:工作日|自然日|日|月|天)内)(?:返还|退还|销毁|删除)/u));
    const period=unique('退出办理期限',periods.map(m=>m&&m[1]+m[2]));
    if(period)result['退出办理期限']=period;
  }
  return result;
}

function explicitStages(texts) {
  const stages = new Set();
  for (const text of texts) for (const sentence of sentences(text)) {
    for (const part of sentence.split(/[，,]/u)) {
      if (hypothetical.test(part.trim()) || unresolved.test(part) || /是否/u.test(part)) continue;
      if (/(?:尚未|还没(?:有)?|没有|未曾|从未|未)(?:正式)?(?:立案|受理|申请仲裁|向仲裁(?:机构|委员会)(?:正式)?(?:申请|提(?:出|起|交)仲裁)|提(?:出|起|交)仲裁)|(?:首次|第一次|初次).{0,12}(?:申请|提出|启动|提起|提交)|(?:准备|打算|现在(?:要)?).{0,4}(?:首次|启动仲裁)/u.test(part)) stages.add('initiate');
      if (/(?:已经|已|现已)(?:被|正式)?(?:立案|受理)|已收(?:到|悉).{0,10}(?:仲裁通知|答辩通知|仲裁申请副本)|(?:仲裁庭已组成|正在仲裁审理)/u.test(part)) stages.add('pending');
      if (/(?:已(?:经)?|现已|业已)(?:经)?(?:作出|取得|收到|拿到|送达|签收).{0,12}裁决|(?:作出|送达|签收).{0,30}号裁决|裁决(?:书)?(?:已(?:经)?)?(?:生效|送达|作出)|裁决履行期.{0,4}(?:届满|早过|已过)/u.test(part)) stages.add('award');
    }
  }
  return stages;
}

function hasPaymentFact(texts, requireReconciledTotal = false) {
  return texts.some(text => sentences(text).some(sentence => {
    if (unresolved.test(sentence) || hypothetical.test(sentence.trim())) return false;
    if (requireReconciledTotal && !/(?:共计|合计|累计|一共|总计|尚欠|剩余本金|执行余额|全部付清|全额清偿)/u.test(sentence)) return false;
    return sentence.split(/[，,]/u).some(part => zeroPayment.test(part) ||
      (paymentFact.test(part) && money.test(part) && !/(?:应付|应当|应于|须于|请求支付|判令|裁决确定)/u.test(part)));
  }));
}

export function answeredDraftClarification(question,userText){
  if(!userText||/先(?:不|别|暂缓)|暂不(?:出稿|生成)|取消|不要(?:出稿|生成|制作)|换(?:个|一|成)|改(?:做|写|成)|另(?:外|做|写|出)|分别|两份|多份|查法|查(?:询|找|核).{0,10}(?:法条|法规|法源|依据)|(?:分析|评估|研究|解释|审查|论证)|(?:能否|是否).{0,12}(?:适用|时效)/u.test(userText))return false;
  if(!/(?:word|docx|出稿|起草|成稿|准备.{0,8}文书|继续(?:办|做|写|拟)|照(?:此|常|办)|(?:就|请|直接)?按.{0,30}(?:办|制作|出具|提交)|请.{0,8}(?:追|申请|提交))/iu.test(userText))return false;
  if(question===stageQuestion)return explicitStages([userText]).size===1;
  if(question===paymentQuestion)return hasPaymentFact([userText])&&!sentences(userText).some(line=>paymentSubject.test(line)&&unresolved.test(line));
  return false;
}

// For a claimant, evidence that a letter exists, was dispatched, or reached the debtor supports different statements.
function collectionLevel(text){
  let level=0;
  for(const line of text.split(/[。；;，,！？!?\n]|但(?:是)?/u)){
    if(!/催款|催告|催收/u.test(line)||/是否|待核|待查|尚未|未曾|未能|未确认|未证明|无法(?:证明|确认)|不能(?:证明|确认)|未(?:送达|签收)|拟寄|尚需|可能|据称|听说|请求.{0,6}送达/u.test(line))continue;
    if(/(?:(?<!被)申请人|我方|债权人)(?:已经|已|曾)?(?:收到|签收|收悉).{0,10}(?:对方|催款函|催告函|催收函)|(?:被申请人|对方|债务人).{0,8}(?:向我方|向申请人).{0,8}(?:催款|催告|寄送)/u.test(line))continue;
    if(/(?:已送达|已经送达|已签收|已收到|收悉|已收悉|签收了).{0,14}(?:催款函|催告函|催收函)|(?:催款函|催告函|催收函).{0,28}(?:已签收|已经签收|已送达|已经送达|已收悉|由(?:对方|被申请人|债务人)签收)/u.test(line))
      level=2;
    else if(/(?:经|已|已经|曾)(?:向(?:被申请人|对方|债务人))?(?:催款|催告|催收)|(?:已|曾|已经)(?:向(?:被申请人|对方|债务人))?(?:寄出|发出|发送|邮寄|寄送).{0,12}(?:催款函|催告函|催收函)|(?:催款函|催告函|催收函)(?:已|已经)(?:发出|寄出|寄送|发送)/u.test(line))
      level=Math.max(level,1);
  }
  return level;
}

function assertArbitrationClaim(data,sources,userText){
  if(!data||!Object.keys(data).length)return;
  const facts=['履行与争议经过','请求依据及理由','证据及证明事项'].map(k=>String(data[k]||''));
  const rows=[...sources,userText||''].flatMap(sentences),issues=[];
  const proposed=Math.max(...facts.map(collectionLevel)),supported=Math.max(0,...rows.map(collectionLevel));
  if(proposed>supported)issues.push(supported?'原件仅支持已发出催款函；删去未经证实的签收或送达事实':'不能凭催款函名称认定已催告或已送达。将催款函列为卷内材料，寄发及对方签收情况列待核');
  const paymentEvidence=facts.some(s=>/回款明细.{0,22}证明(?:已付|对方已付|已收)/u.test(s));
  const paymentKnown=rows.some(s=>s.split(/[，,]/u).some(c=>!/(?:不|尚未|未曾|是否|待核|可能|假如|如有|建议)/u.test(c)&&
    /(?:对方|被申请人|债务人|买方)(?:已|曾|实际)(?:支付|付(?:款|了)|偿还|归还)|(?:我方|申请人|债权人)(?:已|实际)(?:收取|收到).{0,8}(?:货款|本金|款项)/u.test(c)));
  if(paymentEvidence&&!paymentKnown)issues.push('仅列有回款明细不能证明已付款项。请将其证明目的写为核对付款记录及未付余额');
  const instructions=rows.filter(s=>!/(?:对方|被申请人|债务人|被告)(?:要求|请求|主张)(?:由)?(?:我方|申请人)/u.test(s)&&
    /委托人(?:要求|主张)|我方(?:要求|主张|请求)|请(?:求|主张)|由对方承担|对方应承担/u.test(s));
  const broadFee=s=>s.split(/[，,。；;\n]/u).some(c=>/仲裁费(?:用)?/u.test(c)&&
    !/不(?:要求|请求|主张|含|包括)|仅(?:限|指|请求|主张).{0,4}案件处理费/u.test(c));
  if(broadFee(String(data['具体请求']||''))&&instructions.some(s=>s.includes('案件处理费'))&&!instructions.some(broadFee))
    issues.push('委托范围仅载明案件处理费。将具体请求中的费用限于案件处理费，未经委托不要扩为本案仲裁费用');
  if(Object.values(data).some(s=>typeof s==='string'&&s.includes('交交付')))issues.push('将“交交付”校为“交付”');
  if(issues.length)throw Error('按本案已读原件和律师确认的请求修正后直接生成：'+issues.join('；')+'。这些修稿项无需向律师追问。');
}

export function assertTemplateSelection(templateId, verifiedReadTexts, userText, data = {}) {
  const stage = arbitrationStages.get(templateId);
  const execution = stage === 'award' || templateId === 'app-judgment-enforcement';
  if (!stage && !execution) return;
  const texts = [...verifiedReadTexts, userText];
  const statements = texts.flatMap(sentences);
  if (stage && statements.some(line => stageSubject.test(line) && unresolved.test(line))) {
    const fromUser = explicitStages([userText]);
    const known = fromUser.size ? fromUser : explicitStages(verifiedReadTexts);
    if (known.size !== 1) {
      throw Error('案卷记有尚待确认的程序进度，不能据拟填字段推定已立案或已有裁决。请先问律师：'+stageQuestion);
    }
    if (!known.has(stage)) throw Error('已确认的程序进度与所选文种不符。请依据已读材料及律师答复改选适用文种。');
  }
  if(stage==='initiate')assertArbitrationClaim(data,verifiedReadTexts,userText);
  if (!execution) return;
  const unresolvedPayment = statements.some(line => paymentSubject.test(line) && unresolved.test(line));
  const userStillUncertain = sentences(userText).some(line => paymentSubject.test(line) && unresolved.test(line));
  if (unresolvedPayment && (userStillUncertain || (!hasPaymentFact([userText]) && !hasPaymentFact(verifiedReadTexts, true)))) {
    throw Error('材料记有付款或余额尚未核清。裁决本金无法证明剩余本金。请先问律师：'+paymentQuestion);
  }
  const balance = data['执行余额与计算'];
  if (unresolvedPayment && typeof balance === 'string' && (!money.test(balance) ||
      /(?:余额|剩余本金|已收款?|扣项|还款金额|执行金额).{0,12}(?:待核|待补|未核|留空|未知)|(?:现|暂)(?:留空|不确定)/u.test(balance))) {
    throw Error('执行金额仍含待核扣项。请用已回读的本案材料和律师补答填写实际余额及算法。');
  }
}

export function isBlockedTemplateFallback(args, failedTemplateId) {
  if (!arbitrationStages.has(failedTemplateId) && failedTemplateId !== 'app-judgment-enforcement') return false;
  if (args.template_id) return arbitrationStages.has(args.template_id) || args.template_id === 'app-judgment-enforcement';
  const label = [args.document_type,args.filename,args.title,args.path].filter(v => typeof v === 'string').join(' ');
  if (/授权委托|证据清单|调查笔录|仲裁协议|保密协议/u.test(label)) return false;
  if (/仲裁|裁决|执行申请|强制执行|arbitra|enforce/u.test(label)) return true;
  return !label || /(?:^|[\s/\\])(?:本案|通用|补充|提交|待核|合成)?(?:申请书|文书|草稿|初稿|文件|材料)(?:\.docx|\s|$)/u.test(label);
}
