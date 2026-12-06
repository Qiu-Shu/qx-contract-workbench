// A short ranked quotation sometimes points inside a form value or a wrapped
// subparagraph. Use only consecutive, issued physical lines on the same page.
const number=/^P(\d+)-L(\d+)$/u;
const item=/^[(（][a-z][)）]\s*/iu;
const subItem=/^[(（][ivx]+[)）]\s*/iu;
const optional=/[*＊□☐☑☒✓✔]|\[\s*(?:[xX])?\s*\]|[刪删劃划](?:去|除|掉)/u;
const ack=/^(?:[甲乙丙]方|[業业]主|[收付]款人|出租人|出借人|供[应應]商)[已經经\s]*(?:[确確][认認](?:已)?(?:收到|收[讫訖])|已收[讫訖])[^，,；;。！？\n]{0,30}(?:按金|押金|[保證证障]金|[款費费])[:：]?$/u;
const amount=/^(?:人民[币幣]|港[幣币]|港元|新[臺台][幣币]|[美澳]元|[$￥¥])\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?\s*(?:元|圆|圓|港元)?[。.]?$/u;
const compact=text=>text.normalize('NFKC').replace(/\s+/gu,'');
const stop=/[。！？!?]$/u;
const caveat=/^(?:但|惟|除非|僅|仅|除外|前款)/u;

export function hasPdfBranches(clauses){
 const labels=clauses.slice(1).flatMap(q=>q.quote.trim().match(subItem)||[]).map(s=>compact(s).toLowerCase());
 return new Set(labels).size>1&&clauses.every(q=>number.test(q.location));
}

export function anchoredPdfScope(label,quote,locations){
 const hits=locations.get(label),address=number.exec(label);
 if(!address||hits?.length!==1||typeof quote!=='string')return;
 const {line,lines}=hits[0],anchor=line.i;
 const at=i=>{
  const candidate=lines[i],printed=number.exec(candidate?.location||'');
  if(!printed||printed[1]!==address[1]||Number(printed[2])!==Number(address[2])+i-anchor||
     candidate.optional||optional.test(candidate.quote)||!candidate.quote)return;
  return candidate.quote.trim();
 };
 const proof=(start,end)=>{
  const original=lines.slice(start,end+1),needle=compact(quote),whole=compact(original.map(s=>s.quote).join(''));
  const offset=whole.indexOf(needle);
  const before=compact(lines.slice(start,anchor).map(s=>s.quote).join('')).length;
  if(!needle||offset<0||whole.indexOf(needle,offset+1)>=0||
     offset>=before+compact(line.quote).length||offset+needle.length<=before)return;
  return original.map((s,i)=>({role:'clause',location:s.location,quote:s.quote,...(i?{continuation:true}:{})}));
 };
 // Acknowledgement and filled currency amount are separate printed fields.
 const first=ack.test(at(anchor)||'')?anchor:anchor-1;
 if(ack.test(at(first)||'')&&amount.test(at(first+1)||'')&&
    !/[，,:：—]$/u.test(at(first-1)||'')&&!caveat.test(at(first+2)||''))return proof(first,first+1);

 // Walk back to the item's printed opener. A nested Roman alternative also
 // requires the parent which specifies whose remedy it is and when it applies.
 let start=anchor;
 while(start>=0&&anchor-start<14&&at(start)&&(!item.test(at(start))||subItem.test(at(start))))start--;
 if(!at(start)||!item.test(at(start)))return;
 const parts=[];
 for(let i=start;i<start+24&&at(i);i++){
  const text=at(i);
  if(i>start&&item.test(text)&&!subItem.test(text))break;
  parts.push(text);
  if(!stop.test(text))continue;
  if(subItem.test(at(i+1)||'')||caveat.test(at(i+1)||''))continue;
  if(i<anchor)return;
  const whole=parts.join('');
  const time=/(?:\d+|[一二三四五六七八九十百]+)\s*(?:个|個)?(?:工作日|日|天)/u.test(whole);
  const payment=/[(（][a-z][)）]\s*(?:如|若|在|当|當)/iu.test(whole)&&
   /支付|[繳缴][付交]|偿付|償付|付[还還]|清[偿償]/u.test(whole);
  const remedy=/以下|下列/u.test(whole)&&parts.some(s=>subItem.test(s))&&
   /重收|收回|解除|[终終]止/u.test(whole)&&/例外|除外|除非/u.test(whole);
  if(time&&(payment||remedy))return proof(start,i);
  return;
 }
}
