// Compare the assertions. A quotation can mention an obligation which the asserted value omits.
const categoryNames = new Map(Object.entries({
 '价款':'price','價款':'price','付款':'payment','交付':'delivery','验收':'acceptance','驗收':'acceptance',
 '期限':'term','生效':'term','解除':'termination','终止':'termination','終止':'termination',
 '违约':'breach','違約':'breach','争议':'dispute','爭議':'dispute','保密':'confidentiality',
}));
export const contractCategory = group => categoryNames.get(group)||group;
const indicative = /(?:应当|應當|应|應|须|須|需|不得|只可|只得|有权|有權|可以|可藉|可要求|可解除|可终止|可終止|免息|负责|負責|承担|承擔|确认收到|確認收到|确认收讫|確認收訖|視為|视为)/u;
const condition = /(?:如果|如若|若|如.{0,16}[未无無不已有]|当|當|因|除非|除.{1,18}外|逾期|违反|違反|违约|違約|未履行|没有履行|沒有履行|没有遵从|沒有遵從|到期|届满|屆滿|签署|簽署|签约|簽約|[后後时時][，,]|[后後]的|之[日起至])/u;
const consequence = /(?:解除|终止|終止|重收|拒绝|拒絕|拒收|返还|返還|退还|退還|退回|没收|沒收|延期|顺延|順延|减免|減免|免责|免責|赔偿|賠償|无须|無須|违约金|違約金|视为|視為)/u;
const unchosen = /(?:未(?:予|有|被|经|經)?(?:勾选|勾選|选定|選定|选择|選擇)|未.{0,4}明确处理|未.{0,4}明確處理|选项.{0,5}待核|選項.{0,5}待核)/u;
const money = /(?:\d[\d,.]*\s*(?:万|萬|亿|億)?元|(?:人民币|人民幣|港[币幣元]|美元|欧元|歐元|¥|￥)\s*[\d壹贰貳叁參肆伍陆陸柒捌玖拾])/u;
const transfer = /(?:支付|缴付|繳付|交付|付给|付給|偿付|償付|收取|收讫|收訖|收到|款项|款項)/u;
const receipt = /(?:开具|開具|出具|交还|交還|收回|签发|簽發|签收|簽收|交付).{0,14}(?:收据|收據|凭证|憑證|发票|發票|证明|證明|单据|單據)/u;
const renewal = /(?:优先|優先|有权|有權|自动|自動|应当|應當|可以|得以).{0,18}(?:续约|續約|续期|續期|续订|續訂|续租|續租|展期|次期|延长|延長)/u;
const timeEffect = /(?:生效|失效|届满|屆滿|日起算|起计算|起計算|开始.{0,24}至|開始.{0,24}至|由.{0,20}至.{0,20}日|有效期|存续期|存續期|持续.{1,8}[年月日]|持續.{1,8}[年月日])/u;
const primaryPrice = /(?:总价|總價|价款|價款|租金|酬金|报酬|報酬|费率|費率|费用|費用|服务费|服務費).{0,20}(?:不得|不(?:得|高于|高於|低于|低於)|按实|按實|依照|为每|為每|固定|包干|包乾)/u;
const defaultEvent = /(?:不(?:履行|符合|能|按)|沒有|没有|未(?:交|付|履行|能|通過|通过)|逾期|迟延|遲延|拒绝|拒絕|违反|違反|违约|違約|丢失|遺失|遗失)/u;
const damageMeasure = /(?:\d|[一二三四五六七八九十百壹贰貳叁參肆伍陆陸柒捌玖拾])\s*(?:倍|[%‰]|[万萬亿億]?元)/u;
const cure = /(?:返工|修理|整改|拒收|退换|退換|修复|修復|更换|更換)/u;

