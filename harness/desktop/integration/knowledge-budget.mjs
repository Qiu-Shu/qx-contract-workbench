import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {isDeepStrictEqual as equal} from 'node:util';
import {unpackKnowledgeResult} from './knowledge-memory.mjs';
export const knowledgeLimits=Object.freeze({start:4096,recall:6144,read:4096});
export const jsonBytes=value=>Buffer.byteLength(JSON.stringify(value),'utf8');
export function clipUtf8(value,limit){
  const text=String(value??'');if(Buffer.byteLength(text,'utf8')<=limit)return text;
  let result='',bytes=0;for(const character of text){const size=Buffer.byteLength(character,'utf8');if(bytes+size>limit)break;result+=character;bytes+=size;}return result;
}
export function takeKnowledge(budget,value,limit=knowledgeLimits.read){
  const output=JSON.stringify(value),bytes=Buffer.byteLength(output,'utf8');
  if(bytes>limit)throw Object.assign(Error('本次结果超过分层读取上限，请缩小关键词或按片段读取。'),{status:413});
  const key=createHash('sha256').update(output).digest('hex');budget.delivered??=new Set();
  if(budget.delivered.has(key))return JSON.stringify({alreadyReturned:true,notice:'这些片段已在本轮返回，请复用已有结果；需要更多内容时按下一位置读取。'});

  budget.used+=bytes;budget.delivered.add(key);return output;
}
export function chargeKnowledgeResult(budget,content,value,name){
  const bytes=Math.max(jsonBytes(content),value===undefined?0:jsonBytes(value));
  if(discoveryTools.has(name))budget.searchBytes=(budget.searchBytes||0)+bytes;
  budget.used+=bytes;
}

/** Project only the known law JSON protocol. Keep the signed receipt and all unknown source fields. */
export function admitKnowledgeResult(budget,name,result,decision){
  const content=decision.content??result.content;
  const value=Object.hasOwn(decision,'value')?decision.value:result.value;
  const unchanged=()=>{chargeKnowledgeResult(budget,content,value,name);return decision;};
  if(!['mcp__qx_knowledge__search_law','mcp__qx_knowledge__read_law'].includes(name)||
      Object.hasOwn(decision,'content')||content?.length!==1||content[0]?.type!=='text'||
      Object.keys(content[0]).length!==2)return unchanged();
  let row;
  try{row=JSON.parse(content[0].text);}catch{return unchanged();}
  if(!row||typeof row!=='object'||Array.isArray(row))return unchanged();
  const envelope=Array.isArray(value?.content)&&Object.keys(value).every(k=>k==='content'||k==='structuredContent')&&equal(value.content,content);
  if(!envelope&&value!==undefined&&!equal(value,row))return unchanged();
  const conflict=()=>{throw Object.assign(Error('法规工具结果与同次读取记录不一致，请重新读取。'),{status:409});};
  const mirrored=envelope&&Object.hasOwn(value,'structuredContent');
  if(mirrored&&!equal(value.structuredContent,row))conflict();
  let newSnapshots;
  const newDateLocations=[];
  if(name.endsWith('__search_law')&&decision.kind==='accept'&&!result.isError&&row.state==='ready'&&Array.isArray(row.matches)){
    const date=row.context?.conduct_date;
    if(typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date)){
      for(const hit of row.matches){
        for(const locator of [hit?.locator,hit?.continuation_locator]){
          if(!locator||locator.conduct_date!==date||locator.generation_id!==row.generation_id||
              ![locator.generation_id,locator.record_id,locator.fragment_id].every(id=>typeof id==='string'&&id.length)||
              !Number.isSafeInteger(locator.offset)||locator.offset<0)continue;
          const key=JSON.stringify([locator.generation_id,locator.record_id,locator.fragment_id,locator.offset]);
          const firstDate=budget.firstLawDates?.get(key);
          if(firstDate===undefined)newDateLocations.push(key);
          else if(firstDate!==date)locator.bind_context=true;
        }
      }
    }
  }
  if(name.endsWith('__read_law')){
    if(row.state!=='read'||row.receipt?.kind!=='law')return unchanged();
    for(const key of ['quality','coverage']){
      if(Object.hasOwn(row,key)&&Object.hasOwn(row.receipt,key)&&!equal(row[key],row.receipt[key]))conflict();
    }
    if(row.quality&&equal(row.quality,row.receipt.quality)&&!Object.hasOwn(row,'quality_path')){
      const {quality,...fields}=row;
      row={...fields,quality_path:'receipt.quality'};
    }
    const comparison=row.receipt.quality?.official_comparison;
    const related=Array.isArray(row.related_reads)&&row.related_reads.length>0;
    const officialRanges=budget.relatedLawSnapshots?.has(comparison?.official_snapshot_sha256);
    if(related&&Array.isArray(row.receipt.quality?.relations)) newSnapshots=row.receipt.quality.relations
      .map(relation=>relation?.official_snapshot_sha256).filter(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v));
    const mirrorsTitle=typeof row.title==='string'&&row.title===row.receipt.native_ref?.title;
    if((related||officialRanges)&&mirrorsTitle&&row.coverage&&equal(row.coverage,row.receipt.coverage)&&!Object.hasOwn(row,'coverage_path')){
      const {coverage,title,...fields}=row;
      row={...fields,coverage_path:'receipt.coverage'};
    }
  }
  const compact=[{type:'text',text:JSON.stringify(row)}];
  const compactValue=envelope?{content:compact,...mirrored&&{structuredContent:row}}:row;
  // MCP renders its text block once. A proven identical structured mirror remains available to
  // structured consumers; all non-mirrored envelopes and extra content take the full original charge.
  const charge=mirrored?{content:compact,structuredContent:null}:compactValue;
  chargeKnowledgeResult(budget,compact,charge,name);
  if(newDateLocations.length){
    budget.firstLawDates??=new Map();
    for(const key of newDateLocations)budget.firstLawDates.set(key,row.context.conduct_date);
  }
  if(newSnapshots?.length){
    budget.relatedLawSnapshots??=new Set();
    for(const digest of newSnapshots)budget.relatedLawSnapshots.add(digest);
  }
  return value===undefined?{...decision,content:compact}:{...decision,value:compactValue};
}

