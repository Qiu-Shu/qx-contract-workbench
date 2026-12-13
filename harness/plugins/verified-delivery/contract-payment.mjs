// Input is the successful read_case_material payloads from this turn, in this case.
// Source offsets in receipts are Unicode code points. Do not use UTF-16 slice offsets.
const currencies = new Map(Object.entries({
  '人民币':'CNY', '人民币元':'CNY', RMB:'CNY', CNY:'CNY', '美元':'USD', USD:'USD', '欧元':'EUR', EUR:'EUR',
  '英镑':'GBP', GBP:'GBP', '港币':'HKD', '港元':'HKD', HKD:'HKD', '日元':'JPY', JPY:'JPY', '元':'元'
}));
const shifts = {'':0, '千':3, '万':4, '百万':6, '千万':7, '亿':8};
const totalDeclaration = /合同总(?:价款?|金额)\s*(?:为|共计|计)?\s*([^%]{1,80}?)\s*,(?!\d)/u;
const moneyLiteral = /^([A-Z]{3}|人民币|美元|欧元|英镑|港币|港元|日元)?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(百万|千万|千|万|亿)?\s*([A-Z]{3}|人民币元?|美元|欧元|英镑|港币|港元|日元|元)?$/iu;

function checkedAmount(quote, observed) {
  const declaration = totalDeclaration.exec(quote);
  if (!declaration) return observed == null;
  const literal = declaration[1].trim();
  const match = moneyLiteral.exec(literal);
  if (!match || observed?.literal !== literal) return false;
  const [, before, digits, scale='', after] = match;
  const prefix = currencies.get(before?.toUpperCase()), suffix = currencies.get(after?.toUpperCase());
  if ((before && !prefix) || (after && !suffix) || (!prefix && !suffix)) return false;
  if (prefix && suffix && prefix !== suffix && !(prefix === 'CNY' && suffix === '元')) return false;
  if ((prefix || suffix) !== observed.currency) return false;
  const [whole, fraction=''] = digits.replaceAll(',', '').split('.');
  if (whole.length + fraction.length > 24) return false;
  // Shift decimal digits without losing cents or precision for large contracts.
  const shift = shifts[scale], significant = whole + fraction.padEnd(shift, '0');
  const integer = significant.slice(0, whole.length + shift).replace(/^0+(?=\d)/, '');
  const decimal = significant.slice(whole.length + shift).replace(/0+$/, '');
  return observed.value === (decimal ? integer+'.'+decimal : integer);
}

function checkedTerm(term, read) {
  const s = term?.source;
  if (!s || s.case_id !== read.case_id || s.path !== read.path || s.sha256 !== read.sha256 ||
      s.version !== read.material_version || s.revision_mode !== (read.revision_mode ?? null) ||
      !/^[a-f0-9]{64}$/.test(s.sha256) || !Number.isInteger(s.version) || s.version < 1 ||
      !/^[a-f0-9-]{36}$/i.test(s.read_id) || !Number.isSafeInteger(s.start) || !Number.isSafeInteger(s.end) ||
      s.start < 0 || s.end <= s.start || !Array.isArray(read.chunks)) return null;
  const chunk = read.chunks.find(c => c.read_id === s.read_id && c.ordinal === s.ordinal && c.page === s.page && c.location === s.location);
  if (!chunk || typeof chunk.text !== 'string') return null;
  const chars = Array.from(chunk.text);
  if (s.end > chars.length || chars.slice(s.start,s.end).join('') !== s.quote) return null;
  if (term.comparison === 'fixed') {
    const quote=s.quote.normalize('NFKC'), rates=[...quote.matchAll(/(?<![\d.])(\d{1,3}(?:\.\d{1,6})?)\s*%/gu)];
    if (!checkedAmount(quote, term.basis_amount) || rates.length!==1 || !/^\d{1,3}(?:\.\d{1,6})?$/.test(term.percent) ||
        Number(rates[0][1])!==Number(term.percent) || Number(term.percent)>100 || !quote.includes(term.item) ||
        (term.phase && !quote.includes(term.phase+term.item)) ||
        (term.explicit_same && !['同一笔','同一','该笔','同笔','前述','上述'].some(word=>quote.includes(word+(term.phase||'')+term.item)))) return null;
  }
  return {term, chars};
}