function priority(group, claim) {
 let text=claim.normalize('NFKC');
 if(unchosen.test(text)){
  // Unchecked extras cannot cancel another independently operative sentence. They do not establish a benefit themselves.
  text=text.split(/[。;；\n]/u).filter(part=>!unchosen.test(part)&&
   !/(?:可选|可選|备选|備選|选项|選項|选用|選用)/u.test(part)).join('。').trim();
  if(!text)return 0;
 }
 if(/(?:^.{0,12}(?:协议|協議|合同).{0,4}[于於].{0,22}(?:年|日).{0,85}(?:订立|訂立|签订|簽訂)|^.{0,16}(?:系指|係指|是指))/.test(text)&&!timeEffect.test(text))return 1;
 if(group==='price' && (money.test(text)||primaryPrice.test(text)))return 4;
 if(group==='term' && (renewal.test(text)||timeEffect.test(text)))return 4;
 // A delivery schedule identifying the main subject and its inventory is independently actionable.
 if(group==='delivery'&&/(?:租予|出租|交付|交割|交接)/u.test(text)&&
    /(?:详列|詳列|清单|清單|包括|包含)/u.test(text)&&text.split(/[、]/u).length>=3)return 4;
 if(group==='delivery'&&/(?:[0-9一二三四五六七八九十]+\s*(?:个|個)?(?:工作)?[天日]\s*[内內])[^。]{0,85}(?:交回|退回|送交|交还|交還)/u.test(text)&&
    /(?:签署|簽署|签章|簽章|盖章|蓋章|加盖|加蓋)/u.test(text))return 4;
 if(group==='delivery'&&(/(?:确认|確認|已)(?:经|經|已)?(?:收到|收妥|签收|簽收|收讫|收訖).{0,22}(?:\d|[一二两兩三四五六七八九十])\s*[件份套支枚台部箱把本张張]/u.test(text)||
   /(?:负责|負責|应当|應當|须|須).{0,80}(?:确认|確認|核对|核對|签收|簽收|验收|驗收|交接).{0,90}(?:并|並|后|後).{0,40}(?:提供|办理|辦理|交付|实施|實施|归档|歸檔|售后|售後)/u.test(text)))return 4;
 if(group==='payment'&&money.test(text)&&transfer.test(text)&&/(?:签署|簽署|签约|簽約|签订|簽訂|收讫|收訖|确认收到|確認收到)/u.test(text))return 4;
 if(group==='payment' && (receipt.test(text)&&indicative.test(text)
   || transfer.test(text)&&/(?:不得|分.{1,4}期|付清|收齐|收齊|每[个個]?[公历曆月周]|[天日]内|[天日]內|到账|到賬)/u.test(text)))return 4;
 if(group==='acceptance' && /(?:按照|依照|依据|依據).{0,35}(?:规范|規範|标准|標準)|视为.{0,12}(?:合格|交付)|視為.{0,12}(?:合格|交付)/u.test(text))return 4;
 if(group==='termination'){
  const event=defaultEvent.exec(text);
  if(event&&/(?:解除|终止|終止|重收)/u.test(text.slice(event.index+event[0].length))&&indicative.test(text))
   return /(?:空白|未填)/u.test(text)?4:5;
 }
 if(group==='termination'&&/(?:解除|终止|終止).{0,20}(?:书面|書面|签订|簽訂)|(?:书面|書面).{0,14}(?:同意|解除|终止|終止)/u.test(text))return 4;
 if(group==='breach'&&/(?:免除|免予|减轻|減輕|豁免).{0,8}(?:责任|責任)/u.test(text)&&
    /(?:通知|举证|舉證|证明|證明)/u.test(text))return 4;
 if(group==='breach'&&(consequence.test(text)||cure.test(text))&&(condition.test(text)||/的[，,]|时[，,]|時[，,]/u.test(text))){
  if(damageMeasure.test(text)&&/(?:解除|终止|終止|没收|沒收|不予退还|不予退還)/u.test(text))return 5;
  if(damageMeasure.test(text)||cure.test(text))return 4;
  return 3;
 }
 if(indicative.test(text)&&(condition.test(text)||consequence.test(text)))return 3;
 if(/(?:空白|未填|未列明|尚未确定|尚未確定)/u.test(text)&&!indicative.test(text))return 1;
 return 2;
}

function comparable(text){
 // Preserve signs, decimal points and numeric separators. Ignore sentence formatting only.
 return text.normalize('NFKC').replace(/[\s，,。；;：:]/gu,(s,pos,whole)=>
  s===','&&/\d/u.test(whole[pos-1]||'')&&/\d/u.test(whole[pos+1]||'')?s:'');
}

function standaloneParts(text) {
 // A condition or an exception in one sentence can govern the next. Never infer containment in that case.
 if(/(?:除外|例外|除非|除.{0,24}外|如若|如果|如[反无無逾有]|若|但|未勾|未选|未選)/u.test(text))return [];
 const parts=text.split(/[。；;\n]/u).filter(Boolean);
 // A listed cost component can be fully subsumed by a price plus that same list in a single sentence.
 const lists=parts.map(s=>s.match(/[，,]\s*((?:包括|包含|涵盖|涵蓋)[^，,]+(?:[、][^，,]+)+)$/u)?.[1]).filter(Boolean);
 return [...parts,...lists].map(comparable).filter(s=>s.length>=8);
}

// Keep distinct obligations as separate rows with their own anchors. Do not concatenate rows to meet a limit.
export function prioritizeContractRows(rows,fields,limit){
 if(!Number.isSafeInteger(limit)||limit<1||rows.length<=limit)return rows;
 const groups=new Map(),membership=new Map();
 for(const row of rows){
  const group=row[fields.group].split(/[_./-]/u)[0];
  membership.set(row,group);
  if(!groups.has(group))groups.set(group,[]);
  groups.get(group).push(row);
 }
 const selectedGroups=new Map();
 for(const [group,items] of groups){
  if(items.length<=limit)continue;
  const kind=contractCategory(group);
  const ranked=items.map(row=>({row,score:priority(kind,row[fields.claim]),text:comparable(row[fields.claim]),
   parts:standaloneParts(row[fields.claim])}));
  const richer=new Map();
  for(const candidate of ranked){
   for(const part of candidate.parts){
    if(part!==candidate.text&&(!richer.has(part)||richer.get(part).score<candidate.score))richer.set(part,candidate);
   }
  }
  ranked.sort((a,b)=>b.score-a.score);
  const selected=[],seen=new Set();
  for(const candidate of ranked){
   if(seen.has(candidate.text))continue;
   // Let the richer row occupy the duplicate's slot. Demoting a short row without retaining its replacement loses the fact.
   const best=richer.get(candidate.text)||candidate;
   if(seen.has(best.text))continue;
   selected.push(best.row);seen.add(best.text);
   for(const part of best.parts)seen.add(part);
   if(selected.length===limit)break;
  }
  selectedGroups.set(group,{selected,next:0});
 }
 if(!selectedGroups.size)return rows;
 const result=[];
 for(const row of rows){
  const group=selectedGroups.get(membership.get(row));
  if(!group)result.push(row);
  else if(group.next<group.selected.length)result.push(group.selected[group.next++]);
 }
 return result;
}
