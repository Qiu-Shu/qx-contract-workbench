// Narrow checks for factual additions observed in actual filed-document drafts.
const negative=/(?:尚未|未|并无|亦无|没有|不存在|从未|无)/u;
const uncertain=/(?:是否|若|假如|如未|如无|待核|请核|不能确认|不能证明|无法(?:核实|确认)|未见|未记载|未记录|未说明|无(?:明确)?记载|没有.{0,8}记录|材料.{0,5}未提及)/u;
const clauses=text=>String(text||'').split(/[，,。；;！？!?\n]/u).map(x=>x.trim()).filter(Boolean);
const identityField=/我方身份|申请人(?:信息|基本情况|身份)|申请主体及联系|原告(?:信息|身份)/u;

function deniedTopics(clause){
  if(uncertain.test(clause)||!negative.test(clause))return [];
  const result=[];
  if(/(?:未|无|没(?:有)?|不曾).{0,12}(?:和解|达成调解协议)/u.test(clause))result.push('和解');
  // "本案尚未立案" does not establish the absence of other proceedings.
  if(/(?:无|没有|不存在|未有|未(?:另行|另案)).{0,4}(?:其[他它]|另外|另行|另案|并行|任何)/u.test(clause)){
    if(/仲裁/u.test(clause))result.push('其他仲裁程序');
    if(/司法程序|诉讼|诉讼程序|法院程序/u.test(clause))result.push('其他司法程序');
  }
  return result;
}
const jointAction=action=>new RegExp('双方(?:当事人)?(?:已|已经)?(?:共同|一同|均)?(?:'+action+').{0,12}(?:确认函|确认书)|(?:确认函|确认书).{0,8}(?:由|经)双方(?:共同|一同|均)?(?:'+action+')','u');
const jointActions=[jointAction('出具|签发'),jointAction('签署|签字|盖章确认')];
const date='(\\d{4}年\\d{1,2}月\\d{1,2}日)';
const creditedDate=new RegExp('编制人(?:为|是|[：:])?\\s*([\\p{Script=Han}]{2,4})\\s*[，,、；;。]\\s*(?:编制|底稿)?日期(?:为|是|[：:])?\\s*'+date,'gu');
const draftDate=new RegExp('(?:经办)?底稿(?:的)?日期(?:为|是|[：:])?'+date,'u');
export function draftOriginDate(readTexts,userText){
  const days=new Set([...readTexts,userText||''].flatMap(clauses).filter(s=>!uncertain.test(s))
    .map(s=>s.match(draftDate)?.[1]).filter(Boolean));
  return days.size===1?[...days][0]:undefined;
}
const assignedDates={
  '提交日期':new RegExp('(?:拟提交|提交|递交|拟报送)日期(?:为|是|[：:])?'+date,'u'),
  '申请日期':new RegExp('(?:拟申请|申请|拟提交|提交)日期(?:为|是|[：:])?'+date,'u'),
  '签署日期':new RegExp('(?:拟签署|签署|签章|签字)日期(?:为|是|[：:])?'+date,'u'),
};
const representative=/(?:由|拟由)?法定代表人[：:\s]*([\p{Script=Han}]{2,4}?)(?=(?:代表(?:公司|申请人))?(?:签章|签署|签字|盖章))/u;
function values(obj){
  if(typeof obj==='string')return [obj];
  if(!obj||typeof obj!=='object')return [];
  return Object.values(obj).flatMap(values);
}

