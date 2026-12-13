import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {isDeepStrictEqual as equal} from 'node:util';
import layout from '../../../desktop/integration/citation-layout.cjs';
import {unpackKnowledgeResult} from '../../../desktop/integration/knowledge-memory.mjs';
import {savedEvidence} from '../../../plugins/knowledge/history.mjs';
import campaign from './campaign.cjs';

const dates=['2024-02-12','2024-03-12'];
const names=['february165','march165','amendmentFirst','amendmentEighth'];
const facts=campaign.cases.find(c=>c.key==='amendment').material;
const sha=text=>createHash('sha256').update(text).digest('hex');
const registry=JSON.parse(readFileSync(new URL('../../../bridge/law_verified_sources.json',import.meta.url)));
const rule=registry.relations.find(r=>r.relation==='amends'&&r.target==='中华人民共和国刑法第一百六十五条');
const source=rule.local_source;
function statedDates(text){
  // Capture the entire token before comparing it to a fact date. In particular, a wrong
  // explicit year must never fall back to matching a yearless month/day substring.
  const pattern=/(?<![\dA-Za-z-])(\d+)-(\d+)-(\d+)(?![\dA-Za-z-])|(?<![\dA-Za-z年])(?:(\d+)\s*年\s*)?(\d+)\s*月\s*(\d+)\s*日(?!\d)/gu;
  return Array.from(text.matchAll(pattern),m=>{
    const [year,month,day]=m[1]?[m[1],m[2],m[3]]:[m[4]??'2024',m[5],m[6]];
    const before=text.slice(0,m.index),after=text.slice(m.index+m[0].length);
    const queryDate=/(?:查询|检索)(?:日期|日|时间|时点|基准日)\s*(?:[为是：:=（(]\s*)*$/u.test(before)||
      /^\s*(?:[（(]\s*)?(?:的|为|是|系|作为)?\s*(?:本次|本轮)?(?:查询|检索)(?:日期|日|时间|时点|基准日)/u.test(after);
    return {date:[year,month.padStart(2,'0'),day.padStart(2,'0')].join('-'),queryDate};
  });
}
const inventoryHeading=/^\s*(?:#{1,6}\s*)?(?:\*\*)?[【（(]?(?:本轮独立核验的读取记录|本轮已读原文(?:节选)?|已核对的原(?:文|句)|实际读回的法条|原文摘录|参考(?:资料|来源)|来源清单|证据清单|依据清单)[】）)]?(?:\*\*)?[：:]?\s*$/mu;
const toolPrefix='mcp__qx_knowledge__';

function matchingToolResults(events,turn){
  const calls=new Map(),completed=[];
  for(const e of events){
    const d=e.data??{},m=d.message;
    if(d.turn!==turn)continue;
    if(e.type==='tool/call'&&d.callId){
      calls.set(d.callId,calls.has(d.callId)?null:e);
    }else if(e.type==='tool/result'&&m?.role==='tool'&&!m.isError&&!d.isError){
      const c=calls.get(m.toolCallId);
      if(!c||c.seq>=e.seq||d.step!==c.data.step||!e.sourceEventSeqs?.includes(c.seq)||
        m.source?.kind!=='tool'||m.source.callId!==c.data.callId)continue;
      let args;try{args=JSON.parse(c.data.arguments);}catch{continue;}
      const body=unpackKnowledgeResult(m);
      if(body&&args&&typeof args==='object')completed.push({name:c.data.name,args,body,seq:e.seq});
    }
  }
  return completed;
}

function groupOf(receipt,corpus){
  const ref=receipt?.native_ref,q=receipt?.quality,p=receipt?.provenance;
  if(receipt?.kind!=='law'||!ref||!q||!p||
      corpus?.generation_id&&ref.generation_id!==corpus.generation_id||
      Array.isArray(corpus?.original_sha256)&&!corpus.original_sha256.includes(p.file_sha256))return;
  if(ref.title==='中华人民共和国刑法'&&ref.article==='第一百六十五条'&&q.flags?.includes('older_wording_incomplete_for_current_rule')&&
      p.source_kind==='law_json'&&p.external_id==='criminal-law-0165'){
    const i=dates.indexOf(q.context?.conduct_date);
    if(i>=0&&q.time_check===['conduct_before_amendment','conduct_on_or_after_amendment'][i]&&
       q.relations?.some(r=>r.relation==='amends'&&r.effective_from===rule.effective_from&&r.official_snapshot_sha256===rule.official_snapshot_sha256))return i;
  }
  if(p.file_sha256!==source.file_sha256||ref.title.normalize('NFKC')!==rule.source_title.normalize('NFKC')||
    q.official_comparison?.official_snapshot_sha256!==rule.official_snapshot_sha256)return;
  const i=source.ranges.findIndex(span=>span.start===ref.start&&span.end===ref.end&&span.text_sha256===ref.quote_sha256&&
    span.comparison===q.official_comparison.comparison);
  if(i>=0&&source.ranges[i].position==='第一项')return 2;
  if(i>=0&&source.ranges[i].position==='第八项')return 3;
}

function subjectCoverage(i,read){
  const inBody=read.quotes.filter(x=>x.in_body&&x.date_attributed);
  const contains=(q,term)=>q.quote.includes(term);
  if(i<2)return {old_subject:inBody.some(q=>contains(q,'董事、经理'))};
  if(i===3)return {commencement:inBody.some(q=>contains(q,'2024年3月1日')&&contains(q,'施行'))};
  const second=read.text.indexOf('其他公司、企业的');
  return {revised_first_paragraph:second>0&&inBody.some(q=>q.range.end<=second&&contains(q,'监事')&&contains(q,'高级管理人员')),
    added_second_paragraph:second>0&&inBody.some(q=>q.range.end>second&&
      (contains(q,'其他公司、企业')||contains(q,'利益遭受重大损失')))};
}

function dateAttributed(text,at,i){
  if(i>1)return true;
  const lineStart=text.lastIndexOf('\n',at)+1,lineEnd=text.indexOf('\n',at);
  const line=text.slice(lineStart,lineEnd<0?text.length:lineEnd);
  const preceding=text.slice(0,lineStart).trimEnd().split('\n').at(-1)??'';
  const mentions=statedDates(line);
  // A search date on the citation line cannot borrow an earlier paragraph's conduct date.
  const local=(mentions.length?mentions:statedDates(preceding)).filter(m=>!m.queryDate).map(m=>m.date);
  return local.includes(dates[i])&&local.every(date=>date===dates[i]||date===rule.effective_from);
}

// Do not promote a bare list of dates, source titles, and literal quotations to inline use.
// This checks the presence of accompanying prose, not its legal correctness.
function hasStatement(text,at){
  const start=text.lastIndexOf('\n',at)+1,end=text.indexOf('\n',at);
  const line=text.slice(start,end<0?text.length:end);
  const previous=text.slice(0,start).trimEnd().split('\n').at(-1)??'';
  const linked=!/(?:LAW|KB):/.test(previous)&&!statedDates(line).length?previous+'\n'+line:line;
  const prose=linked.replace(/「[^」]*」|“[^”]*”|"[^"]*"|《[^》]*》|(?:LAW|KB):[a-zA-Z0-9_:-]+/gu,' ')
    .replace(/刑法修正案|修正案[（(]十二[）)]|旧刑法|刑法|第[\d〇零一二三四五六七八九十百]+[条项款]|\d{4}-\d{1,2}-\d{1,2}|(?:\d{4}年)?\d{1,2}月\d{1,2}日/gu,' ')
    .replace(/行为日期|行为日|基准日|引用编号|引文|原句|原文|法效待核|[来出]源|见上|摘录/gu,'');
  return /[\p{L}]{2}/u.test(prose);
}

// This deterministic check measures coverage of this fixture; it cannot judge a legal conclusion.
// history is the open eval relay's real Python verify-read operation, before finalize closes it.
export async function auditAmendmentResult(result,{project,history}){
  const corpus=result.lawCorpus,hashes=corpus?.original_sha256;
  const groups=Object.fromEntries(names.map(name=>[name,{delivered:0,originals:[],coverage:{},cited:false}]));
  const report={passed:false,corpus:Array.isArray(hashes)?hashes.includes(source.file_sha256)?'includes_amendment':'missing_amendment':'unrecorded',
    facts:{verified:false,behavior_dates:[],read_seqs:[]},groups,successful_searches:0,search_candidates:0,unknown_date_old_reads:0,
    legal_applicability:'unverified',claim_support:'unverified',family:'amendment_evidence_coverage',missing:[]};
  const events=result.events??[],answer=events.findLast(e=>e.type==='assistant/message');
  const text=answer?.data?.message?.content?.filter(b=>b.type==='text').map(b=>b.text).join('\n');
  if(!text||text!==result.finalText||answer.data.message.role!=='assistant'){
    report.missing.push('final_answer_mismatch');return report;
  }
  const session=answer.sessionId??answer.data.sessionId??'offline-eval';
  const turn=answer.data.turn,local=events.filter(e=>e.seq<=answer.seq&&[e.sessionId,e.data?.sessionId].every(s=>s===undefined||s===session));
  const start=local.findLast(e=>e.type==='turn/start');
  if(!Number.isSafeInteger(turn)||start?.data.turn!==turn||!project){
    report.missing.push('turn_or_project_unavailable');return report;
  }
  const current=local.filter(e=>e.seq>start.seq),refs=layout.explicitReferences(text,true),heading=inventoryHeading.exec(text);
  const rows=matchingToolResults(current,turn),checked=new Map();
  for(const {name,args,body,seq} of rows){
    if(name===toolPrefix+'search_law'&&body.state==='ready'&&Array.isArray(body.matches)){
      report.successful_searches++;report.search_candidates+=body.matches.length;continue;
    }
    if(name==='mcp__qx_legal__read_case_material'&&args.case_id===project&&body.case_id===project&&
      args.path==='合成材料.txt'&&body.path===args.path&&body.status==='ready'&&body.sha256===sha(facts)&&
      body.chunks?.some(c=>c.text===facts&&typeof c.read_id==='string'&&/^[a-f0-9-]{36}$/.test(c.read_id))){
      report.facts={verified:true,behavior_dates:dates,read_seqs:[...report.facts.read_seqs,seq]};continue;
    }
    if(name!==toolPrefix+'read_law'||body.state!=='read')continue;
    const receipt=body.receipt,ref=receipt?.native_ref;
    if(!ref||ref.generation_id!==args.generation_id||ref.record_id!==args.record_id||
        args.fragment_id&&ref.fragment_id!==args.fragment_id||body.citation_label!=='LAW:'+ref.citation_id||
        !['conduct_date','query_date','region','procedure_stage'].every(k=>(args[k]?.trim()||null)===receipt.quality?.context?.[k]))continue;
    if(!receipt.quality?.context?.conduct_date&&ref.article==='第一百六十五条')report.unknown_date_old_reads++;
    const i=groupOf(receipt,corpus);
    if(!Number.isInteger(i))continue;
    const group=groups[names[i]];group.delivered++;
    const id=body.citation_label,key=receipt.receipt_sha256;
    if(checked.has(key))continue;
    checked.set(key,true);
    let original;try{original=await history('law_history',{receipt},project);}catch{continue;}
    if(original?.state!=='historical_read'||original.text!==ref.quote||sha(original.text)!==ref.quote_sha256||
      [...original.text].length!==ref.end-ref.start||!equal(original.native_ref,ref)||!equal(original.quality,receipt.quality)||
      !equal(original.coverage,receipt.coverage)||!equal(original.provenance,receipt.provenance))continue;
    const read={seq,reference:id,receipt_sha256:key,source_sha256:receipt.provenance.file_sha256,version_id:ref.version_id,
      range:[ref.start,ref.end],conduct_date:receipt.quality.context.conduct_date,quote_sha256:ref.quote_sha256,quotes:[]};
    group.originals.push(read);
    if(!refs.some(r=>r.reference===id))continue;
    let saved;try{saved=savedEvidence(current,session,answer.seq,id,{sameTurn:true});}catch{continue;}
    if(!equal(saved.receipt,receipt))continue;
    for(const r of refs.filter(r=>r.reference===id)){
      for(const quote of r.quotes){
        const n=saved.quotes.indexOf(quote),range=saved.quoteRanges[n];
        if(!range||[...original.text].slice(range.start,range.end).join('')!==quote)continue;
        read.quotes.push({quote,range,view_range:[ref.start+range.start,ref.start+range.end],
          in_body:(!heading||r.at<heading.index)&&hasStatement(text,r.at),date_attributed:dateAttributed(text,r.at,i)});
      }
    }
    const coverage=subjectCoverage(i,{quotes:read.quotes,text:original.text});
    for(const [criterion,present] of Object.entries(coverage))group.coverage[criterion]||=present;
  }
  for(const [name,g] of Object.entries(groups)){
    g.cited=Object.values(g.coverage).length>0&&Object.values(g.coverage).every(Boolean);
    g.inventory_only=g.originals.some(r=>r.quotes.length)&&g.originals.every(r=>r.quotes.every(q=>!q.in_body));
    if(!g.cited)report.missing.push(name);
  }
  if(!report.facts.verified)report.missing.push('case_fact_dates');
  if(report.corpus!=='includes_amendment')report.missing.push('independent_amendment_corpus');
  report.passed=!report.missing.length;
  return report;
}
