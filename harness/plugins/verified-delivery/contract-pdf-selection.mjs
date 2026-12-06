// Apply current PDF marks only to a finding whose quote still points to the marked form.
const compact = s => s.normalize('NFKC').replace(/\s+/gu, '').replace(/於/gu,'于');
const escapeRx = s => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

function exactCitation(read, chunk, span, claim) {
 return {path:read.path, sha256:read.sha256, version:read.material_version, chunk:chunk.ordinal,
         read_id:chunk.read_id, quote:span.quote, start:span.start, end:span.end, claim};
}

function atAnchor(row, fields, mark, chunk, chars) {
 const location=row[fields.location], quote=row[fields.quote];
 if(typeof quote!=='string'||compact(quote).length<4)return false;
 const parts=quote.split(/\r\n|\n|\r/u).map(line=>/^(?:\[(P\d+-L\d+)\]\s*)?(.+)$/u.exec(line));
 if(parts.some(part=>!part))return false;
 const matchesLabel=(label,span)=>{
  const named=/^P(\d+)-L(\d+)$/u.exec(label);
  return named&&Number(named[1])===chunk.page&&chunk.location.includes(':chars:0-')&&
   Number(named[2])===chars.slice(0,span.start).join('').split(/\r\n|\n|\r/u).length;
 };
 return mark.lines.slice(0,mark.anchor+1).some((first,i)=>{
  if(location!==chunk.location&&!matchesLabel(location,first))return false;
  const spans=mark.lines.slice(i,i+parts.length);
  if(spans.length!==parts.length||!parts.every(([,label,part],j)=>
   (!label||matchesLabel(label,spans[j]))&&(parts.length===1?spans[j].quote.includes(part):spans[j].quote===part)))return false;
  const physical=parts.length===1?parts[0][2]:chars.slice(first.start,spans.at(-1).end).join('');
  return chunk.text.indexOf(physical)===chunk.text.lastIndexOf(physical);
 });
}

// A printed star can apply to the following choice list. Only publish a filled
// period when the bridge separately checked the field itself for strokes.
function correctPeriodScope(claim, mark) {
 const lead=mark.lines[mark.anchor-1]?.quote;
 if(!lead||mark.retained_lead!==lead)return;
 const filled=lead.replace(/[，,\s]*\*\s*$/u,'');
 if(/[＿_□☐]/u.test(filled)||compact(filled).match(/\d{4}年\d{1,2}月\d{1,2}日/gu)?.length!==2)return;
 const label=/^([^:：]{1,24})[:：]/u.exec(mark.lead_search||lead)?.[1].trim();
 if(!label)return;
 const scoped=new RegExp('^'+escapeRx(label)+'(?:的)?(?:是否|能否)(?:[适適]用|生效)\\s*待核(?:[实實])?$','u');
 const clauses=claim.split(/([；;。])/u);
 const pending=clauses.findIndex(part=>scoped.test(part.split(/[，,]/u).at(-1).trim()));
 // A model can report the empty boxes while still repeating the crossed duty.
 // Only replace a single list statement scoped to this field and its printed payer.
 const heading=mark.search_text||mark.dropped;
 const payer=/^(.{1,16}?)(?:必[须須]|[须須应應])/u.exec(heading)?.[1];
 const unchecked=part=>{
  const body=compact(part.replace(/[（(][^（）()]*[）)]/gu,''));
  return payer&&body.startsWith(compact(label))&&body.includes(compact(payer))&&
   !/[，,：:划劃删刪]|另行|另付|另收|除外|除非/u.test(body)&&
   /(?:繳付|缴付|支付).*(?:[項项]目|清[單单])(?:均|全部|皆)?未(?:予)?[勾选選]{1,3}$/u.test(body);
 };
 const matches=clauses.flatMap((part,i)=>unchecked(part)?[i]:[]);
 const index=pending>=0?pending:matches.length===1?matches[0]:-1;
 if(index<0)return;
 const stated='原件填写「'+filled+'」';
 const cancellation='原件划去「'+mark.dropped.replace(/\s*[-—–：:]$/u,'')+
  '」及其下清单，各项均未勾选，'+(/繳|缴|支付/u.test(mark.dropped)?'此处未约定支付这些费用':'此处未选定该项义务');
 const fragments=pending>=0?clauses[index].split(/([，,])/u):[];
 fragments.pop();
 if(fragments.length)fragments.pop();
 for(const belongs of [
  s=>/^(?:且|但)?(?:原文|原件|文本)(?:保留|有|印有|留有)[^，,]{0,16}[删刪]除[标標][记記]$/u.test(s),
  s=>s.startsWith(label)&&/(?:清[单單]|[项項]目)[^，,]{0,15}未(?:予)?[勾选選]{1,3}$/u.test(s)
 ]){
  if(fragments.length&&belongs(fragments.at(-1).trim()))fragments.splice(-2);
 }
 // Update the values of this field only. A separate surcharge or other
 // promise may share the same sentence immediately after the date range.
 const date='[0-9０-９]{4}年[0-9０-９]{1,2}月[0-9０-９]{1,2}日';
 const range=new RegExp('^'+escapeRx(label)+'[：:]?[由从從自]?'+date+'(?:[开開]始|起|生效)?[，,]?(?:及|[并並])?(?:至|到|在|[于於])?'+date+
  '(?:[届屆][满滿]|[结結]束|止|到期)?(?:[（(]包括首尾[两兩]日[）)])?(?=$|[，,])','u');
 clauses[index]=fragments.join('');
 let dateRow=-1;
 for(let i=0;i<clauses.length;i+=2){
  if(range.test(clauses[i])){
   if(dateRow!==-1)return;
   dateRow=i;
  }else if(clauses[i].includes(label)&&/\d+\s*年/u.test(clauses[i]))return;
 }
 if(dateRow!==-1)clauses[dateRow]=clauses[dateRow].replace(range,()=>stated);
 const previous=clauses[index];
 clauses[index]=(previous?previous+'，':'')+(dateRow===-1?stated+'。':'')+cancellation;
 return clauses.join('');
}

