import {unpackKnowledgeResult} from '../../desktop/integration/knowledge-memory.mjs';
import layout from '../../desktop/integration/citation-layout.cjs';
import {answerReferences} from '../knowledge/history.mjs';
import {knowledgeToolOutcome,lawAuditNotes,lawDateRange} from '../../desktop/integration/knowledge-budget.mjs';
import {registeredLawSpan} from '../knowledge/law-print-layout.mjs';

const readTools=new Set(['mcp__qx_knowledge__read_law','mcp__qx_knowledge__read_knowledge','mcp__qx_knowledge__read_knowledge_citation']);
const lawOps=new Map([['mcp__qx_knowledge__search_law','search_law'],['mcp__qx_knowledge__read_law','read_law']]);
export function knowledgeDeliveryTurn(options,audit){
  const start=options.messages.findLastIndex(m=>m.role==='user'&&(!m.source||m.source.kind==='user'));
  if(start<0)return;
  const turn=options.messages.slice(start+1);
  const final=!options.tools?.length&&turn.findLast(m=>m.role==='user'&&m.source?.kind==='qx-knowledge-budget'&&m.source.form==='notice'&&m.source.summary==='本轮资料读取收尾');
  if(!final&&!audit?.consultedLibrary)return;
  const calls=new Map(),reads=new Map(),requests=new Map(),lawCalls=new Map(),completed=new Set();
  const counts={search_law:0,read_law:0};let ambiguous=false;
  for(const m of turn){
    if(m.role==='assistant'){
      for(const b of m.content||[])if(b.type==='tool-call'){
        if(readTools.has(b.name))calls.set(b.id,b.name);
        if(lawOps.has(b.name)){
          if(!b.id||lawCalls.has(b.id))ambiguous=true;
          lawCalls.set(b.id,b.name);
        }
      }
      continue;
    }
    if(m.role!=='tool'||m.isError||m.source?.kind!=='tool'||m.source.callId!==m.toolCallId)continue;
    const operation=lawCalls.get(m.toolCallId);
    if(operation){
      const outcome=knowledgeToolOutcome(operation,{},m);
      if(completed.has(m.toolCallId))ambiguous=true;
      completed.add(m.toolCallId);
      if(['candidates','empty'].includes(outcome?.kind)||outcome?.kind==='read'&&outcome.fixed)counts[lawOps.get(operation)]++;
    }
    if(!calls.has(m.toolCallId))continue;
    const data=unpackKnowledgeResult(m);
    if(!data)continue;
    for(const row of Array.isArray(data.chunks)?data.chunks:[data]){
      const r=row?.receipt;
      const law=calls.get(m.toolCallId)==='mcp__qx_knowledge__read_law';
      const reference=law?row.citation_label:row.citation;
      if(law?data.state!=='read'||r?.kind!=='law'||reference!=='LAW:'+r.native_ref?.citation_id:
          r?.kind!=='kb'||!reference||reference!==r.citation)continue;
      // The history protocol requires a unique receipt for each displayed reference.
      const signature=law?r.receipt_sha256:r.snapshot_sha256;
      if(!/^[0-9a-f]{64}$/.test(signature))continue;
      if(row.excerpt_request==='【摘录:'+signature.slice(-12)+'】'){
        const prior=requests.get(row.excerpt_request);
        if(prior===undefined)requests.set(row.excerpt_request,reference);
        else if(prior!==reference)requests.set(row.excerpt_request,null);
      }
      const entry=reads.get(reference);
      if(entry===undefined)reads.set(reference,{reference,receipt:r,signature});
      else if(entry?.signature!==signature)reads.set(reference,null);
    }
  }
  const complete=!ambiguous&&lawCalls.size>0&&lawCalls.size===audit?.lawCallCount&&
    counts.search_law+counts.read_law===lawCalls.size&&counts.search_law===audit.returnedLawSearches&&counts.read_law===audit.returnedLawReads;
  return {reads,requests,lawCounts:complete?counts:undefined,question:options.messages[start].content.filter(b=>b.type==='text').map(b=>b.text).join('\n'),final,audit};
}