const dateKinds=/(?<compilation>编制|制表|底稿)|(?<visit>踏勘|查勘|到场)|(?<lease>租期届满|租约(?:到期|至)|租赁期限届满)|(?<signature>签署|签订)|(?<filing>提交|递交)|(?<service>送达)/gu;
const dateKind=s=>{const match=[...s.matchAll(dateKinds)].at(-1);return match&&Object.keys(match.groups).find(k=>match.groups[k]);};
const dateDisagreement=/日期.{0,20}(?:不一致|不符|冲突|矛盾)|(?:冲突|矛盾|不一致)的日期/u;
const possibleOnly=/(?:是否|能否|有无|若|假如|如果|如发现|如有|不(?:得|能|应|可|足以)|并非|不代表|无(?:法|从)确认|(?:未|没有|并无)(?:发现|见|记载|证实|确认|显示)?[^。；]{0,7}(?:日期|冲突|矛盾|不一致))/u;
function conflictingDates(proposal,source){
  const expectedKind=dateKind(proposal),seen=new Map();
  for(const text of source)for(const sentence of text.split(/[。；;\n]/u)){
    // A date alone (the clock, a lease term, or the line below a signature) does not identify the event or reporter.
    for(const match of sentence.matchAll(/(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})日?/gu)){
      const prefix=sentence.slice(0,match.index),clause=prefix.split(/[，,、]/u).at(-1);
      const kind=dateKind(clause)||(/编制人.{1,10}[，,、]\s*日期(?:为|是|[：:])?\s*$/u.test(prefix)?'compilation':undefined);
      if(!kind||expectedKind&&kind!==expectedKind||uncertain.test(clause)||possibleOnly.test(clause))continue;
      const reporter=clause.match(/(?:^|据|根据|见)([^，,、：:]{1,36}?)(?:载明|记载|所载|写明|显示|载有|注明|确认|[：:])/u)?.[1]?.trim();
      if(!reporter)continue;
      // Different documents can have different preparation dates without contradicting each other.
      const subject=kind==='compilation'?reporter.replace(/原件|副本|复印件|首页|末页|封面|正文/gu,''):'';
      const topic=kind+subject,day=[match[1],Number(match[2]),Number(match[3])].join('-'),prior=seen.get(topic)||[];
      if(prior.some(item=>item.day!==day&&item.reporter!==reporter))return true;
      prior.push({day,reporter});seen.set(topic,prior);
    }
  }
  return false;
}
const propertyBoundary=/(?:(?:产权|权属|宗地|不动产)(?:的)?(?:边界|界线|界址|范围)|界址)/u;
const bindingDrawing=/以[^，。；]{0,28}图[^，。；]{0,12}为准|(?:依|按|由|凭)[^，。；]{0,20}图[^，。；]{0,10}(?:认定|界定|确定)/u;
const titleDrawing=/证附图|(?:不动产登记(?:簿)?|不动产权证|产权证|权属证书|权属登记|权证|地籍|宗地)(?:原件|登记|所附|的)?(?:附图|附的图纸|界址图|宗地图|图纸|图)/u;
function unsupportedBoundary(line,source){
  if(!propertyBoundary.test(line)||!bindingDrawing.test(line)||possibleOnly.test(line))return false;
  if(/施工图|工程图|结构图|檩条图|规划图|设计图/u.test(line))return true;
  return !source.some(text=>clauses(text).some(s=>titleDrawing.test(s)&&!uncertain.test(s)&&
    !/(?:尚缺|待补|未取得|未附|拟(?:查|核)|需(?:查|核)|应(?:查|核))/u.test(s)&&
    /已(?:经)?(?:核对|查验|核实|取得|确认|查阅|提供)|附有|随附|载明|明确标注/u.test(s)));
}

