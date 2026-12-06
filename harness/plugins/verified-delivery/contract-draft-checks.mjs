import {contractCategory} from './contract-priority.mjs';

const tag=/^\s*\[([A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+)\]\s*/u;
const stem=text=>text.split(/[_./-]/u)[0];
const compact=text=>text.normalize('NFKC').replace(/\s+/gu,'');
const number=/^\s*(?:第[一二三四五六七八九十百\d]+[条條]|[（(][一二三四五六七八九十\d]+[）)]|[一二三四五六七八九十\d]+[、)）]|\d+[.．](?!\d)|\d+(?:[.．]\d+)+(?=甲方|乙方|双方|一方|任一|任何|不得|须|應當|应当|有权|有權|保证|保證|未经|未經))\s*/u;
const checked=/[✓✔☑☒■√✗✘]|\[\s*[xX×]\s*\]/u;
const emptyBox=/[□☐]|\[\s*\]/u;
const groupsAllowed=new Set(['delivery','acceptance','payment','termination','breach','price']);

// A draft check can refer back to a preceding read batch. Every span resolves against an issued
// chunk in this turn, on the same physical material version. The caller also rechecks that version.
function attestedChecks(reads){
 if(!reads.some(r=>r.obligation_review?.draft_checks?.length))return [];
 const chunks=new Map(), checks=new Map(),modes=new Set();
 for(const read of reads){
  if(read.historical_snapshot||!read.readArgs?.contract_review)continue;
  modes.add(JSON.stringify([read.case_id,read.path,read.material_version,read.sha256,read.revision_mode]));
  for(const chunk of read.chunks||[]){
   if(!chunk.read_id||typeof chunk.text!=='string')continue;
   const earlier=chunks.get(chunk.ordinal);
   if(earlier&&(earlier.chunk.text!==chunk.text||earlier.chunk.location!==chunk.location))return [];
   chunks.set(chunk.ordinal,{chunk,chars:Array.from(chunk.text),read});
  }
 }
 if(modes.size!==1)return [];
 function resolve(span){
  const entry=chunks.get(span?.chunk);
  if(!entry)return;
  const {chars,chunk,read}=entry,{start,end,text}=span;
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||end>chars.length||typeof text!=='string'||!text)return;
  const raw=chars.slice(start,end).join('');
  if(raw.split(/\r?\n/u).map(s=>s.replace(tag,'').trim()).join('')!==text)return;
  const line=chars.slice(0,start).join('').split(/\r?\n/u).at(-1);
  const label=tag.exec(line)?.[1]||tag.exec(raw)?.[1]||chunk.location;
  return {chunk:chunk.ordinal,start,end,raw,text,label,page:chunk.page,read_id:chunk.read_id,path:read.path,
   version:read.material_version,sha256:read.sha256,...(read.revision_mode&&{revision_mode:read.revision_mode})};
 }
 for(const read of reads){
  if(read.historical_snapshot||!read.readArgs?.contract_review)continue;
  for(const check of read.obligation_review?.draft_checks||[]){
   if(!groupsAllowed.has(check.group)||!['clause','choice_set'].includes(check.kind)||
      !Array.isArray(check.sections)||!Array.isArray(check.spans)||!check.spans.length)continue;
   const sections=check.sections.map(resolve),spans=check.spans.map(resolve);
   if([...sections,...spans].some(s=>!s))continue;
   const ordered=[...sections,...spans];
   if(ordered.some((s,i)=>i&&(s.chunk<ordered[i-1].chunk||s.chunk===ordered[i-1].chunk&&s.start<ordered[i-1].end)))continue;
   if(check.kind==='choice_set'&&(!sections.length||!spans.some(s=>emptyBox.test(s.text))||
      spans.some(s=>checked.test(s.text)||s.page!=null||/^P\d+-L\d+$/u.test(s.label))))continue;
   if(check.kind==='clause'&&spans.some(s=>checked.test(s.text)||emptyBox.test(s.text)))continue;
   const id=JSON.stringify([check.group,...spans.map(s=>[s.chunk,s.start,s.end])]);
   checks.set(id,{kind:check.kind,group:check.group,sections,spans});
  }
 }
 return [...checks.values()];
}