function contiguousGap(a,b) {
  const l=a.term.source, r=b.term.source;
  if (l.read_id === r.read_id) return l.end<=r.start ? a.chars.slice(l.end,r.start).join('') : null;
  if (!Number.isSafeInteger(l.index) || !Number.isSafeInteger(r.index) || r.index!==l.index+1 || r.ordinal<=l.ordinal) return null;
  return a.chars.slice(l.end).join('')+'\n'+b.chars.slice(0,r.start).join('');
}

function samePayment(a,b) {
  const left=a.term, right=b.term;
  if (left.comparison!=='fixed' || right.comparison!=='fixed' || (!right.explicit_same && !right.phase) ||
      !left.basis || left.item!==right.item || left.basis!==right.basis || left.payer!==right.payer ||
      left.phase!==right.phase ||
      left.qualifier || right.qualifier || (right.contract_label && left.contract_label!==right.contract_label) ||
      left.percent===right.percent) return false;
  const aAmount=left.basis_amount, bAmount=right.basis_amount;
  if (bAmount && (!aAmount || aAmount.currency !== bAmount.currency || aAmount.value !== bAmount.value)) return false;
  const gap=contiguousGap(a,b);
  if (gap===null || gap.length>500) return false;
  for (const text of gap.normalize('NFKC').split(/[。;；！？!?\r\n]/u)) {
    const clause=text.replace(/^\s*(?:(?:第[一二三四五六七八九十百\d]+条|附件[一二三四五六七八九十百\d]+)\s*[、:：]?\s*)+/u,'').trim();
    if (!clause) continue;
    const timing=/^(?:签约|交付|验收|发货|交货)(?:之|以)?(?:前|后)(?:应当|应|须)?支付(?:该笔|同一笔)?(.+)$/u.exec(clause);
    if (!timing || timing[1]!==right.item && (b.confirmedLeft!==a || !['余款','尾款'].includes(timing[1]))) return false;
  }
  return true;
}

// A page-filtered read reports the number of chunks on that page. An absent page
// count (e.g. plain text) is unknown. Neither is the number returned by this call.
function checkReadCounts(line,reads) {
  if (!/(?:read_case_material|(?:本材料|本文件|该文件|该材料|本次读取|本次读回|读取结果|读取回执))/.test(line)) return line;
  const named=reads.filter(r=>line.includes(r.path));
  let selected=named.length?named:reads;
  for (const key of ['start','limit','page']) {
    const n=new RegExp('\\b'+key+'\\s*[=:：]\\s*(\\d+)','u').exec(line);
    if(n)selected=selected.filter(r=>(r.readArgs?.[key]??(key==='start'?0:undefined))===Number(n[1]));
  }
  // An explicit argument list with only limit describes the first, unfiltered
  // window. Later reads of the same file can return a different number.
  if (/[（(]\s*limit\s*=\s*\d+\s*[）)]/u.test(line)) {
    selected=selected.filter(r=>(r.readArgs?.start??0)===0&&r.readArgs?.page==null);
  }
  if(!selected.length)return line;
  const documents=new Set(selected.map(r=>JSON.stringify([r.path,r.sha256,r.material_version,r.revision_mode])));
  const common=fn=>{const values=new Set(selected.map(fn));return documents.size===1&&values.size===1?[...values][0]:undefined;};
  const pages=common(r=>r.page_count),returned=common(r=>r.chunks.length);
  const whole=common(r=>r.readArgs?.page==null&&r.status==='ready'?r.total_chunks:undefined);
  const available=common(r=>r.total_chunks);
  const withinPage=common(r=>r.readArgs?.page!=null?r.total_chunks:undefined);
  const fix=part=>part.replace(/(本次(?:实际)?(?:读到|读回|读取|返回)(?:了)?|(?:全文|本页)共(?:有|计)?|共(?:有|计)?|一共|总(?:计|共)|全文(?:仅有|仅|有)|(?:当前)?可用|已解析)(\s*)(\d+)(\s*)(页|个?片段|个(?=[，。；|\s]|$))/gu,
    (literal,label,gap,n,space,unit)=>{
      const batch=label.startsWith('本次');
      // A returned page count has different semantics from a material's page_count.
      if(batch&&unit==='页'||!batch&&unit==='个')return literal;
      const actual=batch?returned:unit==='页'?pages:label.startsWith('本页')?withinPage:
        /可用|已解析/u.test(label)?available:whole;
      if(Number.isSafeInteger(actual)&&actual>=0)return actual===Number(n)?literal:label+gap+actual+space+unit;
      if(unit==='页'&&actual===null)return '页数未提供';
      return (batch?'本次返回片段数':unit==='页'?'材料页数':'全文片段总数')+'须按相应读取范围核对';
    }).replace(/页数未提供(?=共|总)/gu,'页数未提供，')
    .replace(/(start\s*=\s*\d+)\s*超出(?:全文|原文|文件)\s*\d+\s*(?:字|字符)范围/giu,
      (original,param)=>returned===0?param+' 按片段序号定位，该次返回0个片段':original);
  return outsideLiterals(line,fix);
}