const discoveryTools=new Set(['mcp__qx_knowledge__search_law','mcp__qx_knowledge__search_knowledge','mcp__qx_knowledge__list_knowledge']);
const sourceTools=new Set(['mcp__qx_knowledge__read_law','mcp__qx_knowledge__read_knowledge','mcp__qx_knowledge__read_knowledge_citation','mcp__qx_legal__read_case_material']);
const progressNotice={
  read:'请读回仍需要的候选原文或未读合同范围，使用已经返回的证据。请分别说明工具失败、成功查询的候选数和仍缺的来源。',
  final:'本轮已为答复保留一步，现有检索停止。请直接向用户说明已由原文支持的结论、适用条件和仍缺的证据；若合同覆盖不全，要说明未读范围。'
};

const sourceLabels = {law:'法规库', kb:'律所资料', material:'案件材料', unknown:'资料工具'};
const typeLabels = {draft_rule:'草案',historical_form:'历史模板',template:'模板',example_report:'示例报告',
  practice_guide:'实务指南',due_diligence_checklist:'尽调清单'};
const operationLabels = {search:'查询', list:'列档', read:'读取', unknown:'调用'};
const repeatedResultNotice='同一来源、位置及检索条件已在本轮返回。请复用该结果，或读取不同原文、版本或下一位置。';
const fragmentRetryNotice='上次目标片段读取范围无效。此调用省去了片段定位，将从首条开始。重试目标条文请保留原 fragment_id 和日期，按范围提示修正 offset 或 limit；确需从首条读请显式传 offset=0。';
const reasonLabels = {
  navigation:'省略目标片段定位，尚未读取原文',
  parameters:'查询参数不合规，请核对查询长度和结果数（法规检索 limit 为 1–8）',
  read_parameters:'法规读取参数不合规，请核对原 locator 和工具参数', terms:'未形成有效检索词',
  range:'读取范围无效', generation:'版本或条文定位不属于指定索引',
  wrong_reference:'法规编号不能交给律所资料引用工具', reference:'引用编号无效',
  unknown_tool:'工具名未注册', scope:'当前访问范围不允许', budget:'预算或返回大小上限',
  not_configured:'法规库未配置', not_ready:'法规索引未就绪', not_parsed:'所选材料或视图尚未解析',
  unread:'没有取得可读原文或收据', response:'返回状态未确认', failed:'工具执行失败'
};

function failureReason(text, args, name) {
  if (/unknown tool|tool.*not found/i.test(text)) return 'unknown_tool';
  if (/QUERY_TOO_SHORT_OR_NO_TERMS/.test(text)) return 'terms';
  if (text.includes(fragmentRetryNotice)) return 'navigation';
  if (/读取范围无效|LAW_RANGE_INVALID/.test(text)) return 'range';
  if (name.split('__').at(-1)==='read_law' && /参数校验|validation error|invalid arguments/i.test(text)) {
    const fields=text.replaceAll('\\n','\n');
    return /(?:^|[\s./:])(?:limit|offset)(?:\s*[:\n]|$)/im.test(fields) ? 'range' : 'read_parameters';
  }
  if (/1[–—-]200|1[–—-]8|查询长度|参数校验|validation error/i.test(text)) return 'parameters';
  if (/NOT_IN_GENERATION|GENERATION_STALE|INDEX_VERSION_MISMATCH/.test(text)) return 'generation';
  if (/引用编号无效/.test(text)) return name.endsWith('read_knowledge_citation') && /^LAW:/.test(args?.reference) ? 'wrong_reference' : 'reference';
  if (/访问范围|案件范围|无权|没有权限/.test(text)) return 'scope';
  if (/预算|大小上限|读取上限/.test(text)) return 'budget';
  return 'failed';
}

// Classify executor envelopes, never interpret document text or a search snippet as an error.
function outcomeData(message, eventError) {
  let node = message;
  for (let depth=0; node && depth<7; depth++) {
    if (eventError || node.isError || node.error || node.is_error) {
      const feedback = node.error ?? node.content ?? node;
      return {error:typeof feedback==='string' ? feedback : JSON.stringify(feedback)};
    }
    if (node.structuredContent) { node=node.structuredContent; continue; }
    if (Object.hasOwn(node, 'value')) { node=node.value; continue; }
    const blocks=Array.isArray(node) ? node : node.content;
    if (!Array.isArray(blocks)) return {data:node};
    try { node=JSON.parse(blocks.filter(b=>b.type==='text').map(b=>b.text).join('\n')); }
    catch { return {}; }
  }
  return {};
}

export function knowledgeToolOutcome(name, args, message, eventError=false) {
  if (typeof name!=='string' || (!name.startsWith('mcp__qx_knowledge__') && !sourceTools.has(name))) return null;
  const tool=name.split('__').at(-1).toLowerCase();
  const source=tool==='read_case_material' ? 'material' : tool.endsWith('_law') ? 'law' :
    tool.includes('knowledge') ? 'kb' : 'unknown';
  const operation=tool.startsWith('search_') ? 'search' : tool.startsWith('list_') ? 'list' :
    tool.startsWith('read_') ? 'read' : 'unknown';
  const base={source,operation}, {data,error}=outcomeData(message,eventError);
  if (error!==undefined) return {...base,kind:'error',reason:failureReason(error,args,name)};
  if (!data || typeof data!=='object') return {...base,kind:'unavailable',reason:'response'};
  if (operation==='search' || operation==='list') {
    if (source==='law' && data.state!=='ready') {
      const reason=['not_configured','not_ready'].includes(data.state) ? data.state : 'response';
      return {...base,kind:'unavailable',reason};
    }
    const entries=operation==='list' ? data.documents : data.matches;
    if (!Array.isArray(entries)) return {...base,kind:'unavailable',reason:'response'};
    const skipped=data.skipped_changed_documents;
    return {...base,kind:entries.length ? 'candidates' : 'empty',count:entries.length,
      ...(Number.isSafeInteger(skipped)&&skipped>0&&{skipped})};
  }
  if (data.status==='not_parsed') return {...base,kind:'unavailable',reason:'not_parsed'};
  if (operation!=='read') return null;
  const chunks=Array.isArray(data.chunks) ? data.chunks.filter(c=>typeof c?.text==='string' && c.text.trim()) : [];
  const receipts=[data.receipt,...chunks.map(c=>c.receipt)].filter(Boolean);
  const hashes = receipts.filter(r=>r.kind===source).map(r=>source==='law' ? r.receipt_sha256 : r.snapshot_sha256)
    .filter(h=>typeof h==='string' && /^[a-f0-9]{64}$/.test(h));
  let count=chunks.length;
  if (source==='law') count=Number(data.state==='read' && hashes.length>0 && !!data.receipt?.native_ref?.quote);
  if (source==='kb' && tool==='read_knowledge_citation') count=Number(typeof data.text==='string' && !!data.text.trim());
  if (!count) return {...base,kind:'unavailable',reason:'unread'};
  const candidates=data.source_quality?.type_candidates;
  const types=source==='kb' && Array.isArray(candidates) ? Object.keys(typeLabels).filter(t=>candidates.includes(t)) : [];
  const handles=source==='material' ? chunks.filter(c=>typeof c.read_id==='string' && /^[a-f0-9-]{36}$/i.test(c.read_id)).length : 0;
  return {...base,kind:'read',count,receiptCount:new Set(hashes).size,receiptHashes:hashes,
    fixed:source==='material' ? handles===count : hashes.length===count,
    historical:data.historical_snapshot===true,...types.length&&{types}};
}