function fixClaim(claim, mark) {
 if(typeof claim!=='string')return;
 if(mark.kind==='struck_alternative'){
  if(mark.lines.length>mark.anchor+1&&mark.retained_continuation!==mark.lines[mark.anchor+1].quote)return;
  const choice='(?:'+[...new Set([mark.dropped,mark.search_text].filter(Boolean))].map(escapeRx).join('|')+')';
  const indication=new RegExp('(?:原文|原件|材料|文本)?(?:未(?:[见見]|明[确確]|[显顯]示)?|[无無]法(?:[确確][认認]|判[断斷]))(?:已|是否)?(?:[删刪](?:去|除)|[划劃](?:去|掉))\\s*[「“『"‘]?'+choice+'[」”』"’]?(?:的[标標][记記])?', 'u');
  const kept=[mark.retained,...mark.lines.slice(mark.anchor+1).map(s=>s.quote)].join(' ').replace(/。$/u,'');
  const correction='原件划去「'+mark.dropped+'」，保留「'+kept+'」';
  // Consume only the status of the same field. Uncertainty about another
  // charge, attachment or right in the same finding must be preserved.
  const status='(?:故|因此)?(?:[该該本此](?:[项項](?:[权權]利)?|(?:提前)?[终終]止[权權]|[条條]款|[权權]利))?(?:是否|能否)(?:[适適]用|(?:已)?[选選]定|生效)[，,]?待核(?:[实實])?';
  if(indication.test(claim)){
   const unresolved=new RegExp(indication.source+'(?:[，,]'+status+')?','u');
   return claim.replace(unresolved,()=>correction);
  }
  const deletion='(?:[删刪](?:除|去)|[划劃](?:去|掉))';
  const negative='(?:未|[没沒]有?)';
  const neither='(?:'+negative+deletion+'(?:任一|任何一[个個]?|任何)[选選][项項]|'+
   '(?:[两兩](?:[个個])?[选選]?[项項]|[选選][项項])(?:均|皆|都)?'+negative+'(?:被)?'+deletion+')';
  const fieldStatus=new RegExp('^(?:'+neither+'|'+status+'|[删刪]除[标標][记記]未[处處]理|'+
   '(?:[暂暫尚仍]|目前)?(?:[无無]法|不能|未能)(?:[确確][定认認]|判[断斷])(?:是否[适適]用)?)$','u');
  // The mark supplies the verdict. Remove only adjacent statements about this
  // field; a named fee, annex or other condition can appear in the same sentence.
  const statusEnd=(start,needsComma)=>{
   let end=start;
   for(const match of claim.slice(start).matchAll(/([，,]?)([^，,；;。！？!?]+)/gu)){
    if(match.index!==end-start||((end!==start||needsComma)&&!match[1])||!fieldStatus.test(match[2].trim()))break;
    end+=match[0].length;
   }
   return end;
  };
  const quoted=/(?:(?:原文|原件|文本)(?:[为為]|[载載]明|以[「“『"‘][*＊][」”』"’][标標]示)?)?[「“『"‘]([^「“『"‘」”』’]+[／/][^「“『"‘」”』’]+)[」”』"’]/u;
  const literal=quoted.exec(claim);
  if(literal){
   const printed=compact(literal[1]).replace(/^\*/u,'');
   const drops=[mark.dropped,mark.search_text].filter(Boolean).map(compact);
   const keeps=[mark.retained,mark.retained_search].filter(Boolean).map(compact);
   const [first,second,...other]=printed.split('/');
   if(second&&!other.length&&((drops.includes(first)&&keeps.some(k=>second.startsWith(k)))||
       (keeps.includes(first)&&drops.some(k=>second.startsWith(k))))){
    const after=literal.index+literal[0].length,end=statusEnd(after,true);
    if(end>after)return claim.slice(0,literal.index)+correction+claim.slice(end);
   }
  }else if(new RegExp('^'+neither+'(?=$|[，,；;。！？!?])','u').test(claim)){
   return correction+claim.slice(statusEnd(0,false));
  }
  // A direct selection of the deleted alternative or a bare verdict about this
  // anchored field. Quoting a crossed option as excluded must stay unchanged.
  const selected=new RegExp('^(?:合同|原件|原文|双方|雙方)?(?:已)?(?:[勾选選擇择]+)(?:了)?\\s*[「“『"‘]?'+choice+'[」”』"’]?$','u');
  const noRight=/^(?:(?:本|此|这|這|[该該])(?:[项項](?:[权權]利)?|[条條]款|[权權]利|[约約]定|[选選][项項]))?(?:(?:尚?未|[没沒]有)(?:被)?[勾选選擇择中定]+|不[适適]用)$/u;
  const fixed=claim.replace(/[^，,；;。！？!?]+/gu,s=>selected.test(s.trim())||
   (noRight.test(s.trim())&&/^不[适適]用$/u.test(mark.dropped))?correction:s);
  return fixed!==claim?fixed:undefined;
 }
 if(mark.kind!=='struck_unchecked_list')return;
 const period=correctPeriodScope(claim,mark);
 if(period)return period;
 const forms=[compact(mark.dropped),compact(mark.search_text||mark.dropped)];
 let replaced=false;
 const corrected=claim.replace(/[^，,；;。！？!?]+/gu,part=>{
  const normalized=compact(part);
  if(replaced||!/(?:须|須|应|應|必[须須])/u.test(normalized)||
     /[刪删劃划]|[未不](?:[选選]|[适適]用|成立)|不生效/u.test(normalized))return part;
  // Require a positive duty with the same verbatim opening as the cancelled heading.
  if(!forms.some(form=>{
   let k=0;while(k<form.length&&k<normalized.length&&form[k]===normalized[k])k++;
   return k>=8&&/(?:须|須|应|應|必[须須])/u.test(form.slice(0,k));
  }))return part;
  replaced=true;
  return '原件在「'+mark.dropped+'」上划线，并划去其下未勾选的清单，此处未选定该项义务';
 });
 return replaced?corrected:undefined;
}

