const tag = /^\s*\[([A-Za-z][\w.-]*-[\w.-]+)\]\s*/u;
const squeeze = text => text.replace(/\s/gu, '');
const subclause = /^[(（]([a-z\d]+)[)）]\s*/iu;
const sectionHeader = /^([1-9]\d*)[.．、](?:\s|$)/u;
const page = label => /^(P\d+)-L\d+$/u.exec(label)?.[1];

function sourceLines(reads) {
  const entries = new Map();
  for (const read of reads) {
    if (!read.readArgs?.contract_review || read.historical_snapshot || !read.case_id ||
        !read.path || !read.sha256 || read.material_version == null) continue;
    for (const chunk of read.chunks || []) {
      if (!chunk.read_id || !Number.isInteger(chunk.ordinal) || typeof chunk.text !== 'string') continue;
      let section, sectionStart;
      const lines = chunk.text.split(/\r?\n/u).map((text, i) => {
        const label = tag.exec(text)?.[1] || (!i ? chunk.location : undefined);
        const body = text.replace(tag, '').trim();
        const number = sectionHeader.exec(body)?.[1];
        if (/^[(（][A-Z][)）]\s/u.test(body)) { section = undefined; sectionStart = undefined; }
        if (number) { section = number; sectionStart = i; }
        return {label, body, section, sectionStart};
      });
      const doc = JSON.stringify([read.case_id,read.path,read.sha256,read.material_version,read.revision_mode,chunk.ordinal]);
      lines.forEach((line, i) => {
        if (!line.label) return;
        if (!entries.has(line.label)) entries.set(line.label, []);
        entries.get(line.label).push({read,chunk,doc,lines,i});
      });
    }
  }
  return entries;
}

function locate(row, fields, entries) {
  const quote = row[fields.quote];
  if (typeof quote !== 'string' || squeeze(quote).length < 6) return;
  const needle = squeeze(quote), matches = new Map();
  for (const item of entries.get(row[fields.location]) || []) {
    const {i,lines,doc} = item, first = squeeze(lines[i].body);
    // PDF line wraps may continue a quotation. A new paragraph or page starts a new anchor.
    const firstPage = page(lines[i].label), number=Number(lines[i].label.split('-L')[1]);
    let text = first;
    for (let j=i+1; firstPage && j<lines.length && page(lines[j].label)===firstPage && text.length<first.length+needle.length; j++) {
      if (Number(lines[j].label.split('-L')[1])!==number+j-i) break;
      text += squeeze(lines[j].body);
    }
    const start = text.indexOf(needle);
    if (start < 0 || start >= first.length) continue;
    matches.set(JSON.stringify([doc,i,start]),item);
    const second = text.indexOf(needle,start+1);
    if (second >= 0 && second < first.length) return;
  }
  if (matches.size === 1) return matches.values().next().value;
}

function amendment(row,claim,support,quote,assertion) {
  const {read,chunk} = support;
  return {row,claim,source:{path:read.path,sha256:read.sha256,version:read.material_version,
    chunk:chunk.ordinal,read_id:chunk.read_id,quote,claim:assertion,
    ...(read.revision_mode ? {revision_mode:read.revision_mode} : {})}};
}

const actor = '(?:[甲乙丙丁]方|买方|買方|卖方|賣方|租客|业主|業主|承租人|出租人|采购人|採購人)';
const optionalPayment = new RegExp('^□([^：:，。；;]{2,8})[：:]('+actor+')'+
  '(?:在|于|於)?[\\s年月日前＿_]*向('+actor+')(支付|繳付|缴付)\\1(?=[\\s＿_元（(])','u');
const trigger = /^(?:\d+[.．、]\s*)?((?:当事人|當事人|双方|雙方)不[愿願](?:意)?(?:通过|通過)?([^，。；;]{2,16})解[决決])\s*[,，]\s*(或(?:者)?)\s*\2不成的[,，]$/u;

function qualifySameAnchor(row, fields, anchor) {
  const value=row[fields.claim], quote=row[fields.quote];
  const payment=optionalPayment.exec(quote);
  if (payment && /未(?:勾选|勾選|选定|選定)/u.test(value)) {
    const [,object,payer,payee,verb]=payment, original=payer+verb+object;
    if (payer!==payee && value.split(original).length===2 && !/向[^，；;。]+(?:支付|繳付|缴付)/u.test(value))
      return amendment(row,value.replace(original,payer+'向'+payee+verb+object),anchor,quote,quote);
  }
  const alt=trigger.exec(quote);
  if (!alt || !/(?:未(?:填写|填寫|选择|選擇|选定|選定)|留空|空白)/u.test(value)) return;
  const original=alt[2]+'不成';
  if (!value.startsWith(original) || !/^(?:时|時|的)[，,]?(?:按|可按|依)/u.test(value.slice(original.length))) return;
  return amendment(row,alt[1]+'，'+alt[3]+value,anchor,quote,quote);
}

