// The model can nominate a location. The expansion is rendered from its attested source wording.
import {contractCategory} from './contract-priority.mjs';
import {supplementalTerms} from './contract-supplement-terms.mjs';
import {formCandidates} from './contract-form-evidence.mjs';
import {anchoredPdfScope,hasPdfBranches} from './contract-pdf-scope.mjs';
const tag=/^\s*\[([A-Za-z][\w]*(?:-[\w]+)+)\]\s*/u;
const ordinal=/^\s*(?:[（(][a-zA-Z一二三四五六七八九十\d]+[)）]|[一二三四五六七八九十\d]+[．.、](?!\d)|\d+(?:[.．]\d+)+(?=\D))\s*/u;
const visual=/[□☐☑☒✓✔■√*＊✗✘]|\[\s*(?:[xX×])?\s*\]|[刪删劃划](?:去|除|掉|线|線)|不[適适]用者/u;
const caveat=/^(?:但|惟|除非|除外|然而|不过|不過|以上.{0,5}除外|前款.{0,5}(?:不|除))/u;
const incomplete=/^(?:并且|並且|否则|否則|或(?:者|[甲乙双方])|每逾期|上述|前述|依前款|其(?:中|他|餘|余)|此时|此時|由此)/u;
const compact=s=>s.normalize('NFKC').replace(/(?<=[\da-zA-Z])\s+(?=[\da-zA-Z])/gu,'\u0000').replace(/\s+/gu,'');
const textKey=s=>compact(s.replace(ordinal,''));
const outline=/^(第[一二三四五六七八九十百零\d]+[章節节条條]|[一二三四五六七八九十]+、|[（(][一二三四五六七八九十]+[)）]|\d+[.．](?!\d))\s*([^。！？；;，,]{2,32}?)[:：]?$/u;
const serviceTitle=/(?:服务|服務|质保|質保|保修|保養|维保|维护|維護)(?:期)?(?:服务|服務)?(?:要求|标准|標準|义务|義務|承诺|承諾)$/u;
const optionalTitle=/示例|范例|範例|(?:可|备|備)[选選]|[选選](?:配|购|購)|如|若|仅|僅|不[适適]用|[择擇]一|勾[选選]|使用[说說]明/u;
// A numbered copy is sometimes sliced inside its printed locator. Join only attested, adjacent character ranges.
function numberedChunks(read){
 const result=[];
 for(const chunk of read.chunks||[]){
  if(!chunk.read_id||typeof chunk.text!=='string')continue;
  const span=/^text:(\d+):chars:(\d+)-(\d+)$/u.exec(chunk.location);
  const previous=result.at(-1);
  if(span&&Number(span[3])-Number(span[2])===[...chunk.text].length){
   const start=Number(span[1])+Number(span[2]),end=Number(span[1])+Number(span[3]);
   if(previous?.end===start&&tag.test(previous.text)){
    previous.text+=chunk.text;previous.end=end;previous.joined=true;continue;
   }
   result.push({...chunk,end});
  }else result.push(chunk);
 }
 return result;
}
function readLines(reads){
 const byLocation=new Map(),seen=new Set();
 let heading='',numbered=false;
 for(const read of reads)for(const chunk of numberedChunks(read)){
  if(!chunk.read_id||typeof chunk.text!=='string')continue;
  const key=JSON.stringify([chunk.ordinal,chunk.location,chunk.text]);
  if(seen.has(key))continue;
  seen.add(key);
  const rawLines=chunk.text.match(/[^\n]*\n|[^\n]+$/gu)||[];
  const origin=/^text:(\d+):chars:(\d+)-/u.exec(chunk.location);
  let offset=origin?Number(origin[1])+Number(origin[2]):0;
  const titles=new Map();
  const lines=rawLines.map((withEnding,i)=>{
   const raw=withEnding.replace(/\r?\n$/u,''),address=origin?'text:'+offset:chunk.location+':'+i;
   offset+=[...withEnding].length;
   const mark=tag.exec(raw);
   const quote=mark?raw.slice(mark[0].length).trimEnd():raw.trimEnd();
   if(mark)numbered=true;
   const title=outline.exec(quote);
   if(title){
    const level=/^第|、$/u.test(title[1])?1:/^[（(]/u.test(title[1])?2:3;
    for(const k of titles.keys())if(k>=level)titles.delete(k);
    titles.set(level,{quote,location:mark?.[1],service:serviceTitle.test(title[2]),optional:optionalTitle.test(title[2])||visual.test(quote)});
   }
   if(/^第[一二三四五六七八九十百零\d]+[条條章]\s*[^。；，]{2,32}$/u.test(quote))heading=quote;
   const physical=Number.isSafeInteger(chunk.page)&&/^page:\d+:native:chars:0-\d+$/u.test(chunk.location)
    ?'P'+String(chunk.page).padStart(3,'0')+'-L'+String(i+1).padStart(3,'0'):null;
   if(title&&physical&&!mark)[...titles.values()].at(-1).location=physical;
   const scope=[...titles.values()];
   return {location:mark?.[1]||physical||chunk.location,quote,i,heading,address,
    service:scope.at(-1)?.service?scope.at(-1):null,optional:scope.some(t=>t.optional)};
  });
  for(const line of lines){
   if(!line.quote)continue;
   for(const id of new Set(chunk.joined?[line.location]:[line.location,chunk.location])){
    if(!byLocation.has(id))byLocation.set(id,[]);
    const copies=byLocation.get(id),already=copies.findIndex(c=>c.line.address===line.address&&c.line.quote===line.quote);
    if(already<0)copies.push({line,lines});
    else if(lines.length>copies[already].lines.length)copies[already]={line,lines};
   }
  }
 }
 return {byLocation,numbered};
}
function sourceParts(span,role,numbered){
 const lines=span.raw.split(/\r?\n/u);
 // A numbered extract which splits inside a source line cannot prove its location from a chunk address.
 if(numbered&&/^text:\d+:chars:/u.test(span.label))return [];
 return lines.map((raw,i)=>{
  const printed=tag.exec(raw);
  return {location:printed?.[1]||span.label,quote:(printed?raw.slice(printed[0].length):raw).trim(),
   role,...(i?{continuation:true}:{})};
 }).filter(q=>q.quote);
}
const explicitParty=/(?:[甲乙丙双雙]方|承包人|发包人|發包人|供方|供[应應]商|采购人|採購人|[業业]主|租客|承租人|出租人|一方)/u;
const timeBound=/(?:\d+|[零一二两兩三四五六七八九十百]+)\s*(?:个|個)?\s*(?:工作日|小[时時]|分[钟鐘]|年|月|天|日)/u;
const serviceAction=/服[务務]|[响響][应應]|[维維][修護护]|上[门門]|提供|修[复復]|[质質]保|保[修養]|更[换換]/u;
const signedReference=/(?:的[，,]|依据|依據|按照).{0,12}(?:见|見|按|以).{0,48}(?:[签簽][署订訂]|[确確][认認]).{0,40}(?:[图圖][纸紙]|方案|附件|清[单單]|[规規]格[书書]|[协協][议議])(?:[。.]|[为為][准準]。?)?$/u;
const thresholdRemedy=/(?:超[过過]|超出|[达達]到)\s*(?:[\d零一二两兩三四五六七八九十百]+|[_＿]+)?\s*(?:个|個)?(?:工作日|日|天|月|小[时時]).{0,60}(?:有[权權]|可以|得)(?:单方|單方|提前)?(?:解除|[终終]止)/u;
const sentenceEnd=/[。！？!?；;]$/u;
function printedNext(left,right){
 const a=/^(P\d+)-L(\d+)$/u.exec(left),b=/^(P\d+)-L(\d+)$/u.exec(right);
 return !!(a&&b&&a[1]===b[1]&&Number(b[2])===Number(a[2])+1);
}
// An intermediate material check is a nomination only. Require its saved range to be present
// in an issued read, then recover the full original item through the usual clause verifier.
function witnessedChunk(span,raw,chunks){
 if(typeof raw!=='string'||!raw||!Number.isSafeInteger(span.start)||!Number.isSafeInteger(span.end)||
    span.start<0||span.end<=span.start)return;
 return chunks.find(c=>c.read_id&&typeof c.text==='string'&&c.ordinal===span.chunk&&
  (!span.read_id||span.read_id===c.read_id)&&(!span.location||span.location===c.location)&&
  [...c.text].slice(span.start,span.end).join('')===raw&&span.end-span.start===[...raw].length);
}
const subjectInQuote={
 price:/[价價][款格]|[單单總总報报计計][价價]|[租佣]金|[报報]酬|[费費]率/u,
 payment:/付款|支付|[缴繳][交付]|[发發]票|收[据據]|[定按]金|[退付][还還]|[结結]清/u,
 acceptance:/[验驗]收|[檢检][验驗查測测]|[签簽]收|[檢检][点點]|清[点點]/u,
 delivery:/交[货貨付接]|[发發][货貨]|配送|安装|安裝|供[货貨]|交[还還]|上[门門]|[维維]修/u,
 termination:/解除|[终終]止|[撤取]消|[收交]回[处處]所/u,
 term:/生效|[届屆][满滿]|起[算計计]|期限|[续續][約约租]|保[修養]|[质質]保/u,
 confidentiality:/保密|[隐隱]私|秘密|洩[露漏]|泄[露漏]/u,
 breach:/[违違][约約]|[赔賠][偿償]|[损損][失害]|免[责責]|[罚罰][款金]|[赔賠]付/u,
 dispute:/争[议議]|[协協]商|[调調]解|仲裁|[诉訴][讼訟]|法院/u,
};
function intermediateNominations(extractions,visible,fields,read,chunks){
 const keys=[...new Set(visible.map(r=>r[fields.group].split(/[_./-]/u)[0]))];
 const cited=new Set(visible.map(r=>r[fields.location]));
 for(const r of visible)for(const m of r[fields.claim].matchAll(/[（(]((?:P\d+-L|D-P|H-L)\d+)[）)]/gu))cited.add(m[1]);
 const result=[];
 for(const item of extractions){
  if(!item||typeof item.group!=='string'||item.case_id!==read.case_id||item.source?.path!==read.path||
     item.source.sha256!==read.sha256||item.source.version!==read.material_version||
     item.source.revision_mode!==read.revision_mode)continue;
  const group=contractCategory(item.group.split(/[_./-]/u)[0]),aliases=keys.filter(k=>contractCategory(k)===group);
  if(aliases.length!==1||!Object.hasOwn(subjectInQuote,group))continue;
  const chunk=witnessedChunk(item,item.quote,chunks);
  if(!chunk)continue;
  const prefix=[...chunk.text].slice(0,item.start).join('').split(/\r?\n/u);
  const numbered=tag.exec(prefix.at(-1)+item.quote)?.[1];
  const native=Number.isSafeInteger(chunk.page)&&/^page:\d+:native:chars:0-\d+$/u.test(chunk.location);
  const location=numbered||(native?'P'+String(chunk.page).padStart(3,'0')+'-L'+String(prefix.length).padStart(3,'0'):chunk.location);
  const parts=item.quote.split(/\r?\n/u).map(s=>s.replace(tag,''));
  const quote=parts.join('');
  // Free-form model labels are useful pointers, not authoritative categories.
  // Field blanks and heading-only anchors need separate evidence before publication.
  if(cited.has(location)||!subjectInQuote[group].test(quote)||parts.length>1&&outline.test(parts[0])||
     /[_＿]{2,}|[\p{Script=Han}）)]\p{Zs}+[年月日天元％%]/u.test(quote))continue;
  result.push({row:{[fields.group]:aliases[0],[fields.claim]:quote,[fields.location]:location,[fields.quote]:quote}});
 }
 return result;
}
function sourceNominations(visible,fields,byLocation){
 const groupKeys=[...new Set(visible.map(r=>r[fields.group].split(/[_./-]/u)[0]))];
 const result=[];
 for(const [location,hits] of byLocation)for(const {line} of hits){
  if(line.location!==location)continue;
  const text=line.quote;
  if(line.optional||visual.test(text))continue;
  let group;
  if(line.service?.location&&line.service.location!==location&&ordinal.test(text)&&timeBound.test(text)&&serviceAction.test(text))group='delivery';
  else if(explicitParty.test(text)&&signedReference.test(text))group='delivery';
  else if(explicitParty.test(text)&&thresholdRemedy.test(text))group='termination';
  if(!group)continue;
  const aliases=groupKeys.filter(key=>contractCategory(key)===group);
  if(aliases.length===1)result.push({row:{[fields.group]:aliases[0],[fields.claim]:text,[fields.location]:location,[fields.quote]:text}});
 }
 return result;
}
function rankedEvidence(row,fields,byLocation,numbered){
 const label=row[fields.location],quote=row[fields.quote],claim=row[fields.claim];
 if(!quote||visual.test(quote+claim))return;
 const needle=compact(quote),hits=[];
 if(needle.length<6)return;
 for(const {line,lines} of byLocation.get(label)||[]){
  if(!line.quote||!line.location||line.optional||numbered&&/^text:\d+:chars:/u.test(line.location))continue;
  const parts=[];
  for(const next of lines.slice(line.i,line.i+14)){
   if(parts.length&&/^P\d+-L\d+$/u.test(line.location)&&!printedNext(parts.at(-1).location,next.location))break;
   parts.push(next);
   const joined=parts.map(p=>p.quote).join(''),withNumber=compact(joined),without=textKey(joined);
   if(withNumber===needle||without===needle){
    // A complete first physical line may end in the middle of a word. Cite each adjoining line through the terminator.
    const wordReference=/^(?:D-P\d+|word\/document\.xml:)/u.test(line.location)&&signedReference.test(joined);
    let last=next;
    while(!wordReference&&!sentenceEnd.test(last.quote)&&parts.length<14){
     const more=lines[last.i+1];
     if(!more||!printedNext(last.location,more.location)||!more.quote||ordinal.test(more.quote)||outline.test(more.quote))break;
     parts.push(more);last=more;
    }
    const whole=parts.map(p=>p.quote).join(''),following=lines[last.i+1]?.quote.trim()||'';
    const preceding=lines[line.i-1]?.quote.trim()||'';
    const governing=line.service?.location&&line.service.location!==line.location&&ordinal.test(line.quote)&&timeBound.test(whole)&&serviceAction.test(whole)?line.service:null;
    if(!sentenceEnd.test(whole)&&!wordReference||!explicitParty.test(whole)&&!governing||incomplete.test(whole.replace(ordinal,''))||
       visual.test(whole)||caveat.test(following.replace(ordinal,''))||
       /(?:[：:,，]|(?:情形|以下|条件|條件)(?:之一)?)$/u.test(preceding)&&!(governing&&preceding===governing.quote)||
       /[；;]$/u.test(preceding)&&!wordReference)break;
    const proof=parts.map(({location,quote},i)=>({location,quote,role:'clause',...(i?{continuation:true}:{})}));
    if(governing)proof.push({location:governing.location,quote:governing.quote,role:'context'});
    hits.push(proof);
    break;
   }
   if(!needle.startsWith(withNumber)&&!needle.startsWith(without))break;
  }
 }
 return hits.length===1?hits[0]:undefined;
}
function checkedEvidence(check,role,numbered,chunks){
 // Retain the headings which supply the duty holder, a governing condition or the name of an option group.
 const contexts=check.sections.filter((s,i)=>s===role||check.kind==='choice_set'&&i===check.sections.length-1||
   /(?:情形|条件|條件|前提|适用范围|適用範圍|如若|仅限|僅限|除非|期间|期間)/u.test(s.text));
 const body=[];
 for(const [i,span] of check.spans.entries()){
  if(numbered&&/^text:\d+:chars:/u.test(span.label)){
   // A numbered paragraph can be cut inside a word. Join only an attested physical
   // continuation at the exact end of the previous read and start of the following one.
   const prior=check.spans[i-1],lead=body.at(-1);
   if(!prior||!lead||span.start!==0||tag.test(span.raw)||/[\r\n]$/u.test(prior.raw))return;
   const a=witnessedChunk(prior,prior.raw,chunks),b=witnessedChunk(span,span.raw,chunks);
   const left=/^text:(\d+):chars:(\d+)-(\d+)$/u.exec(a?.location||''),right=/^text:(\d+):chars:(\d+)-(\d+)$/u.exec(b?.location||'');
   if(!left||!right||span.label!==b.location||b.ordinal!==a.ordinal+1||prior.end!==[...a.text].length||
      Number(left[3])-Number(left[2])!==prior.end||Number(left[1])+Number(left[3])!==Number(right[1])+Number(right[2]))return;
   lead.raw+=span.raw;
  }else body.push({...span});
 }
 const spans=[...body,...contexts],parts=spans.map((s,i)=>sourceParts(s,i<body.length?'clause':'context',numbered));
 if(parts.every(p=>p.length))return parts.flat();
}
// This nominates a printed choice for geometric review. The archive derives the
// selected branch and its continuation independently from the linked native PDF.
function alternativeAnchor(row,fields,byLocation){
 const location=row[fields.location],raw=row[fields.quote];
 if(!/^P\d+-L\d+$/u.test(location)||typeof raw!=='string'||!/[＊*].+[／/].+/u.test(raw))return;
 const quote=raw.trim();
 const hits=(byLocation.get(location)||[]).filter(({line})=>line.location===location&&line.quote.trim()===quote);
 if(hits.length===1)return [{role:'clause',location,quote}];
}
function displayedBranches(clauses,visible,fields,byLocation){
 const covered=new Set();
 for(const row of visible){
  const anchor=row[fields.location],hits=byLocation.get(anchor);
  if(hits?.length!==1||!clauses.some(q=>q.location===anchor))continue;
  const assertion=equivalent(row[fields.claim]);
  const lines=row[fields.quote]?.split(/\r?\n/u)||[];
  for(const [i,raw] of lines.entries()){
   const line=hits[0].lines[hits[0].line.i+i], marker=tag.exec(raw);
   if(!line||marker&&marker[1]!==line.location)break;
   const quoted=compact(raw.replace(tag,''));
   if(!quoted||!compact(line.quote).includes(quoted))break;
   const clause=clauses.find(q=>q.location===line.location);
   if(clause&&quoted.includes(textKey(clause.quote))&&assertion.includes(equivalent(clause.quote.replace(ordinal,''))))covered.add(clause);
  }
 }
 return covered.size===clauses.length;
}
const equivalent=s=>compact(s).replace(/[，,。；;：:()]/gu,'').replace(/质量保证期/gu,'质保期')
 .replace(/质保期服务/gu,'质保服务').replace(/的/gu,'').replace(/可以/gu,'可');