export function correctPdfSelectionRows(table, fields, reads) {
 if(!table||!fields||!reads.length||new Set(reads.map(r=>JSON.stringify([r.case_id,r.path,r.material_version,r.sha256]))).size!==1)return null;
 const changed=new Map(), citations=[], seen=new Set();
 for(const read of reads){
  if(read.historical_snapshot||!read.readArgs?.contract_review||!read.path?.toLowerCase().endsWith('.pdf'))continue;
  for(const mark of read.pdf_selection_review?.marks||[]){
   const id=JSON.stringify([mark.chunk,mark.anchor,mark.lines?.[0]?.start,mark.kind]);
   if(seen.has(id))continue;
   seen.add(id);
   const chunk=read.chunks?.find(c=>c.ordinal===mark.chunk&&c.read_id&&c.read_id===mark.read_id&&c.page===mark.page);
   if(!chunk||!/^page:\d+:native:chars:\d+-\d+$/u.test(chunk.location)||!Array.isArray(mark.lines)||!mark.lines[mark.anchor]||
      !['struck_alternative','struck_unchecked_list'].includes(mark.kind)||!mark.dropped)continue;
   const chars=Array.from(chunk.text);
   if(!mark.lines.every((s,i)=>Number.isSafeInteger(s.start)&&Number.isSafeInteger(s.end)&&s.start>=0&&s.end>s.start&&s.end<=chars.length&&
                         typeof s.quote==='string'&&chars.slice(s.start,s.end).join('')===s.quote&&
                         (!i||/^(?:\r\n|\n|\r)$/u.test(chars.slice(mark.lines[i-1].end,s.start).join('')))))continue;
   const matches=table.rows.filter(row=>atAnchor(row,fields,mark,chunk,chars));
   if(matches.length!==1)continue;
   const row=matches[0], previous=row[fields.claim], fixed=fixClaim(previous,mark);
   if(!fixed||fixed===previous)continue;
   changed.set(previous,{path:read.path,sha256:read.sha256,version:read.material_version,fixed});
   row[fields.claim]=fixed;
   // Keep the lead, operative sentence and continuation as distinct clickable source spans.
   // For a cancelled list, the full sequence (including every empty box) is a single raw span.
   const runs=mark.lines.slice(0,mark.anchor+1);
   if(mark.anchor+1<mark.lines.length){
    const start=mark.lines[mark.anchor+1].start, end=mark.lines.at(-1).end;
    runs.push({start,end,quote:chars.slice(start,end).join('')});
   }
   citations.push(...runs.map(s=>exactCitation(read,chunk,s,fixed)));
  }
 }
 if(!changed.size)return null;
 return {draft:table.render(),citations,rebindCitation:c=>{
  const change=changed.get(c?.claim);
  if(!change||c.path!==change.path||c.sha256!==change.sha256||c.version!==change.version)return c;
  return {...c,claim:change.fixed};
 }};
}