// Correct only numbers in an explicit first-person/current-turn law-tool account.
// Source quotations, usage examples, prospective actions and partial successes retain their wording.
export function correctLawCallCounts(text,counts){
  if(!counts||!text.includes('次'))return text;
  const mask=s=>s.replace(/[^\n]/g,' ');
  const visible=layout.visibleText(text,false)
    .replace(/(`+)([\s\S]*?)\1(?!`)/g,(s,mark,body)=>mark==='`'&&['read_law','search_law'].includes(body)?s:mask(s))
    .replace(/「[^」]*(?:」|$)|“[^”]*(?:”|$)|《[^》]*(?:》|$)|"[^"\n]*"|'[^'\n]*'|\[[^\]\n]*\]\([^()\n]*\)/gu,mask);
  const edits=[];let offset=0,example=false;
  for(const row of visible.split('\n')){
    const start=offset;offset+=row.length+1;
    if(!row.trim())continue;
    const nextExample=/(?:示例|示范|举例|例如|原文|引述)(?:如下)?[：:]\s*$/u.test(row);
    const quoted=example||nextExample||/^\s*>|(?:LAW:|KB:|【摘录:)/u.test(row);
    example=nextExample;
    if(quoted||/例如|示例|举例|假设|如果|假如|若|计划|预计|拟调用|历史记录|上轮|上次|前次|至少|至多|不超过|规定|要求|失败|应当|不得/u.test(row)||
      /(?:原文|引述|转述|原告|当事人|对方|证人|用户|记录)(?:中|曾)?(?:称|说|写|载|如下)/u.test(row))continue;
    const report=/^\s*(?:[-*]\s*)?(?:\*\*)?(?:本轮|本次)?法(?:规)?库(?:\*\*)?[：:]/u.test(row);
    const clauses=row.matchAll(/[^。！？；;]+/gu);
    for(const clause of clauses){
      const part=clause[0],at=start+clause.index;
      if(!report&&!/(?:本轮|本次)/u.test(part))continue;
      const patterns=[
        [/(?<![\w`])(?:`(search_law|read_law)`|(search_law|read_law))\s*(?:(?:共|累计|调用)\s*)?(\d+)\s*次(?=[\s（(，,、。；;：:]|$)/gu,null],
        [/(?:本轮|本次)(?:仅|共|累计)?检索\s*\d+\s*份(?:法规库|库内)文档[、，,]\s*(\d+)\s*次(?:查询|检索)/gu,'search_law'],
        [/(?:本轮|本次)(?:法库|法规库)(?:共|累计)?(?:查询|检索)(?:了)?\s*(\d+)\s*次/gu,'search_law']
      ];
      for(const [pattern,known] of patterns)for(const m of part.matchAll(pattern)){
        const op=known||m[1]||m[2],n=known?m[1]:m[3];
        const before=part.slice(0,m.index);
        if(/(?:并非|并未|可能|能否|未确认|待核实|尚待核实|据称|据说)(?:本次|本轮|实际|调用|\s)*$/u.test(before)||
          /^(?:的?说法|这一说法|是否属实)/u.test(part.slice(m.index+m[0].length)))continue;
        if(!known&&!report&&!/(?:本次|本轮)(?:实际|累计|共|调用|法库|法规库|\s)*$/u.test(before))continue;
        if(Number(n)===counts[op])continue;
        const i=at+m.index+m[0].lastIndexOf(n);
        edits.push({i,n,value:String(counts[op])});
      }
    }
  }
  for(const {i,n,value} of edits.sort((a,b)=>b.i-a.i))text=text.slice(0,i)+value+text.slice(i+n.length);
  return text;
}

// Detect an attributed number, not a warning that a budget error has no candidate count.
export function reportsBudgetAsEmpty(text){
  return text.split(/[。；;\n]/u).some(line=>{
    const claims=line.matchAll(/([^，,：:|]{1,60})\s*[，,：:|]\s*(?:\*\*)?(?:返回\s*)?(?:0|零)\s*(?:条|个)?\s*(?:候选|(?=\s*\|))/gu);
    for(const [,status] of claims){
      if(/(?:未|没有|并非|不是|不能|不应|不得|不曾|不会).{0,9}(?:预算|上限)|(?:预算|上限).{0,5}(?:充足|未超|足够|以内|之内)/u.test(status))continue;
      if(/(?:超[过出]?|达[到]?|触及|耗尽|因).{0,9}预算|预算.{0,8}(?:拦截|不足|受限|拒绝|超限|耗尽|上限|失败)/u.test(status))return true;
    }
    return false;
  });
}

export function templateGap(question){
  if(/(?:模板|样稿|草案)/u.test(question))
    return '历史模板可供核对文书结构。征求意见稿仅供了解拟议内容。须核对正式公布且适用于所问事项的程序条文；如所引附件尚未收到，应逐件补取。';
}

export function reportsSearchContradiction(text,audit){
  if(!audit?.budgetBlocks&&!audit?.returnedLawSearches)return false;
  // A cited passage is checked against its source separately from claims about this tool run.
  const narrative=layout.visibleText(text,false).replace(/「[^「」\n]*」(?=[ \t]+(?:LAW:|KB:|【摘录:))/gu,'');
  return narrative.split(/[。；;\n]/u).some(line=>
    (audit.budgetBlocks||/search_law|法规(?:库)?(?:查询|检索)|本轮知识预算/u.test(line))&&reportsBudgetAsEmpty(line));
}

function excerpt(text,reference){
  if(typeof text!=='string')return;
  // Only emit a contiguous, unambiguous passage that the existing answer parser can bind.
  for(const line of text.split(/\r?\n/u)){
    const passage=line.trim();
    const quote=Array.from(passage).length<=320?passage:passage.match(/^.{1,320}?[。！？]/u)?.[0];
    if(!quote||/[<>`\[\]*_|~\\\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|(?:LAW|KB):|https?:\/\//iu.test(quote)||text.indexOf(quote)!==text.lastIndexOf(quote))continue;
    const formatted='「'+quote+'」 '+reference;
    if(answerReferences(formatted).get(reference)?.[0]===quote)return formatted;
  }
}

function label(value){
  return typeof value==='string'&&/^[\p{L}\p{N}（）()、，。· ._-]{1,120}$/u.test(value)&&!value.includes('_')?value:'';
}

// Requests are a drafting convenience. Only the original protocol is saved in an answer.
export async function resolveExcerptRequests(answer,turn,options,scope,recheck){
  const result={text:answer,issues:[],inventory:[],independentQuotes:[],changed:false};
  // Some comparison rows use a typographic separator between the quote and ID.
  // Canonicalize that single character only after a unique match in the chosen original.
  if(answer.includes('」｜LAW:')){
    const visible=layout.visibleText(answer);
    for(const item of layout.explicitReferences(answer).filter(x=>x.reference&&!x.inLink).slice(0,64)){
      const at=item.at,entry=turn.reads.get(item.reference);
      if(visible.slice(at-2,at)!=='」｜'||entry?.receipt.kind!=='law')continue;
      const line=visible.slice(visible.lastIndexOf('\n',at-1)+1,at);
      const quote=/「([^「」\n]+)」｜$/u.exec(line)?.[1];
      if(!quote||!answer.slice(0,at).endsWith('「'+quote+'」｜'))continue;
      options.signal?.throwIfAborted();
      let src;
      try{src=await recheck({sessionId:options.sessionId,scope,receipt:entry.receipt,signal:options.signal});}
      catch{options.signal?.throwIfAborted();}
      if(src?.kind!=='law'||src.reference!==item.reference||src.scope?.project!==scope.project||src.scope.revision!==scope.revision||
          typeof src.text!=='string'||!src.text.includes(quote)||src.text.indexOf(quote)!==src.text.lastIndexOf(quote))continue;
      answer=answer.slice(0,at-1)+' '+answer.slice(at);
      result.changed=true;
    }
    result.text=answer;
  }
  if(!answer.includes('【摘录'))return result;
  const visible=layout.visibleText(answer).split('\n');
  const lines=answer.split('\n');
  const marker=/^【摘录:[0-9a-f]{12}】$/;
  const heading=lines.findLastIndex((line,i)=>line.trimEnd()==='【原文摘录】'&&
    visible[i]===line&&(i===0||!lines[i-1].trim()));
  const appendix=heading>=0&&lines.slice(heading+1).every((line,i)=>visible[heading+i+1]===line&&
    (!line.trim()||marker.test(line.trimEnd())));
  const issues=result.issues,inventory=new Set(),inline=new Map();
  let count=0;
  if(appendix)lines[heading]='';
  for(const [i,line] of lines.entries()){
    if(!visible[i].includes('【摘录'))continue;
    if(++count>64){
      issues.push({code:'limit',reason:'摘录请求超过本次核对上限。'});
      return {...result,text:'',changed:true,inventory:[],independentQuotes:[]};
    }
    result.changed=true;
    const raw=line.trimEnd(), independent=appendix&&i>heading;
    const quoted=/^「([^「」\r\n]+)」[ \t]+(【摘录:[0-9a-f]{12}】)$/u.exec(raw);
    const key=independent?raw:quoted?.[2];
    const reference=turn.requests.get(key),entry=turn.reads.get(reference);
    if(!entry||visible[i]!==line||(!independent&&!quoted)){
      issues.push({code:'request_invalid',reason:'摘录标记格式、位置或本轮唯一读取记录未通过核对。'});
      lines[i]='';
      continue;
    }
    if(!independent){
      const canonical='「'+quoted[1]+'」 '+reference;
      if(answerReferences(canonical).get(reference)?.[0]===quoted[1]){
        inline.set(i,{reference,quote:quoted[1]});
        lines[i]=canonical;continue;
      }
      issues.push({code:'quote_display',reason:'标记旁的引句无法完整定位。'});
    }else if(!inventory.has(reference)){
      inventory.add(reference);
      options.signal?.throwIfAborted();
      let source;
      try{source=await recheck({sessionId:options.sessionId,scope,receipt:entry.receipt,signal:options.signal});}
      catch{options.signal?.throwIfAborted();}
      const line=source?.reference===reference&&source.kind===entry.receipt.kind&&
        source.scope?.project===scope.project&&source.scope.revision===scope.revision&&excerpt(source.text,reference);
      if(line){
        result.inventory.push(sourceHeading(source)+'\n\n'+line);
        result.independentQuotes.push({reference,quote:answerReferences(line).get(reference)[0]});
      }
      else issues.push({code:'read_unavailable',reason:'独立摘录的当前范围、原件或逐字位置未通过复核。'});
    }
    lines[i]='';
  }
  if(result.changed){
    result.text=lines.join('\n').trimEnd();
    if(inline.size){
      // A visually standalone line can still be inside a multiline Markdown link.
      const rendered=new Map(layout.explicitReferences(result.text).map(item=>[item.at,item]));
      let offset=0;
      for(const [i,line] of lines.entries()){
        const expected=inline.get(i);
        if(expected){
          const item=rendered.get(offset+line.lastIndexOf(expected.reference));
          if(item?.inLink||item?.reference!==expected.reference||item?.quote!==expected.quote){
            issues.push({code:'quote_display',reason:'引句和摘录标记须位于可见正文的独立行。'});
            lines[i]='';
          }
        }
        offset+=line.length+1;
      }
      result.text=lines.join('\n').trimEnd();
    }
  }
  return result;
}

export function sourceHeading(source){
  const title=label(source.title),old=source.quality?.flags?.includes('older_wording_incomplete_for_current_rule');
  let heading=(title?'《'+title+'》':'已读原文')+(old?'（旧条文）':'');
  if(source.kind==='law'){
    const date=source.quality?.context?.conduct_date;
    if(typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date))heading+='，读取使用的行为日 '+date;
    if(source.quality?.legal_status==='unverified')heading+='，法效待核';
  }
  return heading;
}


// An explicit date in the provider's discussion can make a second read useful
// as inventory. It can never choose a missing citation for a provider claim.
function discussesConductDate(prose,date){
  const [y,m,d]=date.split('-');
  const dates=new RegExp('(?<![0-9-])(?:'+date+'|'+y+'年0?'+Number(m)+'月0?'+Number(d)+'日)(?![0-9-])','gu');
  let previous=[],dateColumn=-1,width=0;
  for(const line of prose.split('\n')){
    // A date in a table inherits its own column header, never its neighbor's role.
    const cells=line.includes('|')&&!line.includes('\\|')?
      line.trim().replace(/^\||\|$/gu,'').split('|').map(cell=>cell.trim()):[];
    if(cells.length>1&&cells.length===previous.length&&cells.every(cell=>/^:?-{3,}:?$/u.test(cell))){
      const labels=previous.map(cell=>cell.replace(/\*\*/gu,''));
      const positions=labels.map((v,i)=>/^(?:行为日|行为日期|行为时间|行为发生日)$/u.test(v)?i:-1).filter(i=>i>=0);
      dateColumn=positions.length===1?positions[0]:-1;width=cells.length;
    }else if(cells.length!==width){dateColumn=-1;width=0;}
    else if(dateColumn>=0&&[date,y+'年'+Number(m)+'月'+Number(d)+'日'].includes(cells[dateColumn]))return true;
    previous=cells;
    for(const hit of line.matchAll(dates)){
      const before=line.slice(0,hit.index),after=line.slice(hit.index+hit[0].length);
      if(/(?:查询|检索)(?:日期|日|时间|时点)\s*[为是：:=（(]*\s*$/u.test(before)||
         /^\s*(?:的|为|是)?\s*(?:查询|检索)(?:日期|日|时间|时点)/u.test(after))continue;
      if(/^\s*(?:的\s*)?(?:案|行为)/u.test(after)||
          /行为(?:时间|日期|日|时点)?[：:\s为发生在与和、及\d-]*$/u.test(before))return true;
    }
  }
  return false;
}

export async function omittedDateInventory(cited,turn,options,scope,recheck,answer,independentQuotes=[]){
  const selected=new Set(layout.explicitReferences(answer,true).map(item=>item.reference));
  for(const item of independentQuotes)selected.add(item.reference);
  const anchors=new Map();
  for(const {reference} of cited.matched){
    const receipt=turn.reads.get(reference)?.receipt,key=lawDateRange(receipt);
    if(key)anchors.set(key,receipt.quality.context.conduct_date);
  }
  const inventory=[];
  if(!anchors.size)return inventory;
  const prose=layout.visibleText(answer).split(/^\s*【原文摘录】\s*$/mu,1)[0].replace(/「[^「」]*」/gu,' ');
  for(const [reference,entry] of turn.reads){
    const key=lawDateRange(entry?.receipt),baseDate=anchors.get(key),date=entry?.receipt.quality?.context?.conduct_date;
    if(!baseDate||baseDate===date||selected.has(reference)||!discussesConductDate(prose,date))continue;
    options.signal?.throwIfAborted();
    let source;
    try{source=await recheck({sessionId:options.sessionId,scope,receipt:entry.receipt,signal:options.signal});}
    catch{options.signal?.throwIfAborted();continue;}
    if(source?.reference!==reference||source.scope?.project!==scope.project||source.scope?.revision!==scope.revision||
        lawDateRange(source)!==key||source.quality.context.conduct_date!==date)continue;
    const line=excerpt(source.text,reference);
    if(line)inventory.push(sourceHeading(source)+'。模型正文未引用这次读取的编号。\n\n'+line);
  }
  return inventory;
}

export function pendingProvisionNotes(audit){
  return [...new Set((audit?.pendingRelatedReads??[]).flatMap(row=>{
    const title=label(row.title),position=label(row.position);
    return title&&position?['《'+title+'》'+position+'已含在本轮较宽的原文读取范围内，该项登记范围的独立收据仍待补读。']:[];
  }))];
}

export async function pendingConductIssues(pending,turn,options,scope,recheck){
  const reasons=new Set();
  for(const {anchor_reference:reference,conduct_date:date} of pending){
    options.signal?.throwIfAborted();
    const entry=turn.reads.get(reference);
    let source;
    if(entry?.receipt.kind==='law'){
      try{source=await recheck({sessionId:options.sessionId,scope,receipt:entry.receipt,signal:options.signal});}
      catch{options.signal?.throwIfAborted();}
    }
    const title=label(source?.title),article=label(source?.native_ref?.article);
    if(source?.kind==='law'&&source.reference===reference&&source.scope?.project===scope.project&&
       source.scope.revision===scope.revision&&title&&article&&/^\d{4}-\d{2}-\d{2}$/u.test(date)){
      reasons.add('行为日 '+date+' 对应的《'+title+'》'+article+'原文尚未读回。该日适用版本待核。');
    }else reasons.add('跨行为日比较所需的固定版本原件仍待核对。');
  }
  return [...reasons].map(reason=>({code:'missing_conduct_read',reason}));
}

export async function stoppedKnowledgeAnswer(turn,options,scope,recheck,{inventoryOnly=false,rejectedClaims=[]}={}){
  const sections=[],gaps=new Set();
  let skipped=0;
  const provisions=new Map(),relations=new Map();
  for(const entry of turn.reads.values()){
    options.signal?.throwIfAborted();
    if(!entry){skipped++;continue;}
    let source;
    try{source=await recheck({sessionId:options.sessionId,receipt:entry.receipt,scope,signal:options.signal});}
    catch{options.signal?.throwIfAborted();}
    if(source?.reference!==entry.reference||source.kind!==entry.receipt.kind||
        source.scope?.project!==scope.project||source.scope?.revision!==scope.revision){skipped++;continue;}
    if(inventoryOnly){
      const title=label(source.title),article=label(source.native_ref?.article);
      if(title&&article)sections.push('《'+title+'》'+article);
      continue;
    }
    const line=excerpt(source.text,entry.reference);
    if(!line){skipped++;continue;}
    const snapshot=source.quality?.official_comparison?.official_snapshot_sha256;
    if(source.kind==='law'&&snapshot){
      // Match the independently checked original and its exact range. The title may be shared by every item.
      const span=registeredLawSpan(source)?.span;
      if(span){
        const positions=provisions.get(snapshot)??new Set();
        positions.add(span.position);
        provisions.set(snapshot,positions);
      }
    }
    sections.push(sourceHeading(source)+'\n\n'+line);
    for(const relation of source.quality?.relations||[]){
      if(relation.relation!=='amends'||!/^[a-f0-9]{64}$/.test(relation.official_snapshot_sha256))continue;
      const name=label(relation.source_title),position=label(relation.source_position);
      const snapshot=relation.official_snapshot_sha256;
      if(source.kind==='law'&&name&&position)relations.set(snapshot+' '+position,{name,position,snapshot});
    }
  }
  for(const {name,position,snapshot} of relations.values()){
    const required=position.split('、'),read=provisions.get(snapshot);
    const missing=required.filter(p=>!read?.has(p));
    if(missing.length)gaps.add('《'+name+'》尚缺'+missing.join('、')+'的独立原文，须补读后再判断。');
    else gaps.add('已读回《'+name+'》'+position+'的独立原文。个案适用与过渡规定仍待核对。');
  }
  const template=templateGap(turn.question);
  if(sections.length&&template)gaps.add(template);
  if((sections.length||inventoryOnly)&&/行为.{0,16}发生在/u.test(turn.question)){
    const pair=turn.question.match(/行为.{0,12}?发生在\s*((?:\d{4}年)?\d{1,2}月(?:\d{1,2}日)?)\s*(?:和|与|、)\s*((?:\d{4}年)?\d{1,2}月(?:\d{1,2}日)?)/u);
    if(pair)for(const date of pair.slice(1)){
      const [,year,month,day]=date.match(/^(?:(\d{4})年)?(\d{1,2})月(?:(\d{1,2})日)?$/u);
      const covered=turn.audit?.readConductDates?.some(value=>{
        const [y,m,d]=value.split('-');
        return (!year||year===y)&&Number(m)===Number(month)&&(!day||Number(d)===Number(day));
      });
      const unqueried=covered===false?'本轮没有按该行为时间读回法规原文。':'';
      gaps.add('题述行为时间 '+date+'：'+unqueried+'单独核对该时点的条文版本、施行和过渡规定及行为要件。');
    }
  }
  if(inventoryOnly){
    const target=turn.question.match(/第[〇零一二三四五六七八九十百千万\d]+条(?:之[〇零一二三四五六七八九十百千万\d]+)?/u)?.[0];
    if(target)gaps.add('所问'+target+'的版本、原文及其对结论的支持范围仍须核对。');
  }
  if(!gaps.size)gaps.add('请补核与问题直接相关的完整依据、适用条件及缺失材料。');
  if(skipped)gaps.add('有 '+skipped+' 个引用未通过当前原件、唯一收据或逐字位置核验，已从摘录中移除。');
  const readSummary=(turn.final?'本轮检索已停止。':'')+'以下记录已读原文和待核事项，法律适用仍待判断。';
  const lines=[inventoryOnly?'答复中的检索数量与工具记录不符。以下按本轮实际返回列出取证范围，法律适用仍待核对。':readSummary];
  if(rejectedClaims.length)lines.push('**原答引用未通过核对**',
    [...new Set(rejectedClaims.map(issue=>'- '+issue.reason))].join('\n'),'原答中的断言仍待核实。');
  if(sections.length){
    const heading=inventoryOnly?'实际读回的法条':'已核对的原文';
    lines.push('**'+(rejectedClaims.length?'本轮独立核验的读取记录':heading)+'**',...new Set(sections));
  }
  else lines.push(inventoryOnly?'本轮没有可列明条号的已核法规原件。':'当前没有通过复核的原文可供摘录。');
  const observations=turn.final?.content?.[1];
  if(turn.audit)lines.push(...lawAuditNotes(turn.audit));
  else if(observations?.type==='text'&&observations.text?.startsWith('工具执行记录：'))lines.push(observations.text);
  lines.push('**仍需核对**',[...gaps].map(g=>'- '+g).join('\n'));
  return lines.join('\n\n');
}