// An express right to collect and the mirror promise to pay the identical wage, on the
// identical schedule, are one transfer. Keep different actors, amounts or conditions separate.
function remunerationKey(text){
 const assertion=text.split('\n')[0].replace(ordinal,'').replace(/按照本合同约定|按本合同约定/gu,'').replace(/按时/gu,'及时');
 const duty=/^([甲乙]方)(?:的义务[：:])?(?:应当|须|应)(及时足额|及时|足额)?支付([甲乙]方)([^，。；、]{1,12}(?:报酬|工资))。?$/u.exec(assertion);
 if(duty)return JSON.stringify([duty[1],duty[3],duty[2],duty[4]]);
 const right=/^([甲乙]方)的权利[：:]有权要求([甲乙]方)(及时足额|及时|足额)?支付([^，。；、]{1,12}(?:报酬|工资))。?$/u.exec(assertion);
 if(right)return JSON.stringify([right[2],right[1],right[3],right[4]]);
}
// A general cross-reference to contract fees adds no settlement details when the summary
// already gives the payer, payee and deadline under that named fee article.
function repeatsFeeSchedule(claim,visible,fields,byLocation){
 if(!/按(?:照)?(?:本)?合同约定/u.test(claim)||!/(?:应|有权要求)/u.test(claim)||
    !/相关费用/u.test(claim)||!/(?:结算|结清)/u.test(claim)||
    /如果|若|另行|除外|除非|但是|不得|无需|不予|违约|逾期|[0-9%元]/u.test(claim))return false;
 const payer=/有权要求([甲乙]方)/u.exec(claim)?.[1]||/^([甲乙]方)应/u.exec(claim)?.[1];
 if(!payer)return false;
 return visible.some(r=>{
  const text=r[fields.claim];
  if(!text.includes(payer)||!text.includes('向'+(payer==='甲方'?'乙方':'甲方'))||!/[日天]内/u.test(text)||!/(?:结清|付清)/u.test(text))return false;
  const located=byLocation.get(r[fields.location]);
  if(located?.length!==1)return false;
  const subject=/^第[一二三四五六七八九十百零\d]+[条條]\s*(.{2,12}?)(?:服务|制作)?(?:费用|費用|价款|價款)(?:及|与|與).*结算/u.exec(located[0].line.heading)?.[1];
  if(!subject||!claim.includes(subject))return false;
  const basis=claim.split(/(?:结清|结算)/u).at(-1).split('相关费用')[0];
  return !basis.replace(subject,'').replace(/制作|服务|履行|的/gu,'');
 });
}
export function additionalFindings(entries,visible,fields,reads,extractions=[]){
 if(!fields||!reads.length||reads.some(r=>r.historical_snapshot||!r.readArgs?.contract_review))return [];
 if(new Set(reads.map(r=>JSON.stringify([r.case_id,r.path,r.sha256,r.material_version,r.revision_mode]))).size!==1)return [];
 const read=reads[0],source={path:read.path,sha256:read.sha256,version:read.material_version,
  ...(read.revision_mode&&{revision_mode:read.revision_mode})};
 if(!source.path||!source.sha256||!source.version)return [];
 const {byLocation,numbered}=readLines(reads),out=[],seen=new Set(),payments=new Set();
 // An attested check retains related spans and the governing heading, so prefer it over a model nomination.
 const chunks=reads.flatMap(r=>r.chunks||[]);
 const nominations=[...entries].sort((a,b)=>Number(!!b.check)-Number(!!a.check))
  .concat(sourceNominations(visible,fields,byLocation),intermediateNominations(extractions,visible,fields,read,chunks));
 for(const {row,check,role} of nominations){
  const alternative=!check&&alternativeAnchor(row,fields,byLocation);
  const kind=alternative?'pdf_alternative':check?.kind||'clause';
  const source_quotes=alternative||(check?checkedEvidence(check,role,numbered,chunks):
   rankedEvidence(row,fields,byLocation,numbered)||anchoredPdfScope(row[fields.location],row[fields.quote],byLocation));
  if(!source_quotes?.length)continue;
  const clauses=source_quotes.filter(q=>q.role==='clause'),lead=clauses[0];
  if(!alternative&&kind!=='choice_set'&&source_quotes.some(p=>visual.test(p.quote)))continue;
  if(!lead)continue;
  // A numbered alternative is independent of its siblings. A shared line or a long
  // citation cannot establish that the visible finding states every branch and exception.
  const branches=hasPdfBranches(clauses);
  const repeated=branches?displayedBranches(clauses,visible,fields,byLocation):
   visible.some(r=>clauses.some(q=>r[fields.location]===q.location&&r[fields.quote]&&compact(q.quote).includes(compact(r[fields.quote])))||
    compact(r[fields.claim]).includes(textKey(row[fields.claim])));
  if(repeated)continue;
  const identity=JSON.stringify(clauses.map(q=>[q.location,textKey(q.quote)]));
  if(seen.has(identity))continue;
  seen.add(identity);
  const value=check?row[fields.claim]:clauses.map(s=>s.quote).join('');
  const signature=equivalent(value),wage=remunerationKey(value);
  if(!branches&&signature.length>=32&&visible.some(r=>equivalent(r[fields.claim]).includes(signature))||
     wage&&payments.has(wage)||repeatsFeeSchedule(value,visible,fields,byLocation))continue;
  if(wage)payments.add(wage);
  out.push({key:row[fields.group],value,paragraph_id:lead.location,quote:lead.quote,kind,source,source_quotes});
 }
 const displayed=visible.map(r=>({claim:r[fields.claim],location:r[fields.location],key:r[fields.group].split(/[_./-]/u)[0]}));
 const aliases=new Map();
 for(const {key} of displayed){
  const category=contractCategory(key);
  if(!aliases.has(category))aliases.set(category,key);
  else if(aliases.get(category)!==key)aliases.set(category,null);
 }
 for(const extra of supplementalTerms(byLocation,aliases,displayed.map(r=>({...r,category:contractCategory(r.key)})),source)){
  if(!out.some(previous=>equivalent(previous.value).includes(equivalent(extra.value))))out.push(extra);
 }
 // The archive checks the whole printed list and its native marks. A numbered transcript only nominates the header.
 const payment=[...new Set(visible.map(r=>r[fields.group].split(/[_./-]/u)[0]).filter(k=>contractCategory(k)==='payment'))];
 if(payment.length===1)for(const [location,hits] of byLocation){
  if(hits.length!==1||!/^P\d+-L\d+$/u.test(location))continue;
  const {line,lines}=hits[0],intro=line.quote;
  if(!/(?:须|須|应|應|需|负责|負責).{0,32}(?:支付|付還|付还|繳付|缴付|交纳|交納|承担|承擔).{0,44}(?:[費费]用?|款[項项]?|付還|付还)[：:]$/u.test(intro))continue;
  if(!/在[適适]用者前.{0,6}[✓✔]/u.test(lines[line.i-1]?.quote||''))continue;
  out.push({key:payment[0],value:intro,paragraph_id:location,quote:intro,kind:'pdf_checked_fees',source,
   source_quotes:[{location,quote:intro,role:'clause'}]});
 }
 return out.concat(formCandidates(byLocation,visible,fields,source));
}