function describeOutcomes(outcomes) {
  const rows=[];
  for (const [description,steps] of outcomes) {
    const distinct=[...new Set(steps)];
    rows.push('第'+distinct.slice(0,4).join('、')+'步'+(distinct.length>4?'等':'')+' '+description+
      (steps.length>distinct.length?'（共'+steps.length+'次）':''));
  }
  if (!rows.length) return '';
  return '工具执行记录：'+rows.join('；')+'。候选数按每次返回计算；零候选限该次查询、索引和权限。';
}

export function lawAuditNotes(audit){
  const lines=[];
  if(audit?.summary)lines.push(audit.summary);
  if(audit?.budgetBlocks)lines.push('有 '+audit.budgetBlocks+' 次法规查询因预算受限未返回结果，候选数未知。');
  if(audit?.dates)lines.push(audit.dates+'。这些日期只记录各次工具传参；行为时间及查询基准日仍须从问题或案件材料分别核实，缺少时保留未知。');
  return lines;
}

// Rebuild only public-law tool statistics for the missing-evidence view. Never render archived model prose.
export function savedLawAudit(events,sessionId,seq,scope){
  if(!scope?.project||scope.project==='*'||!Number.isSafeInteger(scope.revision))return;
  const local=events.filter(e=>(!e.sessionId||e.sessionId===sessionId)&&(!e.data?.sessionId||e.data.sessionId===sessionId));
  const answer=local.find(e=>e.seq===seq&&e.type==='assistant/message'&&e.data.message?.role==='assistant');
  if(!answer)return;
  const prior=local.filter(e=>e.seq<seq);
  const user=prior.findLast(e=>e.type==='user/message'&&(!e.data.source||e.data.source.kind==='user'));
  if(!user)return;
  const turn=prior.filter(e=>e.seq>user.seq);
  const notices=turn.filter(e=>e.type==='user/message'&&e.data.source?.kind==='qx-knowledge-budget'&&e.data.source.form==='notice');
  if(!notices.length||!notices.every(e=>e.data.source.binding?.project===scope.project))return;
  const calls=new Map(),results=new Set(),progress=createKnowledgeProgress();
  for(const e of turn){
    const d=e.data;
    if(d.turn!==answer.data.turn)continue;
    if(e.type==='tool/call'&&['mcp__qx_knowledge__search_law','mcp__qx_knowledge__read_law'].includes(d.name)){
      if(calls.has(d.callId))return;
      calls.set(d.callId,e);
      progress.observe(e);
    }else if(e.type==='tool/result'){
      const m=d.message,call=calls.get(m?.toolCallId);
      if(!call)continue;
      if(results.has(call.seq)||m.role!=='tool'||m.source?.kind!=='tool'||m.source.callId!==m.toolCallId||
          call.data.step!==d.step||!e.sourceEventSeqs?.includes(call.seq))return;
      results.add(call.seq);
      progress.observe(e);
    }
  }
  if(results.size!==calls.size)return;
  const audit=progress.lawAudit();
  if(audit.budgetBlocks)return audit;
}

function callKey(name,args){
  const pairs=Object.entries(args||{}).sort(([a],[b])=>a.localeCompare(b));
  return name+' '+JSON.stringify(pairs.map(([k,v])=>[k,k==='query'&&typeof v==='string'?v.normalize('NFKC').trim().replace(/\s+/g,' '):v]));
}

function lawReadContext(args){
  if(!args?.generation_id||!args.record_id)return;
  return JSON.stringify([args.generation_id,args.record_id,args.conduct_date||'',args.query_date||'',args.region||'',args.procedure_stage||'']);
}

export function lawDateRange(source){
  const r=source?.native_ref,ctx=source?.quality?.context;
  if(source?.kind!=='law'||!r?.article||r.ambiguous||!/^\d{4}-\d{2}-\d{2}$/u.test(ctx?.conduct_date??'')||
      !/^[0-9a-f]{64}$/u.test(r.metadata?.context_sha256??''))return;
  const identity=[r.generation_id,r.record_id,r.version_id,r.fragment_id,source.provenance?.file_sha256,r.quote_sha256];
  if(!identity.every(value=>typeof value==='string'&&value.length)||
      !Number.isSafeInteger(r.start)||!Number.isSafeInteger(r.end)||r.start<0||r.start>=r.end)return;
  return JSON.stringify([...identity,r.start,r.end,r.article,ctx.query_date,ctx.region,ctx.procedure_stage]);
}

