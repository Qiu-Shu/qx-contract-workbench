// Locate summary excerpts against contiguous, receipt-backed PDF lines in a numbered material read.
const pageLine=/^\[(P(\d+)-L(\d+))\][ \t]+(.+)$/u;
const marginal=/^[—–-]\s*\d+\s*[—–-]$/u;
const compact=s=>s.replace(/\s/gu,'');
const tokenShape=s=>s.replace(/(?<=[\dA-Za-z])[\t\p{Zs}]+(?=[\dA-Za-z])/gu,'\u0000').replace(/[\s□☐\uF0A3]/gu,'');
const endSentence=/[。！？!?；;]\s*$/u;

function indexLines(reads){
 const rows=new Map();
 for(const read of reads){
  if(!read.readArgs?.contract_review||read.historical_snapshot||!read.path)continue;
  const pdf=read.path.toLowerCase().endsWith('.pdf');
  if(!pdf&&!read.path.toLowerCase().endsWith('.txt'))continue;
  for(const chunk of read.chunks||[]){
   if(!chunk.read_id||typeof chunk.text!=='string')continue;
   const native=pdf&&/^page:(\d+):native:chars:0-(\d+)$/u.exec(chunk.location);
   if(pdf&&(!native||Number(native[1])!==chunk.page||Number(native[2])!==Array.from(chunk.text).length))continue;
   let number=0;
   for(const line of chunk.text.matchAll(/^([^\r\n]*)/gmu)){
    // In multiline matching CRLF has an empty position between CR and LF. Only count physical starts.
    if(line.index&&chunk.text[line.index-1]==='\r'&&chunk.text[line.index]==='\n')continue;
    number++;
    if(!line[0].trim())continue;
    const m=pdf?[null,'P'+String(chunk.page).padStart(3,'0')+'-L'+String(number).padStart(3,'0'),chunk.page,number,line[0]]:pageLine.exec(line[0]);
    if(!m)continue;
    const pos=line.index+line[0].length-m[4].length;
    const row={label:m[1],page:Number(m[2]),line:Number(m[3]),text:m[4],pos,chunk,read,pdf};
    const prior=rows.get(row.label);
    if(prior&&(prior.pos!==pos||prior.chunk.ordinal!==chunk.ordinal||prior.read.sha256!==read.sha256||prior.read.path!==read.path))return [];
    rows.set(row.label,row);
   }
  }
 }
 return [...rows.values()].sort((a,b)=>a.page-b.page||a.line-b.line);
}

function linked(a,b){
 if(!b||a.read.path!==b.read.path||a.read.sha256!==b.read.sha256)return false;
 if(a.pdf)return a.chunk.ordinal===b.chunk.ordinal&&a.page===b.page&&b.line===a.line+1;
 if(a.chunk.ordinal===b.chunk.ordinal){
  const gap=a.chunk.text.slice(a.pos+a.text.length,b.pos);
  if(!/^\r?\n\[P\d+-L\d+\][ \t]+$/u.test(gap))return false;
 }else if(a.chunk.ordinal+1!==b.chunk.ordinal||!/^\s*$/u.test(a.chunk.text.slice(a.pos+a.text.length))||
    !/^\s*\[P\d+-L\d+\][ \t]+$/u.test(b.chunk.text.slice(0,b.pos)))return false;
 return a.page===b.page?b.line===a.line+1:b.page===a.page+1&&b.line===1;
}

function projection(lines){
 let flat='';const offsets=[];
 for(const [i,l] of lines.entries()){
  if(i&&!linked(lines[i-1],l)){flat+='\0';offsets.push(null);}
  if(l.line===1&&marginal.test(l.text))continue;
  for(let j=0;j<l.text.length;j++)if(!/\s/u.test(l.text[j])){
   flat+=l.text[j];offsets.push([i,j]);
  }
 }
 return {flat,offsets};
}

function unique(hay,needle){
 const i=hay.indexOf(needle);
 return i>=0&&hay.indexOf(needle,i+1)<0?i:-1;
}

function anchor(proj,lines,needle,at,claim){
 let {flat,offsets}=proj;
 // Empty sign boxes can be omitted by a model. Restore only these literal signs, never a checked mark.
 if(needle.length>=8&&unique(flat,needle)<0&&/[□☐\uF0A3]/u.test(flat)){
  const keep=Array.from({length:flat.length},(_,i)=>i).filter(i=>!/[□☐\uF0A3]/u.test(flat[i]));
  flat=keep.map(i=>flat[i]).join('');offsets=keep.map(i=>offsets[i]);
 }
 let n=unique(flat,needle);
 if(needle.length<5){
  // A short word alone proves no location. Require the consecutive sentence and the claim to share a distinctive literal continuation.
  if(needle.length<2||at<1||!lines[at-1].text.trimEnd().endsWith(needle)||!linked(lines[at-1],lines[at]))return;
  const shared=compact(lines[at].text).match(/[^。，；：:、（）()]{6,}/gu)||[];
  if(!shared.some(w=>claim.includes(w)))return;
  n=unique(flat,needle+compact(lines[at].text));
 }
 if(n<0)return;
 const [first,from]=offsets[n],[last,to]=offsets[n+needle.length-1];
 if(Math.abs(first-at)>1||lines[at].page!==lines[first].page)return;
 return {first,from,last,end:to+1};
}