function citation(s,claim){
 const {chunk,start,end,read_id,path,sha256,version,revision_mode}=s;
 return {chunk,start,end,read_id,path,sha256,version,quote:s.raw,claim,...(revision_mode&&{revision_mode})};
}
function sameExcerpt(row,span,fields){
 if(row[fields.location]!==span.label)return false;
 const quote=compact(row[fields.quote]),text=compact(span.text);
 return quote.length>=2&&(text===quote||text.includes(quote)&&text.indexOf(quote)===text.lastIndexOf(quote));
}
function sourceQuote(span){return '（'+span.label+'）'+span.text;}
// A page is one native chunk. A later sentence quoted from that chunk does not prove a separate
// earlier duty in the same printed item. Numbered extracts must reach the same physical line.
function precedingDuties(check,rows,fields,reads){
 if(check.kind!=='clause'||check.spans.length!==1)return;
 const [span]=check.spans, sentences=span.text.match(/[^。！？]+[。！？]/gu)||[];
 if(sentences.length<2||sentences.join('')!==span.text||!/^\s*(?:[（(][一二三四五六七八九十\d]+[）)]|\d+[.．、]|[一二三四五六七八九十]+、)/u.test(span.text))return;
 const suffix=sentences.pop(),prefix=sentences.join('');
 if(/^(?:但|除|然而|否则|否則|上述|前述|前款|该等|該等)/u.test(suffix)||
    !/^(?:甲方|乙方|丙方|供方|需方|承包人|发包人|供应商|采购人)(?:必[须須]|[应應]当|應當|不得|[须須]|[应應]遵守)/u.test(prefix.replace(number,''))||
    sentences.slice(1).some(s=>!/^(?:[严嚴]禁|不得|必[须須]|[应應][当當]|[须須])/u.test(s)))return;
 const rawEnds=[...span.raw.matchAll(/[。！？]/gu)], last=rawEnds.at(-2);
 if(!last||rawEnds.length!==sentences.length+1)return;
 const raw=span.raw.slice(0,last.index+1);
 const preceding={...span,raw,text:prefix,end:span.start+Array.from(raw).length};
 const pieces=span.raw.split(/\r?\n/u);
 const rawChunk=reads.flatMap(r=>r.chunks||[]).find(c=>c.read_id===span.read_id)?.text;
 if(!rawChunk)return;
 const matches=rows.filter(row=>{
  const q=compact(row[fields.quote]);
  if(q.length<8||!compact(suffix).includes(q)||compact(span.text).indexOf(q)!==compact(span.text).lastIndexOf(q))return false;
  const place=row[fields.location];
  if(place===span.label&&tag.exec(pieces[0])===null&&!pieces.some(s=>tag.test(s))){
   const page=compact(rawChunk);
   return page.indexOf(q)>=0&&page.indexOf(q)===page.lastIndexOf(q);
  }
  const offset=compact(span.text).indexOf(q);
  let seen=0;
  for(const [i,line] of pieces.entries()){
   seen+=compact(line.replace(tag,'')).length;
   if(offset<seen)return place===(tag.exec(line)?.[1]||(!i&&span.label));
  }
  return false;
 });
 if(matches.length!==1||contractCategory(stem(matches[0][fields.group]))!==check.group)return;
 const row=matches[0],statement=compact(row[fields.claim]);
 // Demand a source phrase in the existing assertion. If it already speaks to either earlier
 // duty, leave partial paraphrases for review rather than duplicating or overriding them.
 const overlaps=(s,size)=>[...s.matchAll(/[\p{L}\p{N}]+/gu)].some(([part])=>{
  for(let i=0;i<=part.length-size;i++)if(statement.includes(part.slice(i,i+size)))return true;
  return false;
 });
 if(!overlaps(suffix,5)||sentences.some(s=>overlaps(s.replace(number,''),4)))return;
 return {row,source:preceding,claim:prefix.replace(number,'')};
}
function optionText(text){
 return text.replace(/[□☐]|\[\s*\]/gu,'〔未选〕').replace(/[_＿]{2,}/gu,'〔未填写〕')
  .replace(/([：:]|(?:其[他它]|[约約]定(?:的)?(?:服[务務])?(?:[标標][准準]|方式|地[点點])))\s+(?=[。；;])/gu,'$1〔未填写〕')
  .replace(/(每日|至|到|[，,])\s+(?=[时時](?:至|到|[）)]))/gu,'$1〔未填写〕');
}
function inheritedRole(check){
 if(check.kind!=='clause'||/^(?:[甲乙丙双各一]方|任[何一]|供方|需方|承包人|发包人|采购人|供应商)/u.test(check.spans[0].text.replace(number,'')))return;
 return check.sections.findLast(s=>/^(?:甲方|乙方|供方|需方|承包人|发包人|采购人|供应商)的(?:权利|义务|责任)/u.test(s.text.replace(number,'')));
}
function asFinding(check){
 const {sections,spans}=check;
 const title=sections.at(-1)?.text.replace(number,'');
 if(check.kind==='choice_set'){
  return title+'的方框均未勾选。';
 }
 const first=spans[0].text.replace(number,'');
 const scope=inheritedRole(check),actor=scope?scope.text.replace(number,'')+'：':'';
 // A continuation line can begin mid-word. Distinct complete printed clauses can also share a finding.
 return actor+spans.reduce((s,part,i)=>i?s+(/[。；;]$/u.test(s)?part.text.replace(number,''):part.text):first,'');
}