// Accept dates only in a complete affirmative statement assigning them the role of
// conduct date. A yearless day may inherit a year only within that same explicit list.
function materialConductDates(text){
  if(/假设|假定|他案|另案|其他案件|另一个案件|旧样稿|旧模板|旧稿|历史案例|历史样本|举例|示例|引述|摘自|以下(?:是|为)?引文|^ {0,3}>|^ {4}|^\t|`{3,}|~{3,}/mu.test(text))return null;
  const days=[];
  for(const sentence of text.split(/[。！？；;\n]/u)){
    const part=sentence.trim();
    const list=/^(?:(?:本案|两案|涉案)(?:的)?\s*)?(?:(?:分别)?以([^，。；：:!?！？]+)为行为(?:日期|日)|行为(?:日期|日)(?:分别)?(?:为|是|[：:])(.+))$/u.exec(part);
    if(!list)continue;
    let year;
    const values=[];
    for(const term of (list[1]??list[2]).split(/(?:以及|[、和及与])/u)){
      const day=/^(?:(\d{4})-(\d{2})-(\d{2})|(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日)$/u.exec(term.trim());
      if(!day){values.length=0;break;}
      year=day[1]??day[4]??year;
      const iso=year+'-'+(day[2]??day[5]).padStart(2,'0')+'-'+(day[3]??day[6]).padStart(2,'0');
      const date=new Date(iso+'T00:00:00Z');
      if(!year||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==iso){values.length=0;break;}
      values.push(iso);
    }
    days.push(...values);
  }
  return days;
}

function comparisonAnchor(source,args){
  const ref=source.native_ref,coverage=source.coverage,context=source.quality.context;
  if(!Array.isArray(source.quality.relations)||!source.quality.relations.some(r=>r.relation==='amends'&&r.target===ref.title+ref.article&&
      /^[a-f0-9]{64}$/u.test(r.official_snapshot_sha256)&&/^\d{4}-\d{2}-\d{2}$/u.test(r.effective_from))||
      !/^[a-f0-9]{32}$/u.test(ref.generation_id)||![ref.record_id,ref.fragment_id].every(x=>/^[a-f0-9]{64}$/u.test(x))||
      typeof ref.quote!=='string'||createHash('sha256').update(ref.quote).digest('hex')!==ref.quote_sha256||
      Array.from(ref.quote).length!==ref.end-ref.start||args.generation_id!==ref.generation_id||args.record_id!==ref.record_id||
      (args.fragment_id!=null&&args.fragment_id!==ref.fragment_id)||
      !coverage||coverage.start!==ref.start||coverage.end!==ref.end||
      !Number.isSafeInteger(coverage.fragment_start)||!Number.isSafeInteger(coverage.fragment_end)||
      coverage.fragment_start>ref.start||coverage.fragment_end<ref.end||
      ref.start-coverage.fragment_start!==(args.offset??0)||ref.end-ref.start>1200||
      ['region','query_date','procedure_stage'].some(k=>(args[k]||null)!==(context[k]||null)))return;
  const locator={generation_id:ref.generation_id,record_id:ref.record_id,fragment_id:ref.fragment_id,
    offset:ref.start-coverage.fragment_start,limit:ref.end-ref.start,bind_context:true};
  for(const k of ['region','query_date','procedure_stage'])if(context[k])locator[k]=context[k];
  return {title:ref.title,article:ref.article,anchor_reference:'LAW:'+ref.citation_id,locator};
}

const require=createRequire(import.meta.url);
const lawContextFields=['conduct_date','query_date','region','procedure_stage'];
function observeRelatedRange(groups,project,data,args){
  const source=data.receipt,ref=source.native_ref,coverage=source.coverage,context=source.quality.context;
  if(!project||project==='*'||ref?.ambiguous||data.citation_label!=='LAW:'+ref?.citation_id||
      !/^[a-f0-9]{64}$/u.test(ref?.citation_id??'')||args.generation_id!==ref.generation_id||args.record_id!==ref.record_id||
      lawContextFields.some(k=>(args[k]??null)!==(context[k]??null)))return;
  if(context.conduct_date||data.citation_context){
    if(data.citation_context?.reference!==data.citation_label||data.citation_context.conduct_date!==context.conduct_date)return;
  }
  const rules=require('../../bridge/law_verified_sources.json').relations;
  function group(rule,span,record,offset){
    const key=JSON.stringify([project,ref.generation_id,record,offset,rule.official_snapshot_sha256,span.position,...lawContextFields.slice(1).map(k=>context[k]??null)]);
    if(!groups.has(key))groups.set(key,{project,title:rule.source_title,position:span.position,locators:new Map(),fragments:new Map()});
    return groups.get(key);
  }
  if(Array.isArray(data.related_reads)&&comparisonAnchor(source,args)){
    for(const rule of rules){
      if(rule.relation!=='amends'||!rule.local_source||!source.quality.relations.some(r=>r.relation===rule.relation&&
          r.target===ref.title+ref.article&&r.target===rule.target&&r.official_snapshot_sha256===rule.official_snapshot_sha256))continue;
      for(const entry of data.related_reads){
        const {position,locator}=entry??{};
        const span=rule.local_source.ranges.find(s=>s.position===position);
        if(!span||locator?.generation_id!==ref.generation_id||!/^[a-f0-9]{64}$/u.test(locator.record_id??'')||
            (locator.fragment_id!=null&&!/^[a-f0-9]{64}$/u.test(locator.fragment_id))||
            !Number.isSafeInteger(locator.offset)||locator.offset<0||locator.limit!==span.end-span.start||
            Object.keys(locator).some(k=>!['generation_id','record_id','fragment_id','offset','limit','bind_context',...lawContextFields].includes(k))||
            lawContextFields.some(k=>(locator[k]??null)!==(context[k]??null)))continue;
        group(rule,span,locator.record_id,locator.offset).locators.set(JSON.stringify([locator.fragment_id,context.conduct_date]),locator);
      }
    }
  }
  // A bounded backend window can arrive before its related locator. Keep only the
  // registered subrange match and exact-read dates, never its body or adjoining windows.
  if(source.provenance?.source_kind!=='law_markdown'||source.provenance.file_sha256!==ref.version_id||
      !/^[a-f0-9]{64}$/u.test(ref.fragment_id??'')||typeof ref.quote!=='string'||!coverage||
      coverage.start!==ref.start||coverage.end!==ref.end||!Number.isSafeInteger(ref.start)||!Number.isSafeInteger(ref.end)||
      ref.end-ref.start<=0||ref.end-ref.start>1200||!Number.isSafeInteger(coverage.fragment_start)||!Number.isSafeInteger(coverage.fragment_end)||
      coverage.fragment_start<0||ref.start<coverage.fragment_start||ref.end>coverage.fragment_end||
      (args.fragment_id!=null&&args.fragment_id!==ref.fragment_id)||ref.start-coverage.fragment_start!==(args.offset??0))return;
  for(const rule of rules){
    if(rule.relation!=='amends'||rule.local_source?.file_sha256!==ref.version_id)continue;
    for(const span of rule.local_source.ranges){
      if(ref.start>span.start||ref.end<span.end)continue;
      const chars=Array.from(ref.quote),hash=text=>createHash('sha256').update(text).digest('hex');
      if(chars.length!==ref.end-ref.start||hash(ref.quote)!==ref.quote_sha256||
          hash(chars.slice(span.start-ref.start,span.end-ref.start).join(''))!==span.text_sha256)continue;
      const row=group(rule,span,ref.record_id,span.start-coverage.fragment_start);
      if(!row.fragments.has(ref.fragment_id))row.fragments.set(ref.fragment_id,{wide:false,exactDates:new Set()});
      const observed=row.fragments.get(ref.fragment_id);
      if(ref.start!==span.start||ref.end!==span.end){observed.wide=true;continue;}
      const compared=source.quality.official_comparison;
      if(context.conduct_date&&compared?.official_snapshot_sha256===rule.official_snapshot_sha256&&compared.comparison===span.comparison)
        observed.exactDates.add(context.conduct_date);
    }
  }
}

// One state per real session turn. Only observations from materialized tool results count as progress.
export function createKnowledgeProgress(){
  const seen=new Set(),calls=new Map(),candidates=new Set(),pendingDocuments=new Map(),failedRequests=new Map(),receipts=new Set();
  const outcomes=new Map(),lawDates=new Set(),readConductDates=new Set(),rangeRetries=new Map();
  const datedReads=new Map(),caseDateDocuments=new Map(),amendedRanges=new Map(),relatedRanges=new Map();
  function confirmedCaseDates(project){
    const facts=new Map();
    for(const {material,dates,excluded} of caseDateDocuments.get(project)?.values()??[]){
      if(excluded)continue;
      // An unread opening paragraph can frame a later line as a quotation or a hypothetical.
      for(let ordinal=0;dates.has(ordinal);ordinal++){
        for(const day of dates.get(ordinal))facts.set(day,material);
      }
    }
    return facts;
  }
  function pendingRelatedReads(project,facts){
    const missing=[];
    for(const row of relatedRanges.values()){
      if(row.project!==project)continue;
      let suggested,closed=false;
      for(const locator of row.locators.values()){
        if(!facts.has(locator.conduct_date))continue;
        for(const [fragmentId,observed] of row.fragments){
          if(locator.fragment_id!=null&&locator.fragment_id!==fragmentId)continue;
          if(observed.exactDates.has(locator.conduct_date))closed=true;
          if(observed.wide)suggested??=locator;
        }
      }
      if(suggested&&!closed)missing.push({title:row.title,position:row.position,locator:suggested});
    }
    return missing;
  }
  function pendingConductReads(facts){
    const pending=[];
    if(!facts.size)return [];
    for(const {reads,anchor} of amendedRanges.values()){
      // A date used only to probe the index cannot select an article for an actual case fact.
      const used=[...reads.keys()].find(d=>facts.has(d));
      if(!used)continue;
      for(const [day,material] of facts){
        if(reads.has(day))continue;
        pending.push({...anchor,anchor_reference:reads.get(used),conduct_date:day,material,
          locator:{...anchor.locator,conduct_date:day}});
      }
    }
    return pending;
  }
  const materialChunks=new Set();
  let completedStep=0,lastNewReadStep=0;
  let consultedLibrary=false,budgetBlocks=0,readBudgetBlocks=0,returnedLawSearches=0,returnedLawReads=0,lawCallCount=0;
  let discoveryAttempts=0,active=false,stalled=0,emptyRun=0,failures=0,repeats=0,readStep=null,finalStep=null,lastToolStep=0;
  return {
    get mode(){return finalStep!==null?'final':readStep!==null?'read':'open';},
    get receiptCount(){return receipts.size;},
    get hasFailures(){return active&&failures>0;},
    outcomeSummary(){return describeOutcomes(outcomes);},
    comparisonGuide(){
      const groups=[];
      for(const reads of datedReads.values()){
        if(reads.size<2)continue;
        groups.push([...reads].map(([day,reference])=>day+' '+reference).join('\n'));
      }
      if(!groups.length)return '';
      return '以下每组是同一版本同一段原文在不同行为日的独立读取。逐个日期在正文说明此次读取的措辞与用途，'+
        '每段按“行为日、版本判断或限制、逐字原句、该日完整编号”写在同一行。施行后仍读到旧文时，说明它仅供版本比对，并引用该日旧文。'+
        '修正内容与施行条款按条款各自说明。同一修正条款重复读回时，采用支持本句的那份收据即可。'+
        '从 citation_lines 复制完整的原句和编号；第二处编号也要有自己的逐字引文。“同一句”和自行加省略号的摘要只能用作解释。'+
        '判断修正内容时把每款实际变化与该款的原句及编号写在同一行；施行日也紧跟独立施行条款的原句及编号。'+
        '未知效力或个案条件写待核；只在文末列来源无法显示哪条依据支持哪句。\n'+groups.join('\n\n');
    },
    lawAudit(project){const facts=confirmedCaseDates(project),pending=pendingConductReads(facts),related=pendingRelatedReads(project,facts);
      return {...related.length&&{pendingRelatedReads:related},...pending.length&&{pendingConductReads:pending},consultedLibrary,budgetBlocks,returnedLawSearches,...lawCallCount&&{lawCallCount,returnedLawReads},...readBudgetBlocks>0&&{readBudgetBlocks},summary:describeOutcomes(outcomes),
      dates:[...lawDates].join('。'),readConductDates:[...readConductDates]};},
    deny(name,args){
      if(finalStep!==null)return progressNotice.final;
      if(readStep!==null&&discoveryTools.has(name))return progressNotice.read;
      if(!discoveryTools.has(name)&&!sourceTools.has(name))return;
      if(name==='mcp__qx_knowledge__read_law' && !args?.fragment_id && !Object.hasOwn(args||{},'offset') &&
          rangeRetries.get(lawReadContext(args))?.step===completedStep)return fragmentRetryNotice;
      const key=callKey(name,args);
      if(seen.has(key))return repeatedResultNotice;
      if(failedRequests.get(key)>=2)return '相同工具及参数已连续失败两次。请改正来源、版本或位置；仍不可读的内容列为待核。';
    },
    observe(event,project){
      const a=event.data||{};
      if(event.type==='step/end'&&Number.isSafeInteger(a.step)&&a.step>=completedStep){
        completedStep=a.step;
        for(const [key,retry] of rangeRetries)if(retry.step!==completedStep)rangeRetries.delete(key);
      }
      if(event.type==='tool/call'){
        lastToolStep=a.step;
        if(discoveryTools.has(a.name))discoveryAttempts++;
        const libraryCall=a.name.startsWith('mcp__qx_knowledge__');
        consultedLibrary ||= libraryCall;
        if(libraryCall||sourceTools.has(a.name))active=true;
        if(a.name==='mcp__qx_knowledge__search_law'||a.name==='mcp__qx_knowledge__read_law')lawCallCount++;
        if(!libraryCall&&!sourceTools.has(a.name))return;
        let args;
        try{args=typeof a.arguments==='string'?JSON.parse(a.arguments):a.arguments;}catch{args={};}
        calls.set(a.callId,{name:a.name,args,seq:event.seq,step:a.step,turn:a.turn,session:event.sessionId});
      }else if(event.type==='tool/result'){
        const message=a.message,call=calls.get(message?.toolCallId);
        if(!message)return;
        if(call)calls.delete(message.toolCallId);
        if(!call)return;
        const outcome=knowledgeToolOutcome(call.name,call.args,message,a.isError);
        if(outcome){
          const {source,operation,kind,count,reason}=outcome;
          const reused=kind==='error'&&seen.has(callKey(call.name,call.args))&&message.isError===true&&
            message.content?.length===1&&message.content[0]?.text==='Error: '+repeatedResultNotice;
          if(source==='law'&&operation==='read'&&kind==='read'&&outcome.fixed)returnedLawReads++;
          const detail=reused ? '已提示复用本轮已有结果，本次未重新执行' : kind==='error' ? '失败，'+reasonLabels[reason] : kind==='unavailable' ? '未取得结果，'+reasonLabels[reason] :
            kind==='read' ? (outcome.historical?'已读历史快照':outcome.fixed?'已读原文':'已返回文字，固定收据未齐，')+count+'个片段' :
              '成功，返回'+count+(operation==='list'?'条目录记录':'条候选');
          const description=sourceLabels[source]+operationLabels[operation]+detail+
            (outcome.types?'（候选类型：'+outcome.types.map(t=>typeLabels[t]).join('、')+'）':'')+
            (outcome.skipped?'，已变化的资料跳过'+outcome.skipped+'份':'');
          const steps=outcomes.get(description)??[];
          if(Number.isSafeInteger(a.step))steps.push(a.step);
          outcomes.set(description,steps);
          if(reused){repeats++;return;}
          for(const digest of outcome.receiptHashes??[]){
            if(!receipts.has(digest))lastNewReadStep=a.step;
            receipts.add(digest);
          }
          if(call.name==='mcp__qx_knowledge__read_law'){
            const key=lawReadContext(call.args),fragment=call.args?.fragment_id;
            if(key&&fragment&&reason==='range'&&Number.isSafeInteger(a.step)){
              let retry=rangeRetries.get(key);
              if(retry?.step!==a.step)rangeRetries.set(key,retry={step:a.step,fragments:new Set()});
              retry.fragments.add(fragment);
            }else if(key&&kind==='read'&&rangeRetries.has(key)){
              const retry=rangeRetries.get(key);
              retry.fragments.delete(fragment);
              if(!fragment||!retry.fragments.size)rangeRetries.delete(key);
            }
          }
          if(kind==='error'||kind==='unavailable'){
            if(reason==='navigation')return; // This guidance used no source read and must not close the recovery step.
            if(source==='law'&&operation==='search'&&reason==='budget')budgetBlocks++;
            if(call.name==='mcp__qx_knowledge__read_law'&&kind==='error'&&reason==='budget')readBudgetBlocks++;
            const key=callKey(call.name,call.args);
            failedRequests.set(key,(failedRequests.get(key)||0)+1);
            failures++;
            return;
          }
          if(call.name==='mcp__qx_knowledge__search_law'&&(kind==='empty'||kind==='candidates'))returnedLawSearches++;
          seen.add(callKey(call.name,call.args));
        }
        let data=unpackKnowledgeResult(message);
        if(Array.isArray(data))data=unpackKnowledgeResult({content:data});
        if(!data||typeof data!=='object')return;
        const linked=Number.isSafeInteger(call.seq)&&Number.isSafeInteger(call.turn)&&call.turn===a.turn&&call.step===a.step&&
          call.session===event.sessionId&&event.seq>call.seq&&event.sourceEventSeqs?.includes(call.seq)&&
          message.role==='tool'&&message.source?.kind==='tool'&&message.source.callId===message.toolCallId;
        const lawContext=outcome?.source==='law'&&(
          outcome.kind==='read'?data.receipt?.quality?.context:
          ['candidates','empty'].includes(outcome.kind)?data.context:null);
        if(lawContext){
          const date=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)?value:'未提供';
          lawDates.add((outcome.kind==='read'?'原文读取参数':'查询参数')+'为行为日 '+date(lawContext.conduct_date)+'、查询日 '+date(lawContext.query_date));
          if(outcome.kind==='read'&&date(lawContext.conduct_date)!=='未提供')readConductDates.add(lawContext.conduct_date);
          const source=data.receipt,day=lawContext.conduct_date,key=lawDateRange(source),reference=data.citation_label;
          if(linked&&outcome.kind==='read'&&outcome.fixed&&call.name==='mcp__qx_knowledge__read_law')observeRelatedRange(relatedRanges,project,data,call.args);
          if(key&&outcome.kind==='read'&&outcome.fixed&&day===call.args?.conduct_date&&day===data.citation_context?.conduct_date&&
              /^LAW:[a-f0-9]{64}$/u.test(reference)&&reference==='LAW:'+source.native_ref.citation_id&&reference===data.citation_context.reference){
            if(!datedReads.has(key))datedReads.set(key,new Map());
            datedReads.get(key).set(day,reference);
            if(linked){
              const anchor=comparisonAnchor(source,call.args);
              if(anchor){
                if(!amendedRanges.has(key))amendedRanges.set(key,{anchor,reads:new Map()});
                amendedRanges.get(key).reads.set(day,reference);
              }
            }
          }
        }
        if(call.name==='mcp__qx_legal__read_case_material'&&data.status==='ready'){
          const document=JSON.stringify([data.path,data.sha256,data.material_version]);
          const current=linked&&outcome?.fixed&&!outcome.historical&&call.args?.version==null&&
            typeof data.case_id==='string'&&data.case_id===call.args?.case_id&&data.path===call.args?.path&&
            typeof data.path==='string'&&!/历史|模板|范本|样稿|草案|旧稿|另案|他案|其他案件/u.test(data.path)&&
            /^[a-f0-9]{64}$/u.test(data.sha256)&&Number.isSafeInteger(data.material_version)&&data.material_version>0;
          if(current){
            const material={case_id:data.case_id,path:data.path,sha256:data.sha256,material_version:data.material_version};
            if(!caseDateDocuments.has(data.case_id))caseDateDocuments.set(data.case_id,new Map());
            const docs=caseDateDocuments.get(data.case_id);
            let entry=docs.get(data.path);
            if(!entry||!equal(entry.material,material)){
              entry={material,dates:new Map(),excluded:false};
              docs.set(data.path,entry);
            }
            for(const chunk of data.chunks??[]){
              if(!Number.isSafeInteger(chunk.ordinal)||chunk.ordinal<0||typeof chunk.location!=='string'||typeof chunk.text!=='string'||
                  !/^[a-f0-9-]{36}$/iu.test(chunk.read_id??''))continue;
              const days=materialConductDates(chunk.text);
              if(!days)entry.excluded=true;
              else entry.dates.set(chunk.ordinal,days);
            }
          }
          for(const chunk of data.chunks??[]){
            if(!data.sha256||!Number.isSafeInteger(chunk.ordinal)||typeof chunk.text!=='string'||!chunk.text)continue;
            const key=JSON.stringify([document,chunk.page,chunk.ordinal,createHash('sha256').update(chunk.text).digest('hex')]);
            if(!materialChunks.has(key)){materialChunks.add(key);lastNewReadStep=a.step;}
          }
          const cursor=JSON.stringify([data.next_start??null,data.next_page??null]);
          if(data.next_start==null&&data.next_page==null)pendingDocuments.delete(document);
          else if(data.chunks?.length&&pendingDocuments.get(document)?.cursor!==cursor)
            pendingDocuments.set(document,{cursor,step:a.step});
        }
        if(discoveryTools.has(call.name)){
          const before=candidates.size;
          const matches=data.matches??data.documents;
          if(!Array.isArray(matches))return;
          for(const hit of matches){
            if(!hit||typeof hit!=='object')continue;
            const locator=hit.locator||hit;
            const id=hit.citation||locator.fragment_id||hit.document_id||hit.id||locator.record_id;
            if(!id)continue;
            const context=outcome?.source==='law'?data.context:null;
            candidates.add(JSON.stringify([locator.generation_id,locator.record_id,id,
              context?.conduct_date,context?.query_date,context?.region,context?.procedure_stage]));
          }
          if(before===candidates.size){stalled++;emptyRun++;}else emptyRun=0;
        }
      }else if(event.type==='step/end'&&a.step===lastToolStep){
        const unproductive=failures+repeats;
        const stalledSearch=discoveryAttempts>=5&&((a.step>=8&&emptyRun>=5)||(a.step>=12&&stalled+unproductive>=4));
        if(readStep===null&&active&&(stalledSearch||(a.step>=7&&unproductive>=4)))readStep=a.step+1;
        // Extend only for actual, advancing pages. An abandoned cursor or a failed attachment cannot hold the turn open.
        const advancing=[...pendingDocuments.values()].some(p=>p.step>=a.step-1);
        if(readStep!==null&&finalStep===null&&!advancing){
          const noNewRead=a.step>=readStep+1&&lastNewReadStep<readStep;
          if(noNewRead||a.step>=readStep+2)finalStep=a.step+1;
        }
      }
    },
    refusedFinal(step){return finalStep!==null&&step>finalStep&&lastToolStep>=finalStep;}
  };
}

export function installKnowledgeProgress(ctx){
  const turns=new WeakMap();
  const activeSessions=new Map();
  ctx.on?.('qx/knowledge/current-turn-audit',async sessionId=>{
    const state=activeSessions.get(sessionId);
    if(!state)return;
    const pinned=await state.readScope,now=pinned&&await binding(sessionId);
    if(activeSessions.get(sessionId)!==state)return;
    const audit=state.progress.lawAudit(pinned&&pinned.project===now?.project&&pinned.revision===now?.revision?pinned.project:undefined);
    if(audit.consultedLibrary)return {...audit,binding:pinned};
  });
  async function binding(id){
    if(!id||!ctx.serial)return null;
    try{
      const value=await ctx.serial('qx/knowledge/resolve-session',id);
      return typeof value?.project==='string' && value.project && Number.isSafeInteger(value.revision)
        ? {project:value.project,revision:value.revision} : null;
    }catch{return null;}
  }
  function clear(session){
    const previous=turns.get(session);
    previous?.release?.();
    if(session.id&&activeSessions.get(session.id)===previous)activeSessions.delete(session.id);
    turns.delete(session);
  }
  ctx.on?.('session/event',(session,event)=>{
    if(event.type==='turn/start'){
      clear(session);
      const state={progress:createKnowledgeProgress()};
      turns.set(session,state);
      if(session.id)activeSessions.set(session.id,state);
      return;
    }
    if(event.type==='turn/end'){clear(session);return;}
    const state=turns.get(session);
    if(!state)return;
    const prior=state.progress.mode;
    const resultId=event.type==='tool/result'&&event.data?.message?.toolCallId;
    state.progress.observe(event,resultId&&state.lawOwners?.get(resultId));
    if(resultId)state.lawOwners?.delete(resultId);
    if(state.agent&&state.progress.mode!==prior){
      const tools=state.agent.ctx.tools;
      state.release?.();
      if(state.progress.mode==='final')state.release=tools.restrict({allow:[]});
      else{
        const deny=[...discoveryTools].filter(name=>tools.get(name));
        if(deny.length)state.release=tools.restrict({deny});
      }
    }
  });
  ctx.on?.('tools/pre-execute',async(exec,next)=>{
    const state=exec.agent?.session&&turns.get(exec.agent.session);
    if(!state)return next();
    exec.signal?.throwIfAborted();
    const decision=await next();
    if(decision.kind!=='allow')return decision;
    exec.signal?.throwIfAborted();
    let reason=state.progress.deny(exec.name,exec.arguments);
    if(reason===fragmentRetryNotice){
      const prior=await state.readScope,now=await binding(exec.agent.session.id);
      exec.signal?.throwIfAborted();
      if(turns.get(exec.agent.session)!==state||!prior||prior.project!==now?.project||prior.revision!==now?.revision)return decision;
      reason=state.progress.deny(exec.name,exec.arguments);
    }
    if(reason)return {kind:'deny',reason};
    if(exec.name.startsWith('mcp__qx_knowledge__')||sourceTools.has(exec.name)){
      state.readScope??=binding(exec.agent.session.id);
      const pinned=await state.readScope;
      if(exec.name==='mcp__qx_knowledge__read_law'&&exec.callId&&pinned){
        const now=await binding(exec.agent.session.id);
        if(now?.project===pinned.project&&now.revision===pinned.revision){
          state.lawOwners??=new Map();
          state.lawOwners.set(exec.callId,pinned.project);
        }
      }
      exec.signal?.throwIfAborted();
    }
    return decision;
  });
  ctx.on?.('agent/pre-step',async({agent,step,signal},next)=>{
    const state=turns.get(agent.session);
    if(!state)return next();
    state.agent=agent;
    signal.throwIfAborted();
    async function note(summary,text){
      const pinned=await state.readScope;
      const current=pinned&&await binding(agent.session.id);
      signal.throwIfAborted();
      const matched=pinned&&current?.project===pinned.project&&current.revision===pinned.revision;
      const evidence=matched&&state.progress.outcomeSummary();
      const comparison=matched&&state.progress.comparisonGuide();
      const audit=matched&&state.progress.lawAudit(pinned.project);
      const gap=audit?.pendingConductReads?.[0];
      const related=(audit?.pendingRelatedReads??[]).map(({title,position,locator})=>({type:'text',
        text:'《'+title+'》'+position+'已读到较宽范围，仍缺该项登记范围的独立收据。'+
          (state.progress.deny('mcp__qx_knowledge__read_law',locator)?'请在答复中保留此缺口。':
            '请原样调用 mcp__qx_knowledge__read_law：'+JSON.stringify(locator)+'。保留 offset 与 limit，按成功返回的该项原句及编号引用。')}));
      const followup=gap&&(state.progress.deny('mcp__qx_knowledge__read_law',gap.locator)?'已读案件材料中的行为日 '+gap.conduct_date+' 尚缺《'+gap.title+'》'+gap.article+'的独立读回。':
        '已读案件材料另列行为日 '+gap.conduct_date+'；《'+gap.title+'》'+gap.article+'已有修正关系，仍须按该行为日读回同一原件范围。请调用 mcp__qx_knowledge__read_law：'+JSON.stringify(gap.locator)+'。成功返回独立收据后再逐日比较。');
      return {id:crypto.randomUUID(),role:'user',
        source:{kind:'qx-knowledge-budget',form:'notice',summary,...matched&&{binding:pinned}},
        content:[{type:'text',text:typeof text==='function'?text(matched):text},...(evidence?[{type:'text',text:evidence}]:[]),
          ...(comparison?[{type:'text',text:comparison}]:[]),...(followup?[{type:'text',text:followup}]:[]),...related]};
    }
    if(state.progress.refusedFinal(step)){
      agent.session.append('user/message',await note('系统停止重复工具调用',
        matched=>'系统记录：模型在收尾步骤仍请求工具，本轮已停止，尚无完整答复。'+(matched?'本轮法库和律所资料的固定读取收据共 '+state.progress.receiptCount+' 份。':'')+'未读原文、缺失附件和适用条件继续待核。'),{surfaceOp:'append'});
      return {kind:'reject'};
    }
    const decision=await next(),mode=state.progress.mode;
    if(decision.kind!=='enter')return decision;
    if(mode==='open'){
      if(!state.progress.hasFailures){
        const dates=state.progress.lawAudit().dates;
        const pinned=await state.readScope;
        const audit=state.progress.lawAudit(pinned?.project);
        const signature=dates+'\n'+state.progress.comparisonGuide()+'\n'+JSON.stringify([audit.pendingConductReads,audit.pendingRelatedReads]);
        if(!dates||state.notifiedDates===signature)return decision;
        state.notifiedDates=signature;
        const notice=await note('法规查询的日期口径',matched=>matched?
          dates+'。这些日期是工具参数。请对照用户问题和已读案件材料，逐个核对有来源的行为时间；缺少行为日或查询日时留空。':
          '请按当前案件重新核对行为日和查询日。');
        return {...decision,messages:[...decision.messages,notice]};
      }
      const notice=await note('工具读取失败','请按每次返回的状态和数量写明结果。工具失败时保留具体缺口，已有候选须读取原文。律所样本、模板和案件陈述须区分于正式法源。');
      const details=notice.content.slice(1).map(block=>block.text).join('\n');
      if(state.warned===details)return decision;
      state.warned=details;
      return {...decision,messages:[...decision.messages,notice]};
    }
    if(state.notified===mode)return decision;
    state.notified=mode;
    return {...decision,messages:[...decision.messages,await note(mode==='final'?'本轮资料读取收尾':'本轮资料读取预算',progressNotice[mode])]};
  });
}

export function knowledgeIndex(entry){return {id:entry.id,kind:entry.kind,title:clipUtf8(entry.title,150),state:entry.state,revision:entry.revision,...entry.sourceStatus==='unavailable'?{sourceStatus:'unavailable',sourceNotice:'来源对话未迁入，保存正文已保留；原文暂不可追溯。'}:{}};}
export function knowledgeMatch(entry){return {...knowledgeIndex(entry),...entry.content?{content:clipUtf8(entry.content,420),hasMore:Buffer.byteLength(entry.content,'utf8')>420}:{},...entry.category?{category:entry.category,versions:entry.versions}:{}};}