const reference = /(?:未遵守|沒有遵從|没有遵从|未能遵守|未按|違反|违反|未履行)\s*(?:本(?:合同|協議|协议))?\s*(第\s*(\d+)\s*[(（]([a-z\d]+)[)）]\s*[条條款])/iu;
const uniform = text => squeeze(text).replace(/條/gu,'条').replace(/（/gu,'(').replace(/）/gu,')').toLowerCase();

function qualifyReference(row,fields,anchor,dropped,entries) {
  const quote=row[fields.quote], value=row[fields.claim], ref=reference.exec(quote);
  if (!ref || !uniform(value).includes(uniform(ref[1]))) return;
  const line=anchor.lines[anchor.i];
  if (line.section!==ref[2]) return;
  const target=ref[3].toLowerCase();
  const candidates=anchor.lines.filter(l=>l.sectionStart===line.sectionStart && page(l.label)===page(line.label) &&
    subclause.exec(l.body)?.[1]?.toLowerCase()===target);
  if (candidates.length!==1) return;
  const matches=[];
  for (const other of dropped) {
    const text=other[fields.quote], label=other[fields.location];
    if (label!==candidates[0].label || typeof text!=='string' || subclause.exec(text)?.[1]?.toLowerCase()!==target) continue;
    const condition=text.replace(subclause,'');
    if (!/^(?:如|若|當|当)[^。；;]+[,，][^。；;]*(?:须|須|应|應)[^。；;]+[。]$/u.test(condition)) continue;
    const support=locate(other,fields,entries);
    if (!support || support.doc!==anchor.doc || support.lines[support.i].sectionStart!==line.sectionStart ||
        uniform(value).includes(uniform(condition))) continue;
    const assertion='所引'+ref[1]+'（'+label+'）　'+condition;
    matches.push(amendment(row,value+'\n'+assertion,support,text,assertion));
  }
  if (matches.length===1) return matches[0];
}

const repairScope= /第\s*(\d+)\s*[(（]([a-z])[)）]\s*(?:或|及|和)\s*(?:第)?\s*(\d+)\s*[(（]([a-z])[)）]\s*[條条]/u;
const roman=['i','ii','iii','iv','v','vi','vii','viii','ix','x'];

// A numbered list can carry its own condition or exception. Stop at its full
// stop, and require every intervening enumerator and physical line in order.
function completeClause(anchor) {
  const {lines,i}=anchor, first=lines[i], m=/^(P\d+)-L(\d+)$/u.exec(first.label);
  if (!m || !subclause.test(first.body)) return;
  let quote='', count=0;
  for (let j=i; j<lines.length; j++) {
    const line=lines[j], label=/^(P\d+)-L(\d+)$/u.exec(line.label);
    if (!label || label[1]!==m[1] || Number(label[2])!==Number(m[2])+j-i || line.sectionStart!==first.sectionStart) return;
    if (j>i) {
      const sub=subclause.exec(line.body);
      if (sub) {
        if (sub[1]!==roman[count] || (!count && !/[—：:]$/u.test(quote)) ||
            (count && !/[；;](?:及|和|或)?$/u.test(quote))) return;
        count++;
      }
    }
    quote+=line.body;
    if (/[。]$/u.test(quote)) {
      if (/^[^。]*。$/u.test(quote) && (!/[—：:]/u.test(quote) || count>0)) return quote;
      return;
    }
  }
}

function exceptionAnchor(row,fields,entries) {
  // The sole allowed variation is a wrapped 引致/導致. The replacement
  // uses the complete receipt text and must also pass the clause checks.
  const quote=row[fields.quote];
  if (typeof quote!=='string' || quote.length<20 || !/[导導引]$/u.test(quote)) return;
  const prefix=squeeze(quote.slice(0,-1)), matches=new Map();
  for (const item of entries.get(row[fields.location])||[]) {
    const first=squeeze(item.lines[item.i].body), next=item.lines[item.i+1]?.body;
    if (!next?.startsWith('致') || ![prefix+'導',prefix+'导',prefix+'引'].includes(first)) continue;
    matches.set(JSON.stringify([item.doc,item.i]),item);
  }
  if (matches.size===1) return matches.values().next().value;
}