function completeSentence(locs,lines,claim){
 const {last,end}=locs,l=lines[last];
 if(l.text.slice(end).trim()||endSentence.test(l.text))return;
 let suffix='';
 for(let j=last+1;j<lines.length&&j<=last+3;j++){
  if(!linked(lines[j-1],lines[j])||lines[j].page!==l.page)return;
  const body=lines[j].text;
  if(/^\s*(?:[（(][一二三四五六七八九十\d]+[)）]|\d+[．、]|第.{1,4}[条條])/u.test(body))return;
  const tail=/[。！？!?；;]/u.exec(body);
  suffix+=body.slice(0,tail?tail.index+1:body.length);
  if(tail){
   const words=compact(suffix).match(/[\p{Script=Han}]{4,}/gu)||[];
   const corroborated=words.some(w=>Array.from({length:w.length-3},(_,i)=>w.slice(i,i+4)).some(word=>claim.includes(word)));
   if(corroborated){locs.last=j;locs.end=tail.index+1;}
   return;
  }
 }
}

function fragments(lines,span){
 const parts=[];
 for(let i=span.first;i<=span.last;i++){
  const l=lines[i];if(l.line===1&&marginal.test(l.text))continue;
  const start=l.pos+(i===span.first?span.from:0),end=l.pos+(i===span.last?span.end:l.text.length);
  const value=l.chunk.text.slice(start,end);
  const prev=parts.at(-1);
  if(prev&&prev.page===l.page&&prev.chunk===l.chunk.ordinal){
   prev.text+='\n'+value;prev.to=end;
  }else parts.push({label:l.label,page:l.page,text:value,read:l.read,chunk:l.chunk.ordinal,part:l.chunk,from:start,to:end});
 }
 return parts.map(({label,text,read,chunk,part,from,to})=>({label,text,path:read.path,sha256:read.sha256,version:read.material_version,chunk,read_id:part.read_id,
  start:Array.from(part.text.slice(0,from)).length,end:Array.from(part.text.slice(0,to)).length,raw:part.text.slice(from,to)}));
}

function supportedEffect(claim,raw,lines){
 const parts=claim.split(/[；;]/u);
 if(parts.length!==2||!raw.includes('生效')||!compact(raw).includes(compact(parts[0]))||
    !/(?:合同|履行|协议|協議)(?:的)?(?:期限|期间|期間|有效期|存续期|存續期).{0,20}(?:以|按|依).{1,35}(?:为准|為準)/u.test(parts[1]))return;
 // A separately stated duration or governing reference can support an additional assertion.
 const source=lines.map(l=>compact(l.text)).join('');
 if(/(?:合同|履行|协议|協議)(?:的)?(?:期限|期间|期間|有效期|存续期|存續期)[：:为為自从從以按]|(?:期限|期间|期間)[^。；]{0,6}(?:按|依|以).{1,35}(?:为准|為準)/u.test(source))return;
 return parts[0]+'。';
}

export function prepareDefaultEvidence(reads){
 const lines=indexLines(reads),proj=projection(lines),labels=new Map(lines.map((l,i)=>[l.label,i]));
 return (row,f)=>{
  const at=labels.get(row[f.location]),original=row[f.quote],claim=row[f.claim];
  if(at===undefined||typeof original!=='string'||original.length>1600||!original||/\[P\d+-L\d+\]/u.test(original))return;
  const span=anchor(proj,lines,compact(original),at,compact(claim));if(!span)return;
  if(tokenShape(fragments(lines,span).map(p=>p.text).join('\n'))!==tokenShape(original))return;
  const days=/(?<=超[过過])[\t \u00a0　_＿]+(?=[日天](?:仍|并|並|未|内|內|的|后|後))/gu;
  const gaps=Array.from(original.matchAll(days));
  const duration=gaps.length&&gaps.length===Array.from(claim.matchAll(days)).length&&
   gaps.length===Array.from(lines[span.first].text.matchAll(days)).length?claim.replace(days,'〔未填写〕'):null;
  // Extend a displaced fragment, or a physical break splitting a modal verb in two.
  if(duration||at!==span.first||/(?:有|无|無|应|應)$/u.test(original)&&/^(?:[权權]|当|當)/u.test(lines[span.last+1]?.text||'')){
   completeSentence(span,lines,compact(claim));
  }
  const parts=fragments(lines,span),first=parts[0];if(!first)return;
  const amended=duration||supportedEffect(claim,first.text,lines);
  const changed=at!==span.first||parts.length>1||compact(first.text)!==compact(original)||
    (/\s+(?=[\d０-９])/u.test(original)&&/\n[\d０-９]/u.test(first.text))||amended;
  if(!changed)return;
  let value=amended||claim;
  for(const p of parts.slice(1)){
   const attachment='续文（'+p.label+'）'+p.text.replace(/\n/gu,'');
   if(!value.includes(attachment))value+='\n'+attachment;
  }
  return {parts,claim:value};
 };
}