// An extra examination with its own trigger qualifies an existing examination right only if the
// two numbered sibling clauses share a procedure, governing section and an issued original anchor.
function examinationPeer(check,checks,rows,fields){
 if(check.kind!=='clause'||check.group!=='acceptance'||check.spans.length!==1)return;
 const text=check.spans[0].text;
 const procedure=/(?:[体體][检檢]|[检檢][验驗测測查]|[鉴鑑]定)/u.exec(text)?.[0];
 const sub=/^(\d+)[.．](\d+)\D/u.exec(text);
 if(!procedure||!sub||!/(?:增加|增[补補]|追加).{0,60}(?:[项項]目|[范範][围圍])/u.test(text))return;
 const neighbors=checks.filter(peer=>peer.group===check.group&&peer!==check&&peer.spans.length===1&&
  peer.sections.length===check.sections.length&&peer.sections.every((s,i)=>s.chunk===check.sections[i].chunk&&s.start===check.sections[i].start)&&
  new RegExp('^'+sub[1]+'[.．]'+(Number(sub[2])-1)+'\\D','u').test(peer.spans[0].text)&&
  peer.spans[0].text.includes(procedure)&&/(?:要求|提供|出具|重新)/u.test(peer.spans[0].text));
 if(neighbors.length!==1)return;
 const matches=rows.filter(row=>contractCategory(stem(row[fields.group]))===check.group&&
  row[fields.claim].includes(procedure)&&sameExcerpt(row,neighbors[0].spans[0],fields));
 if(matches.length===1)return matches[0];
}

