import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);

export function registeredLawSpan(source){
  const snapshot=source?.quality?.official_comparison?.official_snapshot_sha256;
  if(!snapshot||source.kind!=='law')return;
  const register=require('../../bridge/law_verified_sources.json');
  const ref=source.native_ref;
  for(const rule of register.relations){
    if(rule.relation!=='amends'||rule.official_snapshot_sha256!==snapshot||!rule.local_source||
        rule.local_source.file_sha256!==source.provenance?.file_sha256)continue;
    const span=rule.local_source.ranges.find(r=>r.start===ref?.start&&r.end===ref.end&&r.text_sha256===ref.quote_sha256);
    if(span)return {rule,span};
  }
}

function verifiedPrintParagraphs(source,span){
  if(source.quality?.official_comparison?.comparison!=='normalized_whitespace_and_quotes'||
      span?.comparison!=='normalized_whitespace_and_quotes'||typeof source.text!=='string'||
      createHash('sha256').update(source.text).digest('hex')!==span.text_sha256)return;
  const lines=source.text.split(/(?:\r?\n)+/u);
  if(lines.length<2||lines.length!==span.official_evidence.length)return;
  const opening=/^([^"“”\r\n]+[：:])"([^"“”\r\n]+)$/u.exec(lines[0]);
  if(!opening||!lines.slice(1,-1).every(line=>/^"[^"“”\r\n]+$/u.test(line))||
      !/^"[^"“”\r\n]+"$/u.test(lines.at(-1)))return;
  const clauses=[opening[2],...lines.slice(1).map((line,i)=>i===lines.length-2?line.slice(1,-1):line.slice(1))];
  return {lines,lead:opening[1],clauses};
}

// Called only after current-scope re-read and failure of the ordinary verbatim check.
// Return original lines, never the provider's flattened quotation.
export function restoredLawLines(source,attemptedQuote){
  const registered=registeredLawSpan(source);
  if(!registered)return [];
  const print=verifiedPrintParagraphs(source,registered.span);
  if(!print)return [];
  const body=print.clauses.join('');
  return attemptedQuote===print.lead+'“'+body+'”'||attemptedQuote===print.lead+'"'+body+'"'?print.lines:[];
}

function completeProvisionQuotes(source,span,quotes){
  if(typeof source.text!=='string'||createHash('sha256').update(source.text).digest('hex')!==span.text_sha256)return;
  const chars=Array.from(source.text);
  const sorted=[...quotes].sort((a,b)=>a.range.start-b.range.start);
  if(!sorted.every(({range,quote})=>Number.isSafeInteger(range.start)&&Number.isSafeInteger(range.end)&&
      range.start>=0&&range.end>range.start&&range.end<=chars.length&&chars.slice(range.start,range.end).join('')===quote))return;
  let end=0;
  const entire=sorted.every(({range})=>{
    if(chars.slice(end,range.start).join('').trim())return false;
    end=Math.max(end,range.end);
    return true;
  });
  if(entire&&end&&!chars.slice(end).join('').trim())return sorted;
  const print=verifiedPrintParagraphs(source,span);
  // Only an amendment's drafting instruction and the printer's quotation marks may be
  // outside the selected clauses. Ordinary lead-in prose could impose a condition.
  if(!print||!/^(?:[一二三四五六七八九十百千零〇]+、)?(?:在[\p{Script=Han}]+(?:条|款|项)中增加[一二三四五六七八九十]+款作为第[一二三四五六七八九十]+款，)?将(?:该条|该款|该项|第[一二三四五六七八九十百千零〇]+[条款项])修改为[：:]$/u.test(print.lead))return;
  const selected=[];
  const lineStarts=Array.from(source.text.matchAll(/[^\r\n]+/gu),m=>m.index);
  for(const [i,clause] of print.clauses.entries()){
    const at=lineStarts[i]+(i===0?print.lead.length+1:1);
    const start=Array.from(source.text.slice(0,at)).length;
    const stop=start+Array.from(clause).length;
    const match=sorted.find(q=>q.range.start<=start&&q.range.end>=stop);
    if(!match)return;
    if(!selected.includes(match))selected.push(match);
  }
  return selected;
}

// Link a registered amendment description only to the provisions the answer actually
// selected and fully reproduced (including host restorations). Never borrow other reads.
export function citedAmendments(matches,sources){
  const byRef=new Map(),byRule=new Map();
  for(const match of matches){
    if(!byRef.has(match.reference))byRef.set(match.reference,[]);
    byRef.get(match.reference).push(match);
  }
  for(const [reference,quotes] of byRef){
    const source=sources.get(reference);
    if(!source||source.reference!==reference)continue;
    const registered=registeredLawSpan(source);
    if(!registered)continue;
    const {rule,span}=registered;
    const ordered=completeProvisionQuotes(source,span,quotes);
    if(!ordered)continue;
    if(!byRule.has(rule))byRule.set(rule,new Map());
    const provisions=byRule.get(rule);
    // A second dated receipt for a provision is separate evidence with its own reference.
    if(!provisions.has(span))provisions.set(span,[]);
    provisions.get(span).push({position:span.position,quotes:ordered});
  }
  const completed=[];
  for(const [rule,provisions] of byRule){
    if(rule.local_source.ranges.every(span=>provisions.has(span)))completed.push({
      title:rule.source_title,description:rule.verified_scope,provisions:rule.local_source.ranges.flatMap(span=>provisions.get(span))
    });
  }
  return completed;
}