function outsideLiterals(text,edit) {
  const parts=text.split(/(「[^」\n]*」|“[^”\n]*”|"[^"\n]*"|`[^`\n]*`|(?:附件|合同|文件|材料)(?:原文)?(?:记载|载明|写明|约定|写道)[：:][^。！？|\n]*)/gu);
  return parts.map((part,i)=>i%2?part:edit(part)).join('');
}

function checkQuoteLocations(line,reads) {
  if(!line.includes('字符'))return line;
  const table=/^\s*\|/u.test(line),cells=table?line.split('|'):[line];
  const range=/字符(?:区间|范围)?\s*[：:]?\s*(\[\s*)?(\d+)(\s*(?:–|—|-|至|~|,|，)\s*)(\d+)(\s*[)）])?/gu;
  return cells.map((cell,i)=>cell.replace(range,(literal,bracket,lo,divider,hi,end,offset)=>{
    // Only an adjacent quoted passage (or the preceding quotation cell) can
    // supply an anchor. A random number elsewhere is not a material location.
    const before=cell.slice(0,offset);
    const inline=/(?:「([^」]+)」|“([^”]+)”)[（(，,；;\s]*(?:(?:版本\s*\d+|片段\s*\d+)[，,；;\s]*)*$/u.exec(before);
    let quoted=inline?.[1]??inline?.[2];
    if(!quoted&&table&&i>0&&/片段\s*\d+/u.test(before)){
      quoted=cells[i-1].trim().replace(/^「(.+)」$|^“(.+)”$/u,(_,a,b)=>a??b);
    }
    if(!quoted||bracket&&!end)return literal;
    const pending='字符范围待核'+(!bracket&&end?end:'');
    const ordinal=/片段\s*(\d+)/u.exec(before)?.[1];
    const version=/版本\s*(\d+)/u.exec(before)?.[1];
    const label=table?before:before.replace(inline?.[0]??'','');
    const file=/(?:^|[\s`《（(])([^\s`《》()（）]+\.(?:pdf|docx?|txt|md|xlsx?|pptx?))(?=$|[\s`》）)，,])/iu.exec(label)?.[1];
    const anchors=new Map();
    for(const read of reads){
      const path=read.path.replaceAll('\\','/');
      if(file&&file.replaceAll('\\','/')!==path&&file!==path.split('/').at(-1))continue;
      if(version!=null&&read.material_version!==Number(version))continue;
      if(ordinal==null&&(read.total_chunks!==1||read.readArgs?.page!=null))continue;
      for(const c of read.chunks){
        if(!c.read_id||typeof c.text!=='string'||ordinal!=null&&c.ordinal!==Number(ordinal))continue;
        for(let at=c.text.indexOf(quoted);at>=0;at=c.text.indexOf(quoted,at+1)){
          const start=Array.from(c.text.slice(0,at)).length,stop=start+Array.from(quoted).length;
          anchors.set(JSON.stringify([read.path,read.sha256,read.material_version,read.revision_mode,c.ordinal,start]),[start,stop]);
          if(anchors.size>1)return pending;
        }
      }
    }
    if(anchors.size!==1)return pending;
    const [start,stop]=anchors.values().next().value;
    if(start===Number(lo)&&stop===Number(hi))return literal;
    return literal.replace(/\d+(\s*(?:–|—|-|至|~|,|，)\s*)\d+/u,(_,sep)=>start+sep+stop);
  })).join(table?'|':'');
}

export function reviewReadNarration(text,reads) {
  const usable=reads.filter(r=>!r.historical_snapshot&&['ready','partial'].includes(r.status)&&
    Array.isArray(r.chunks)&&Number.isSafeInteger(r.total_chunks)&&r.total_chunks>=0);
  if(!usable.length||!text)return text;
  const hasOriginal=usable.some(r=>r.chunks.some(c=>c.read_id&&typeof c.text==='string'&&c.text.trim()));
  let fence='',quotation='';
  return text.split('\n').map(line=>{
    const delimiter=/^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if(delimiter){if(!fence)fence=delimiter;else if(delimiter[0]===fence[0]&&delimiter.length>=fence.length)fence='';return line;}
    if(fence||/^\s*>/.test(line)||!line.trim())return line;
    if(quotation){if(line.includes(quotation))quotation='';return line;}
    for(const [open,close] of [['「','」'],['“','”']]){
      if(line.lastIndexOf(open)>line.lastIndexOf(close)){quotation=close;return line;}
    }
    if(!/片段|字符|\d\s*页|任何|唯一完成|start\s*=/.test(line))return line;
    // A verbatim material passage can itself describe page counts or prior reads.
    if(usable.some(r=>r.chunks.some(c=>c.text?.includes(line.trim()))))return line;
    let checked=checkQuoteLocations(checkReadCounts(line,usable),usable);
    if(hasOriginal)checked=outsideLiterals(checked,part=>{
      const denial=/(?:我(?:们)?|本轮|本次)?(?:尚未|还未|没有)(?:实际)?(?:处理|读取|读到|读回|审阅)(?:过)?任何(?:案件材料(?:或合同内容)?|合同(?:内容|材料)|材料)(?=[，。；;、：:\s]|$)/gu;
      return part.replace(denial,'本轮已读到案件材料原文').replace(/(?:目前)?唯一完成的是(?=(?:确定|选择|查阅|读取).{0,24}(?:方法|技能))/gu,'另已');
    });
    return checked;
  }).join('\n');
}

export function paymentConflicts(reads,caseId) {
  if (!caseId || !Array.isArray(reads)) return [];
  const docs=new Map();
  for (const read of reads) {
    if (read?.case_id!==caseId || read.historical_snapshot || read.payment_review?.schema!==1 || !Array.isArray(read.payment_review.terms)) continue;
    const key=JSON.stringify([caseId,read.path,read.sha256,read.material_version,read.revision_mode??null]);
    if (!docs.has(key)) docs.set(key,new Map());
    const entries=docs.get(key);
    const anchors=read.payment_review.terms.map(term=>{
      const anchor=checkedTerm(term,read);
      if (!anchor) return null;
      const s=term.source;
      const key=JSON.stringify([s.read_id,s.start,s.end,term.percent]);
      if (!entries.has(key)) entries.set(key,anchor);
      return entries.get(key);
    });
    // The bridge only confirms pairs within a single read. Keep that link across repeated pages.
    if (Array.isArray(read.payment_review.conflicts)) for (const pair of read.payment_review.conflicts) {
      if (pair?.status==='different_rates_for_same_payment' && Number.isInteger(pair.left) &&
          pair.right===pair.left+1 && anchors[pair.left] && anchors[pair.right])
        anchors[pair.right].confirmedLeft=anchors[pair.left];
    }
  }
  const conflicts=[];
  for (const entries of docs.values()) {
    const terms=[...entries.values()].sort((a,b)=>a.term.source.ordinal-b.term.source.ordinal || a.term.source.start-b.term.source.start);
    for (let i=1;i<terms.length;i++) {
      if (samePayment(terms[i-1],terms[i]))
        conflicts.push({status:'different_rates_for_same_payment',left:terms[i-1].term,right:terms[i].term});
    }
  }
  return conflicts;
}