const areaRole=/(?<record>证载|(?:产权证|权证|权属证书)(?:上|所)?(?:载明|记载|登记)|登记面积)|(?<measured>实测|现场测得|现场测量|测绘结果)|(?<offered>(?:拟|计划|拟议)(?:开放|利用|使用))/gu;
const areaLabel={record:'证载面积',measured:'实测面积',offered:'拟开放面积'};
// Multipliers express three times the square metres, keeping 亩 exact, including decimal inputs.
const areaUnits=new Map([
  ...['平方米','平方公尺','平米','㎡','m²','m2'].map(u=>[u,[3n,0]]),
  ...['万平方米','公顷','hm²','ha'].map(u=>[u,[3n,4]]),
  ...['平方公里','平方千米','km²'].map(u=>[u,[3n,6]]),['亩',[2000n,0]],['平方英尺',[27870912n,-8]]
]);
const areaAmount=/(\d+(?:\.\d+)?|[零〇一二两三四五六七八九十百千万]+(?:点[零〇一二三四五六七八九]+)?)\s*(万平方米|平方千米|平方公里|平方公尺|平方米|平方英尺|平米|公顷|亩|㎡|km²|hm²|m²|m2|ha)/giu;
function areaDecimal(number){
  if(/^\d/u.test(number))return number;
  const [whole,fraction]=number.replaceAll('两','二').replaceAll('〇','零').split('点');
  const digits='零一二三四五六七八九',places={十:10,百:100,千:1000};
  const decimalDigits=s=>[...s].map(c=>digits.indexOf(c)).join('');
  if(!/[十百千万]/u.test(whole))return decimalDigits(whole)+(fraction?'.'+decimalDigits(fraction):'');
  if(/[百千万][一二三四五六七八九]$/u.test(whole))return; // Colloquial 两千四 does not specify the last place.
  let total=0,group=0,digit=0;
  for(const c of whole){
    if(c==='万'){total+=(group+digit)*10000;group=digit=0;}
    else if(places[c]){group+=(digit||1)*places[c];digit=0;}
    else digit=digits.indexOf(c);
  }
  return String(total+group+digit)+(fraction?'.'+decimalDigits(fraction):'');
}
function areaClaims(text,evidence){
  const claims=[];
  const lines=text.replace(/(?<=\d)[，,](?=\d{3}(?:\D|$))/gu,'').split(/[，,。；;！？!?\n]/u);
  for(const line of lines)for(const amount of line.matchAll(areaAmount)){
    const prefix=line.slice(0,amount.index),marker=[...prefix.matchAll(areaRole)].at(-1);
    if(!marker)continue;
    const between=prefix.slice(marker.index+marker[0].length);
    // Only bind a value to its own subject. A comparison, coordinate, or question can introduce a different quantity.
    if(between.length>24||/与|相对|相较|相比|以及|是否|能否|或者|或为|并非|不是|未载|未记|不含|另有|待核|待查|[、；;]/u.test(between))continue;
    const before=prefix.slice(0,marker.index);
    if(/(?:并非|不是|尚未|没有|不能证明|不代表)\s*$/u.test(before))continue;
    if(evidence&&(uncertain.test(before)||/(?:预计|计划|估计|估算)\s*$/u.test(before)||/^(?:尚待|待核|待查|未经核实)/u.test(line.slice(amount.index+amount[0].length))))continue;
    const role=Object.keys(marker.groups).find(k=>marker.groups[k]!==undefined);
    const [multiplier,exponent]=areaUnits.get(amount[2].toLowerCase());
    const number=areaDecimal(amount[1]);if(!number)continue;
    const [whole,decimal='']=number.split('.');
    const digits=(BigInt(whole+decimal)*multiplier).toString(),normalized=digits.replace(/0+$/u,'');
    const key=role+':'+(normalized?normalized+'e'+(exponent-decimal.length+digits.length-normalized.length):'0');
    claims.push({key,label:areaLabel[role],amount:amount[0]});
  }
  return claims;
}

// A resumed request for one case draft has case reads but no law-read receipts.
// Independent research continues through the existing law and citation workflow.
export function assertCaseRecordDraft(data,readTexts,userText,readPaths=[]){
  const lines=values(data).flatMap(v=>v.split(/[。；;\n]/u));
  const article=/(?:《[^》]{1,75}(?:法典|法|条例|司法解释|规定|办法)(?:（[^》]*）)?》|民法典|仲裁法|民事诉讼法)\s*(?:的)?第[零〇一二三四五六七八九十百千万\d]+条/u;
  const issues=[];
  if(lines.some(s=>article.test(s)&&!(/(?:待核|待确认|有待核实).{0,8}(?:是否适用|适用范围)/u.test(s)&&!/(?:因而|因此|据此|应当|应承担)/u.test(s))))
    issues.push('本轮只回读了案卷，没有相应法条原文读取收据。去掉新增的具体法条和据此作出的断言，先用合同约定、请求和已知履行事实出稿，法律适用可列待核');
  const evidence=[...readTexts,userText||''],paths=readPaths.map(p=>p.split(/[\\/]/u).at(-1));
  const enclosed=/(?:据|根据|依据|源自|见)(?:本案|卷内|本卷)?(?:已|所|随)?附(?:的)?/u;
  const documents=['合同','签收单','回款明细','验收记录'];
  const withoutRead=documents.filter(label=>lines.some(line=>enclosed.test(line)&&line.includes(label))&&
    !paths.some(name=>name.includes(label))&&!evidence.some(v=>v.split(/[。；;\n]/u).some(s=>/附件含|随附|所附|已提交|已上传/u.test(s)&&s.includes(label))));
  if(withoutRead.length)issues.push('现有登记提及的'+withoutRead.join('、')+'未取得独立原件读取记录，请按登记材料归属陈述，区分登记记载与已读原件');
  const acceptance=/验收(?:单|记录|凭证|证明|报告)/u;
  if(lines.some(s=>acceptance.test(s)&&!/(?:待|拟|需|尚缺|未见|未附|未提交|未取得)/u.test(s))&&
     ![...evidence,...paths].some(s=>acceptance.test(s)&&!/(?:尚缺|未见|未取得)/u.test(s)))
    issues.push('案卷中的验收日期不能证明已有验收记录。将该记录列为待核或待调取，并按实际登记列证据');
  if(issues.length)throw Error(issues.join('。')+'。请直接修稿，无需律师重新上传资料或选择排版。');
}