// Retain the existing statement (including blank fields and qualifiers) of each option during a fold.
// Only distinct anchored peers from the same complete unchecked menu can free a slot.
export function applyDraftChecks({rows,fields,reads,groups=[],limit,prior=[],overflow}){
 const amendments=[],decisions=[], checks=attestedChecks(reads);
 const evidence=(row,parts)=>amendments.push({row,citations:parts.map(s=>citation(s,s.text))});
 const allClaims=()=>[...prior,...rows.map(r=>r[fields.claim])].map(compact);
 const alias=group=>[...new Set(rows.map(r=>stem(r[fields.group])).filter(s=>contractCategory(s)===group))];
 const pending=[];
 for(const check of checks){
  const {group,kind,sections,spans}=check;
  const entry={kind,group,sections:sections.map(s=>s.label),spans:spans.map(s=>({label:s.label,text:s.text})),status:'outside_scope'};
  decisions.push(entry);
  const aliases=alias(group);
  if(aliases.length>1||!(groups.length?groups.includes(group):aliases.length))continue;
  const selectedStem=aliases[0]||group;
  const anchored=rows.filter(r=>spans.some(s=>sameExcerpt(r,s,fields)));
  const claim=asFinding(check);
  if(kind==='choice_set'&&anchored.length){
   if(!anchored.every(r=>stem(r[fields.group])===selectedStem)||
      new Set(anchored.map(r=>spans.findIndex(s=>sameExcerpt(r,s,fields)))).size!==anchored.length||
      anchored.some(r=>!/(?:未(?:被)?[勾选選]|未定|未填|备选|尚未选)/u.test(r[fields.claim]))){
    entry.status='represented';continue;
   }
   if(anchored.length===1&&anchored[0][fields.claim].includes(claim)&&spans.every(s=>
      anchored[0][fields.quote]===s.text||anchored[0][fields.claim].includes(sourceQuote(s)))){
    entry.status='represented';continue;
   }
   const [first,...other]=anchored;
   const statements=anchored.map(r=>r[fields.claim]);
   statements.unshift(claim);
   for(const s of spans)if(!anchored.some(r=>sameExcerpt(r,s,fields)))statements.push(optionText(s.text));
   // Include the former primary excerpts when their rows cease being standalone findings.
   for(const r of other){
    const old=sourceQuote({label:r[fields.location],text:r[fields.quote]});
    if(!statements.includes(old))statements.push(old);
    rows.splice(rows.indexOf(r),1);
   }
   for(const s of spans){
    if(first[fields.location]===s.label&&first[fields.quote]===s.text)continue;
    const q=sourceQuote(s);if(!statements.some(t=>t.includes(q)))statements.push(q);
   }
   const rendered=statements.join('\n');
   if(first[fields.claim]===rendered){entry.status='represented';continue;}
   first[fields.claim]=rendered;
   evidence(first,spans);
   entry.status=other.length?'merged':'supplemented';
   continue;
  }
  const missing=precedingDuties(check,rows,fields,reads);
  if(missing){
   missing.row[fields.claim]+='\n'+missing.claim+'\n'+sourceQuote(missing.source);
   evidence(missing.row,[missing.source]);entry.status='supplemented';continue;
  }
  if(anchored.length||spans.every(s=>allClaims().some(claim=>claim.includes(compact(s.text.replace(number,'')))))){
   entry.status='represented';continue;
  }
  const related=examinationPeer(check,checks,rows,fields);
  if(related){
   related[fields.claim]+='\n'+claim+'\n'+sourceQuote(spans[0]);
   evidence(related,spans);entry.status='supplemented';continue;
  }
  pending.push({check,entry,selectedStem,claim});
 }
 for(const {check,entry,selectedStem,claim} of pending){
  const peers=rows.filter(r=>stem(r[fields.group])===selectedStem);
  const full=limit&&peers.length>=limit;
  if(full&&!overflow){entry.status='capacity';continue;}
  const {spans,kind}=check,first=spans[0];
  const role=inheritedRole(check);
  const simple=(peers.length?peers:rows).every(r=>r[fields.group]===stem(r[fields.group]));
  const value=[claim,...(kind==='choice_set'?spans.map(s=>optionText(s.text)):[]),...spans.slice(1).map(sourceQuote),
   ...(role?[sourceQuote(role)]:[])].join('\n');
  const key=simple?selectedStem:selectedStem+'_source_'+first.label+'_'+first.start;
  if(!simple&&peers.some(r=>r[fields.group]===key)){entry.status='represented';continue;}
  const row={[fields.group]:key,[fields.claim]:value,[fields.location]:first.label,[fields.quote]:first.text};
  if(full){
   entry.status='capacity';
   overflow.push({row,check,role});
   continue;
  }
  rows.push(row);evidence(row,role?[...spans,role]:spans);entry.status='added';
 }
 return {decisions,amendments};
}
