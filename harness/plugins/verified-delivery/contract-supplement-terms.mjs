// Read complete printed items. A PDF line break can separate an actor from its verb, or a
// service obligation from the conditional remedy at the end of the same numbered item.
const item = /^\s*(?:[（(][一二三四五六七八九十零百\da-zA-Z]+[）)]|\d+[.．、](?!\d)|第[一二三四五六七八九十零百\d]+[条條])\s*/u;
const locator = /^P(\d+)-L(\d+)$/u;
const end = /[。！？!?；;]$/u;
const option = /[□☐☑☒✓✔■√*＊✗✘]|\[\s*[xX×]?\s*\]|刪去|删去/u;
const optional = /(?:可[选選]|[备備][选選]|示例|[勾圈][选選])/u;
const normalize = text => text.normalize('NFKC').replace(/\s/gu,'');
const party = /(?:[甲乙丙]方|[供需]方|承包人|供[应應]商|[采採][购購]人)/u;
const serviceWork = /勘[察查测測]|[设設][计計]|[测測][绘繪]|[评評]估|[检檢][测測]/u;
const reservation = /(?:[甲乙丙]方|[购購][买買]人|承[租包]人|出租人|[采採][购購]人|[供需]方)(?:仍|始[终終])?保留.{0,32}(?:索[赔賠]|追[偿償]|追究.{0,8}[责責]任)/u;
const annexDuty = /(?:[应應](?:[当當])?|[须須]|需)(?:按(?:照)?|依(?:照|[据據])?).{0,8}附件.{0,28}(?:提供|供[应應]|履行|交付|完成|[执執]行)/u;
const copies = /(?:本合同|本[协協][议議]|本契[约約])一式[零〇一二两兩三四五六七八九十百\d]+份/u;
const allocation = /各(?:[执執持]|留存|保留)[零〇一二两兩三四五六七八九十百\d]+份/u;
const annexIntro = /(?:合同|[协協][议議])?附件(?:包括|如下|有)[：:]$/u;
const annexNumber = /^\s*[（(](\d+)[)）]\s*/u;
const annexEffect = /附件.{0,20}[组組]成部分.{0,35}同等.{0,4}(?:效力|效[应應])/u;

function nextLine(lines,at) {
 const before=lines[at],after=lines[at+1];
 const a=locator.exec(before?.location||''),b=locator.exec(after?.location||'');
 // Page boundaries need original-layout context. A new page, a skipped line or a repeated
 // printed location cannot complete the previous sentence by inference.
 if(a&&b&&a[1]===b[1]&&Number(b[2])===Number(a[2])+1&&after.quote&&!after.optional)return after;
}

export function supplementalTerms(byLocation, groupKeys, visible, source) {
 const results=[];
 for(const [label,hits] of byLocation){
  if(!locator.test(label)||hits.length!==1)continue;
  const {line,lines}=hits[0];
  if(line.location!==label||line.optional||!item.test(line.quote)||option.test(line.quote))continue;
  const parts=[line];
  while(parts.length<16){
   const next=nextLine(lines,parts.at(-1).i);
   if(!next||item.test(next.quote)||option.test(next.quote)||optional.test(next.quote))break;
   if(end.test(parts.at(-1).quote)&&!/[；;]$/u.test(parts.at(-1).quote))break;
   parts.push(next);
  }
  const joined=parts.map(p=>p.quote).join(''),plain=normalize(joined.replace(item,''));
  let group,focus,context;
  if(line.service?.location&&line.service.location!==label&&/^(?:[免无無][费費償偿])/.test(plain)&&serviceWork.test(plain)){
   group='price';focus=plain;context=line.service;
  }else if(party.test(plain)&&reservation.test(plain)){
   const reserved=plain.split(/[。；;]/u).find(s=>reservation.test(s));
   if(!reserved)continue;
   group='delivery';focus=reserved;
   // A reserved remedy can belong to many categories. Keep it with an existing obligation
   // that cites this item instead of treating every retained right as a delivery obligation.
   const anchored=visible.filter(r=>parts.some(p=>p.location===r.location));
   if(!anchored.length)continue;
   group=anchored[0].category;
  }else if(party.test(plain)&&annexDuty.test(plain)){
   group='delivery';focus=plain.match(annexDuty)[0]+plain.split(annexDuty).at(-1);
  }else if(copies.test(plain)&&allocation.test(plain)){
   group='term';focus=plain;
   // If the originals clause introduces a numbered annex list on the same line, "includes:"
   // alone is unfinished. Only take a complete consecutive list followed by its disposition.
   if(annexIntro.test(joined)){
    let idx=1,next;
    while((next=nextLine(lines,parts.at(-1).i))&&Number(annexNumber.exec(next.quote)?.[1])===idx){
     if(option.test(next.quote)||optional.test(next.quote))break;
     parts.push(next);idx++;
    }
    if(idx===1||!next||!item.test(next.quote)||!annexEffect.test(next.quote)||!end.test(next.quote))continue;
    parts.push(next);
   }
  }else continue;
  const alias=groupKeys.get(group);
  if(!alias||!end.test(parts.at(-1).quote)||visible.some(r=>normalize(r.claim).includes(focus)))continue;
  if(parts.some(p=>byLocation.get(p.location)?.length!==1||option.test(p.quote)))continue;
  const proof=parts.map(({location,quote},i)=>({location,quote,role:'clause',...(i?{continuation:true}:{})}));
  if(context)proof.push({location:context.location,quote:context.quote,role:'context'});
  results.push({key:alias,kind:'clause',value:parts.map(p=>p.quote).join(''),paragraph_id:label,quote:line.quote,source,source_quotes:proof});
 }
 return results;
}