export function completeDraftCredit(data,readTexts,userText,inputFields=[]){
  const fields=data?.document_fields||data,credit=fields?.['编制人及日期'];
  if(!fields||typeof fields!=='object'||(!credit&&!inputFields.includes('编制人及日期'))||
    (credit!=null&&typeof credit!=='string')||(credit&&new RegExp(date,'u').test(credit)))return data;
  const reported=(credit||'').trim().replace(/^编制人[：:\s]*/u,'');
  const credits=new Set([...readTexts,userText||''].flatMap(text=>[...text.matchAll(creditedDate)])
    .filter(([,name])=>!reported||reported===name).map(([,name,day])=>name+'　'+day));
  if(credits.size!==1)return data;
  const updated={...fields,'编制人及日期':[...credits][0]};
  return fields===data?updated:{...data,document_fields:updated};
}

export function assertDraftSourceFields(data,readTexts,userText,readPaths=[]){
  if(!data||typeof data!=='object')return;
  const source=[...readTexts,userText||''],known=source.flatMap(clauses);
  const proposed=values(data).flatMap(clauses),supported=new Set(known.flatMap(deniedTopics)),issues=[];
  if(proposed.some(line=>dateDisagreement.test(line)&&!possibleOnly.test(line)&&!conflictingDates(line,source)))
    issues.push('原件不足以证明同一事项的日期冲突。请分别保留已确认的编制日、租期或现场待填日期；只有取得同类日期的两处不同来源记录才能陈述冲突');
  if(proposed.some(line=>unsupportedBoundary(line,source)))
    issues.push('权属边界缺少已核实的权属登记附图依据。请将权证、登记附图和现场界址列为交叉核对事项；施工图只能用于核对工程情况');
  const areas=values(data).flatMap(v=>areaClaims(v,false));
  if(areas.length){
    const supportedAreas=new Set(source.flatMap(v=>areaClaims(v,true)).map(a=>a.key));
    for(const {key,label,amount} of areas)if(!supportedAreas.has(key)){
      issues.push('已读来源未将'+amount+'记为'+label+'。按来源分别注明证载、拟开放和实测面积；待核值留空');
      break;
    }
  }
  if('租赁及授权' in data){
    const authorization=String(data['租赁及授权']);
    const visitDate=/(\d{4}年\d{1,2}月\d{1,2}日)(?:到|去|进行|赴)?(?:现场)?(?:踏勘|查勘|勘查|核查)|(?:踏勘|查勘|现场核查)(?:日期|时间)?(?:定于|定在|为|[：:])\s*(\d{4}年\d{1,2}月\d{1,2}日)/gu;
    const mentioned=rows=>rows.flatMap(s=>[...s.matchAll(visitDate)].map(m=>m[1]||m[2]));
    const scheduled=new Set(mentioned(source));
    if(mentioned(values(data)).some(d=>!scheduled.has(d)))
      issues.push('案卷和律师原话未确认这个踏勘日期。保留“下周”等原始时间口径或留空，由现场填写实际日期');
    if(/承包人(?:拟|已|将|负责|委托|计划|要求)/u.test(String(data['项目名称']||''))&&!source.some(s=>s.includes('承包人')))
      issues.push('案卷未确认已确定承包人。项目名称和拟建内容按已知主体陈述，不新增参与方');
    if(/(?:仅有|仅以|仅为|只是|只有|系)口头/u.test(authorization)&&!known.some(s=>/口头/.test(s)&&!uncertain.test(s)))
      issues.push('同意踏勘并未说明同意方式。请保留许可范围，卷内缺少书面件时不要断言仅作口头同意');
    const duration=authorization.match(/(?:运营期|使用期|经营期)[（(\s]*(?:通常|一般|预计)([\d.]+年(?:以上|左右)?)/u);
    if(duration&&!source.some(s=>s.includes(duration[1])))
      issues.push('运营期限应以项目文件为准，请把未知期限列为现场待核，删去无来源的年数');
    if(values(data).some(v=>v.includes('桅条'))&&source.some(s=>s.includes('檩条'))&&!source.some(s=>s.includes('桅条')))
      issues.push('原始图纸资料称为“檩条”，请沿用该构件名称');
  }
  for(const [label,value] of Object.entries(data)){
    if(!/产权|权属/u.test(label)||typeof value!=='string')continue;
    const manager=/(?:^|[：:；;，,。\n])\s*([\p{Script=Han}]{2,6}物业)(?=或|与|及|是否|对)/gu;
    const unknown=[...value.matchAll(manager)].map(m=>m[1]).filter(n=>!/^(?:相关|园区|项目|当地|该项目|该园区|小区|现场|受托|第三方)物业$/u.test(n)&&
      !source.some(s=>s.includes(n)));
    if(unknown.length)issues.push('原件未载明物业服务人“'+unknown.join('、')+'”。请用“物业服务人或园区管理主体（如有）”标注待查身份');
    const noCopy=/(?:尚未|未|没有)(?:取得|拿到|收取|收到)(?:[^。；\n]{0,8})复印件/u;
    if(noCopy.test(value)&&!source.some(s=>noCopy.test(s)))
      issues.push('已出示权证仅能说明资料记载情况。卷内未见复印件时，应说明“卷内未见”，不能推定现场未取得复印件');
  }
  const sealed=/(?:已(?:经)?|经.{0,22}(?:签字|签署)|签字并)(?:.{0,6})(?:盖|钤)(?:有|了)?(?:公司|单位)?公章|公章已(?:经)?加盖/u;
  if(proposed.some(s=>sealed.test(s)&&!uncertain.test(s))&&!known.some(s=>sealed.test(s)&&!uncertain.test(s)))
    issues.push('已签署意见和指定签章人不能证明意见原件已加盖公章。请只陈述有来源的意思表示，保留实际签章栏');
  const afterDeadline=/(?:履行(?:期限|期)|付款期限)(?:已)?(?:届满|到期|期满)(?:之|以)?后[^。；;\n]{0,30}(?:支付|付(?:款|了)|偿还|归还|已收|收款)/u;
  if(('送达及程序情况' in data||'执行余额与计算' in data)&&values(data).some(v=>afterDeadline.test(v))&&!source.some(v=>afterDeadline.test(v)))
    issues.push('请沿用原件与律师答复的付款时间口径。只确认“裁决后付款”时，不得写为履行期届满以后付款');
  const suppliedStatement=readPaths.some(p=>/银行(?:交易)?流水/u.test(p.split(/[\\/]/u).at(-1)))||
    source.some(text=>text.split(/[。；;\n]/u).some(line=>!/(?:待|另需|尚需|未|没有|无法|准备|如能).{0,6}(?:附|提交|提供)|待补/u.test(line)&&
      /(?:附件|附上|随附|另附|提供|已提交).{0,45}银行(?:交易)?流水|银行(?:交易)?流水.{0,6}(?:附上|已附|随附|已提交)/u.test(line)));
  if(!suppliedStatement&&Object.entries(data).some(([field,v])=>field.includes('附件')&&values(v).flatMap(clauses).some(line=>
    /银行(?:交易)?流水/u.test(line)&&!/(?:待|拟|需|尚缺|未附|另行|未提供|未随附)/u.test(line))))
    issues.push('律师核对过银行流水仅证实核账。未见该文件或随附说明，请从已备附件中移除，或注明银行流水待附');
  const missing=[...new Set(proposed.flatMap(deniedTopics))].filter(t=>!supported.has(t));
  if(missing.length)issues.push('删去材料及律师原话未证实的否定陈述（'+missing.join('、')+'）');
  if(jointActions.some(pattern=>proposed.some(line=>!uncertain.test(line)&&pattern.test(line))&&!known.some(line=>!uncertain.test(line)&&pattern.test(line))))
    issues.push('确认函的存在和编号不能证明由双方共同出具或签署，请只写材料明确的出具情况');
  const selfInfo=Object.entries(data).filter(([field])=>identityField.test(field)).map(([,v])=>v).join(' ');
  const signingNotes=source.flatMap(s=>s.split(/[。；;\n]/u)).filter(s=>!/(?:对方|被告|被申请人|乙方)/u.test(s)).flatMap(clauses);
  const signers=new Set(signingNotes.filter(c=>!uncertain.test(c)).map(c=>c.match(representative)?.[1]).filter(Boolean));
  if(selfInfo&&signers.size===1){
    const [name]=signers;
    if(!selfInfo.includes(name))issues.push('原件载明法定代表人'+name+'签章。将姓名与来源记入我方身份资料，签章栏由本人实际签署');
  }
  const originalDates=known.map(c=>c.match(draftDate)?.[1]).filter(Boolean);
  if(originalDates.some(d=>Object.entries(assignedDates).some(([k,pattern])=>data[k]?.includes?.(d)&&!known.some(c=>c.match(pattern)?.[1]===d))))
    issues.push('底稿日期并非已确认的实际提交或签署日期。保留原件的底稿日期口径，未确定的日期留待提交时填写');
  if(issues.length)throw Error('请依据本案已读原件直接修改草稿后重新生成：'+issues.join('；')+'。这些修稿项无需向律师追问。');
}