function qualifyException(row,fields,anchor,entries) {
  const value=row[fields.claim], pair=repairScope.exec(value);
  if (!pair || pair[1]!==pair[3] || pair[2]===pair[4] || !/(?:无须|無須|无需|無需)/u.test(value)) return;
  const full=completeClause(anchor), first=anchor.lines[anchor.i];
  if (!full || first.section!==pair[1] || !full.includes('故意或疏忽') || !value.includes('故意或疏忽')) return;
  const originalPair=repairScope.exec(full);
  if (!originalPair || uniform(originalPair[0])!==uniform(pair[0]) ||
      !/(?:无须|無須|无需|無需)(?:根據|根据)$/u.test(full.slice(0,originalPair.index))) return;
  const own=locate({...row,[fields.quote]:full},fields,entries);
  if (!own || own.doc!==anchor.doc) return;
  const sources=[amendment(row,value,own,full,full).source], notes=[];
  for (const letter of [pair[2],pair[4]]) {
    const found=anchor.lines.map((l,i)=>({l,i})).filter(({l})=>l.sectionStart===first.sectionStart &&
      page(l.label)===page(first.label) && subclause.exec(l.body)?.[1]===letter);
    if (found.length!==1) return;
    const {l,i}=found[0], text=completeClause({...anchor,i});
    if (!text || !/^[^，,。；;]{2,40}(?:须|須|应|應)/u.test(text) ||
        /(?:无须|無須|无需|無需|不(?:须|須|应|應))/u.test(text)) return;
    const support=locate({[fields.location]:l.label,[fields.quote]:text},fields,entries);
    if (!support || support.doc!==own.doc) return;
    const note='所引第'+pair[1]+'('+letter+')条（'+l.label+'）　'+text.replace(subclause,'');
    notes.push(note);
    sources.push(amendment(row,value,support,text,note).source);
  }
  if (notes.some(note=>value.includes(note))) return;
  return {row,claim:[value,...notes].join('\n'),quote:full,source:sources[0],sources};
}

function qualifyReferencedOptions(row,fields,anchor){
 const claim=row[fields.claim],quote=row[fields.quote];
 if(claim.includes('选项')||!anchor.read.path.toLowerCase().endsWith('.txt'))return;
 const ref=/本合同(第[一二三四五六七八九十百\d]+条)(?:所约定的|约定的|中的)([\p{Script=Han}]{2,12})(?=[，,。；;])/u.exec(quote);
 if(!ref||!claim.includes(ref[1])||!claim.includes(ref[2]))return;
 const lines=anchor.lines;
 const articles=lines.map((v,i)=>v.body.startsWith(ref[1])?i:-1).filter(i=>i>=0);
 if(articles.length!==1)return;
 const from=articles[0],to=lines.findIndex((v,i)=>i>from&&/^第[一二三四五六七八九十百\d]+条/u.test(v.body));
 if(to<0)return;
 const names=lines.flatMap((v,i)=> i>from&&i<to&&v.body.replace(/^\d+[.．、]\s*/u,'')===ref[2]?[i]:[]);
 if(names.length!==1)return;
 let i=names[0]+1;
 const options=[];
 while(i<to&&/^□[^□☑☒✓✔■√]+$/u.test(lines[i].body)){
  if(!/^H-L\d+$/u.test(lines[i].label||''))return;
  options.push(lines[i++]);
 }
 if(options.length<2||i>=to||!/^\d+[.．、]/u.test(lines[i].body))return;
 const sources=[],remarks=['所引'+ref[1]+ref[2]+'的选项在材料中均显示为空框，具体适用标准待确认。'];
 for(const o of options){
  const note='选项原文（'+o.label+'）'+o.body;remarks.push(note);
  sources.push(amendment(row,claim,anchor,o.body,note).source);
 }
 return {row,claim:[claim,...remarks].join('\n'),sources};
}

export function referencedConditions({rows,originalRows,fields,reads}) {
  const entries=sourceLines(reads);
  const dropped=originalRows.filter(r=>!rows.some(k=>r[fields.location]===k[fields.location] && r[fields.quote]===k[fields.quote]));
  return rows.flatMap(row=>{
    if (typeof row[fields.claim]!=='string') return [];
    const anchor=locate(row,fields,entries);
    const exception=anchor || exceptionAnchor(row,fields,entries);
    if (exception) {
      const result=qualifyException(row,fields,exception,entries);
      if (result) return result;
    }
    return anchor && (qualifyReferencedOptions(row,fields,anchor) || qualifySameAnchor(row,fields,anchor) || qualifyReference(row,fields,anchor,dropped,entries)) || [];
  });
}
