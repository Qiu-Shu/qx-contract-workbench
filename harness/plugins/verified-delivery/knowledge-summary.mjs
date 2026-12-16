import {isDeepStrictEqual as equal} from 'node:util';
import {unpackKnowledgeResult} from '../../desktop/integration/knowledge-memory.mjs';
import layout from '../../desktop/integration/citation-layout.cjs';
import {answerReferences} from '../knowledge/history.mjs';
import {asksForChecklist,knowledgeToolOutcome,lawAuditNotes,lawDateRange,normalizeArticle} from '../../desktop/integration/knowledge-budget.mjs';
import {registeredLawSpan} from '../knowledge/law-print-layout.mjs';

const readTools=new Set(['mcp__qx_knowledge__read_law','mcp__qx_knowledge__read_knowledge','mcp__qx_knowledge__read_knowledge_citation']);
const lawOps=new Map([['mcp__qx_knowledge__search_law','search_law'],['mcp__qx_knowledge__read_law','read_law']]);
const recordHeading='**本轮独立核验的读取记录**';
export const lawRecordHeader=recordHeading+'\n\n以下为本轮已读原文节选。对正文断言的支持范围及法律适用仍待核对。';
const lawStatusNote='※ 法效待核。标记处已核对引文文字，所用版本的效力和适用条件仍须确认。';
const marker=/^【摘录:[0-9a-f]{12}】$/;
export function finalKnowledgeNotice(messages){
  const last=messages.findLast(m=>m.role==='user'&&(!m.source||m.source.kind==='user'||m.source.kind==='qx-knowledge-budget'));
  return last?.source?.kind==='qx-knowledge-budget'&&last.source.form==='notice'&&last.source.summary==='本轮资料读取收尾'&&last;
}

export function knowledgeDeliveryTurn(options,audit){
  const start=options.messages.findLastIndex(m=>m.role==='user'&&(!m.source||m.source.kind==='user'));
  if(start<0)return;
  const turn=options.messages.slice(start+1);
  const final=finalKnowledgeNotice(turn);
  const history=options.messages.slice(0,start).filter(m=>m.role==='assistant'&&
    m.content.some(b=>b.type==='text'&&b.text.includes(recordHeading)&&b.text.includes('LAW:')));
  const historyOnly=!final&&!audit?.consultedLibrary;
  if(historyOnly&&!history.length)return;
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
      if(entry===undefined)reads.set(reference,{reference,receipt:r,signature,message:m,data});
      else if(entry?.signature!==signature)reads.set(reference,null);
    }
  }
  const complete=!ambiguous&&lawCalls.size>0&&lawCalls.size===audit?.lawCallCount&&
    counts.search_law+counts.read_law===lawCalls.size&&counts.search_law===audit.returnedLawSearches&&counts.read_law===audit.returnedLawReads;
  const directDraft=audit?.standaloneConsultation&&audit.directDraft&&complete&&counts.read_law>0&&counts.read_law===reads.size&&
    requests.size===reads.size&&![...requests.values()].includes(null)&&
    [...reads.values()].every(entry=>entry?.receipt.kind==='law'&&entry.receipt.scope==='public_law'&&completePublicArticle(entry.receipt));
  return {reads,requests,history,historyOnly,directDraft,lawCounts:complete?counts:undefined,question:options.messages[start].content.filter(b=>b.type==='text').map(b=>b.text).join('\n'),final,audit};
}

// A follow-up can copy our rendered footer, substituting short keys for quotes.
// Only accept a separate, visible title/key list. Never trust its status or title.
function echoedLawMarkers(answer){
  if(!answer.includes(lawRecordHeader))return;
  const [body,tail,extra]=answer.split('\n\n'+lawRecordHeader+'\n\n');
  if(!body.trim()||!tail||extra!==undefined||/【摘录|(?:LAW|KB|CASE):/u.test(body)||
     !layout.visibleText(answer).endsWith(tail))return;
  const parts=tail.trimEnd().split('\n\n');
  if(parts[0]===lawStatusNote)parts.shift();
  if(!parts.length||parts.length>128||parts.length%2)return;
  const rows=[];
  for(let i=0;i<parts.length;i+=2){
    const title=/^《([^《》\r\n]{1,120})》(?: ※)?$/u.exec(parts[i])?.[1];
    const key=parts[i+1];
    if(!title||!marker.test(key))return;
    rows.push({title,key});
  }
  return {body,rows};
}

// A follow-up may echo the application's prior evidence footer without calling a
// tool. Do not assign old links to the new turn or remove the quoted paragraphs.
export function unrefreshedLawAnswer(answer){
  const visible=layout.visibleText(answer);
  const footer=/\n\n【原文摘录】(?:\s*【摘录:[a-f0-9]{12}】)+\s*$/u.exec(visible);
  const note='本轮未重新读取法条，原文及适用条件请回到此前答复核对。';
  const echoed=echoedLawMarkers(answer);
  if(echoed)return echoed.body+'\n\n'+note;
  if(footer&&answer.endsWith(footer[0]))return answer.slice(0,footer.index)+'\n\n'+note;
  const at=visible.lastIndexOf('\n\n'+recordHeading+'\n');
  if(at<0||!visible.slice(at).includes('LAW:'))return;
  const tail=answer.slice(at+2+recordHeading.length)
    .replace(/^\s*以下为本轮已读原文节选。对正文断言的支持范围及法律适用仍待核对。/u,'')
    .replace(/^\s*※ 法效待核。标记处已核对引文文字，所用版本的效力和适用条件仍须确认。/u,'')
    .replace(/」[ \t]+LAW:[a-f0-9]{64}(?=\s|$)/gu,'」');
  return answer.slice(0,at)+'\n\n'+note+'\n\n'+tail.trimStart();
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

// A failed citation invalidates the draft. Supply only neutral preparation steps
// selected by the user's request, never a sentence or a personal fact from that draft.
export function preparationChecklist(turn){
  const q=turn.question;
  if(!asksForChecklist(q)||!/(?:婚前|结婚(?:登记)?(?:之|以)?前|准备结婚|领证(?:之|以)?前)/u.test(q)||
     !/(?:财产|资产|房产|房贷|购房|买房|债务|婚前协议|公证|彩礼|法律)/u.test(q)||
     /(?:不要|不用|无需|不需要|只要|离婚|诉讼|判决|案例|法条|法律依据|第.{1,8}条|行为日|涉外|香港|澳门|港澳|台湾)/u.test(q)||
     !turn.reads.size||[...turn.reads.keys()].some(key=>!key.startsWith('LAW:')))return;
  return ['**婚前财产与法律准备清单（双方各填一份，再一起核对）**',
    '- □ 列出房产、车辆、存款、投资和股权。记下取得时间、登记人、出资人，保存合同、账单和付款凭证。',
    '- □ 有房贷的，分开记录首付、剩余贷款和婚后还款安排。把装修、加名和出售计划也写下来。',
    '- □ 父母出资时，写明是借款还是赠与、给谁、金额和用途。彩礼和嫁妆另列交付人、收取人及凭证。',
    '- □ 分别列明债务、担保、未还金额、资金用途及还款计划，核对借款合同和签字页。',
    '- □ 商量婚前资产、婚后收入、投资收益及家庭开支怎么安排。把共识写成书面草案，分歧单列。',
    '- □ 考虑公证时，先向拟办理的公证处确认到场、签字和材料要求，备好身份证明、权属证明、出资凭证和协议草案。',
    '可填写　资产____　取得日期____　登记人____　出资来源____　未清债务____　凭证位置____',
    '以上供双方整理材料。具体权属、债务承担和协议效力请结合原件另行核对。'].join('\n\n');
}

export function reportsSearchContradiction(text,audit){
  if(!audit?.budgetBlocks&&!audit?.returnedLawSearches)return false;
  // A cited passage is checked against its source separately from claims about this tool run.
  const narrative=layout.visibleText(text,false).replace(/「[^「」\n]*」(?=[ \t]+(?:LAW:|KB:|【摘录:))/gu,'');
  return narrative.split(/[。；;\n]/u).some(line=>
    (audit.budgetBlocks||/search_law|法规(?:库)?(?:查询|检索)|本轮知识预算/u.test(line))&&reportsBudgetAsEmpty(line));
}

function excerpt(text,reference,selection=text){
  if(typeof text!=='string')return;
  // Only emit a contiguous, unambiguous passage that the existing answer parser can bind.
  for(const line of selection.split(/\r?\n/u)){
    const passage=line.trim();
    const quote=Array.from(passage).length<=320?passage:passage.match(/^.{1,320}?[。！？]/u)?.[0];
    if(!quote||/[<>`\[\]*_|~\\\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|(?:LAW|KB):|https?:\/\//iu.test(quote)||text.indexOf(quote)!==text.lastIndexOf(quote))continue;
    const formatted='「'+quote+'」 '+reference;
    if(answerReferences(formatted).get(reference)?.[0]===quote)return formatted;
  }
}

function completePublicArticle(receipt){
  const {native_ref:law,coverage:c,quality}=receipt;
  return law?.fragment_role==='article_candidate'&&!law.ambiguous&&typeof law.quote==='string'&&
    c?.next===null&&c.start===c.fragment_start&&c.end===c.fragment_end&&c.end>c.start&&
    !quality?.missing_attachment_count&&(!quality?.official_comparison||quality.official_comparison.comparison==='exact')&&
    (!quality||Array.isArray(quality.flags)&&!quality.flags.some(f=>/draft|older_wording|ambiguous/u.test(f))&&
       Array.isArray(quality.relations)&&!quality.relations.some(r=>r?.relation==='amends'));
}

// Only the last system-generated notice is disposable. Keep its evidence,
// the entire tool exchange and the provider's reasoning mode unchanged.
export function consultationDraftMessages(messages,{question,reads}){
  const last=messages.at(-1),source=last?.source;
  if(last?.role!=='user'||source?.kind!=='qx-knowledge-budget'||source.form!=='notice'||
     source.summary!=='一般咨询原文已读'||last.content[0]?.type!=='text')return messages;
  const definition=[...reads.values()].some(({receipt:{native_ref:law}})=>
    ['民法典','中华人民共和国民法典'].includes(law.title)&&normalizeArticle(law.article)==='第六百八十一条');
  let text='核心原文已读。只标已读条号，系统附原文。';
  if(asksForChecklist(question)){
    const notary=question.includes('公证')&&!/(?:不办|不用|不需要|不要|无需|免办|别).{0,4}公证/u.test(question);
    text+=(notary?'列三项清单':'列清单')+'，用 □ 列材料和做法，留资产、出资人、日期、凭证填空。①婚前个人财产证据。②双方财产约定应书面。';
    if(notary)text+='③公证准备建议，办理要求向当地机构确认。';
  }else{
    text+='每项一句，分行写。';
    if(definition)text+='第681条三方和两种触发情形。';
    text+='第685条书面成立方式。第687条一般保证人在什么条件成就前有权拒绝担责，例外只提示“有法定例外，见原文”。签前核对方式、范围和期间。';
  }
  return [...messages.slice(0,-1),{...last,content:[{...last.content[0],text},...last.content.slice(1)]}];
}

// Reconstruct a request-only pointer when every paragraph is still present verbatim
// in the SAME completed answer. Never replace the durable tool result or any prose.
export function lawHistoryMessages(messages){
  let start=-1,projected;
  for(const [end,m] of messages.entries()){
    if(m.role!=='user'||m.source&&m.source.kind!=='user')continue;
    const begin=start;start=end;
    if(begin<0)continue;
    const prior=messages.slice(begin,end);
    const answer=prior.findLast(x=>x.role==='assistant');
    if(answer?.content.length!==1||answer.content[0].type!=='text')continue;
    const marker='\n\n'+recordHeading+'\n\n';
    const text=answer.content[0].text,at=text.lastIndexOf(marker);
    if(at<0||layout.visibleText(text).lastIndexOf(marker)!==at)continue;
    const citations=answerReferences(text.slice(at+marker.length));
    const reads=knowledgeDeliveryTurn({messages:prior},{consultedLibrary:true}).reads;
    for(const [reference,entry] of reads){
      if(!entry||!citations.has(reference))continue;
      const {message:tool,receipt:r,data}=entry;
      if(r.scope!=='public_law'||r.kind!=='law'||tool.content.length!==1||tool.content[0].type!=='text'||
         !completePublicArticle(r)||
         !r.quality?.context||Object.values(r.quality.context).some(Boolean))continue;
      const {generation_id,record_id,fragment_id,title,article,version_id,quote}=r.native_ref;
      const lines=quote.split(/\r?\n/u).map(s=>'「'+s+'」 '+reference);
      if(Object.keys(data).some(k=>!historyFields.has(k))||
         data.title!==undefined&&data.title!==title||
         data.quality!==undefined&&!equal(data.quality,r.quality)||
         data.coverage!==undefined&&!equal(data.coverage,r.coverage)||
         data.citation_line!==undefined&&data.citation_line!=='「'+quote+'」 '+reference||
         data.citation_lines!==undefined&&!equal(data.citation_lines,lines))continue;
      if(!generation_id||!record_id||!fragment_id||!title||!article||!version_id||
         citations.get(reference).join('\n')!==quote.replace(/\r\n/g,'\n'))continue;
      const history={state:'historical_law',title,article,version_id,quality:r.quality,
        locator:{generation_id,record_id,fragment_id,offset:0},notice:'原文逐段见同轮答复。历史读取不能当作本轮依据，引用前须重新读回。'};
      projected??=messages.slice();
      projected[begin+prior.indexOf(tool)]={...tool,content:[{type:'text',text:JSON.stringify(history)}]};
    }
  }
  if(!projected)return messages;
  projected.splice(start,0,{role:'user',source:{kind:'qx-knowledge-budget',form:'notice'},
    content:[{type:'text',text:'以上为历史对话。下一个问题如需引用法条，请按定位重新读取原文。严禁复制旧摘录编号或核验记录。没有本轮读取时说明依据仅来自前文。'}]});
  return projected;
}
const historyFields=new Set(['state','title','citation_label','coverage','quality','coverage_path','quality_path','receipt',
  'citation_line','citation_lines','excerpt_request']);

// A first paragraph may be only an introduction to a list, rule or exception.
// Keep the paragraphs of a short selected article separately navigable.
function shortCivilExcerpt(source,receipt){
  const law=receipt.native_ref;
  if(!completePublicArticle(receipt)||law.quote!==source.text||
     !['民法典','中华人民共和国民法典'].includes(law.title)||
     !law.article||receipt.scope&&receipt.scope!=='public_law'||
     source.text.length>320)return;
  const quotes=source.text.split(/\r?\n/u).map(s=>s.trim()).filter(Boolean);
  if(quotes.length<2||quotes.length>7||!quotes[0].startsWith(normalizeArticle(law.article)+' '))return;
  const lines=quotes.map(q=>excerpt(source.text,source.reference,q));
  if(!lines.every(Boolean))return;
  const actors=quotes.map(q=>/^（[一二三四]）(债权人有证据证明|保证人书面表示放弃)/u.exec(q)?.[1]).filter(Boolean);
  const note=actors.length===2&&actors[0]!==actors[1]?'**主体核对**　原文分别写明“'+actors.join('”和“')+'”。\n\n':'';
  return {quotes,note,text:lines.join('\n\n')};
}

// Compare only the visible assertion and the specific clauses just rechecked.
// A source note supplements the answer, it never edits a saved statement.
function visibleAssertions(body){
  const prose=layout.visibleText(body).replace(/“[^”]*”|「[^」]*」|"[^"\n]*"|^ *>.*/gmu,' ').replace(/\*/gu,'');
  return prose.split(/[。；;！!\n]|，(?=公证|但|而)/u)
    .filter(s=>s&&!/[？?]|不能说|不宜说|并非|不是|并不|误区|错误|不代表|不意味着/u.test(s));
}

function civilClaimNote(claims,receipt,quote,full,briefBody){
  const law=receipt.native_ref;
  if(!completePublicArticle(receipt)||!['中华人民共和国民法典','民法典'].includes(law.title))return;
  const article=normalizeArticle(law.article);
  if(briefBody&&article==='第六百八十一条'&&quote.includes('债务人不履行到期债务或者发生当事人约定的情形时')&&
      claims.some(s=>/保证(?:合同)?(?:就)?[是指].{0,60}债务人(?:还不上|不履行到期债务|到期不还)/u.test(s))&&
      !/约定的?(?:其他)?(?:情形|情况|条件|事由)/u.test(briefBody))
    return '第681条还列明“发生当事人约定的情形”，应与“债务人不履行到期债务”一并核对。';
  if(article==='第一千零六十五条'&&quote.includes('约定应当采用书面形式')){
    if(briefBody&&claims.some(s=>/建议采用书面约定/u.test(s))&&!/约定应当采用书面形式/u.test(briefBody))
      return '第1065条允许双方选择是否作财产约定。一旦作出该项约定，原文要求“约定应当采用书面形式”。';
    const exclusive=/只有书面约定才(?:能|可)(?:改变|变更)(?:财产)?(?:归属|权属)|(?:财产)?(?:归属|权属)只能通过书面约定(?:改变|变更)/u;
    const required=/(?:要(?:改变|变更)(?:法定|财产)?(?:归属|权属)|归属需要变动)的?[，,]?就?(?:必须|须|需要|要)/u;
    if(claims.some(s=>exclusive.test(s)||required.test(s)&&s.includes('书面')))
      return '第1065条的书面形式要求针对双方的财产约定，不能据此推断改变财产归属只有这一种途径。';
  }
  if(article==='第六百八十七条'&&full?.note&&full.quotes.some(q=>q.startsWith('（三）债权人有证据证明'))&&
      full.quotes.some(q=>q.startsWith('（四）保证人书面表示放弃'))){
    const notes=[];
    if(full.quotes.some(q=>q.includes('主合同纠纷未经审判或者仲裁，并就债务人财产依法强制执行仍不能履行债务前，有权拒绝向债权人承担保证责任'))&&
        claims.some(s=>/强制执行后仍不能(?:清偿|还清|履行债务|履行|偿还)[，,]?(?:一般)?(?:保证人)?才(?:能|可以|有权)拒绝(?:先付|(?:向债权人)?(?:承担|担责|代偿|偿还))/u.test(s)))
      notes.push('正文将第687条规定的时点说反了。主合同纠纷未经审判或仲裁，并就债务人财产依法强制执行仍不能履行债务前，一般保证人有权拒绝向债权人承担保证责任，法定例外见下方原文。');
    const guarantor=claims.some(s=>/你是保证人|你向债权人承诺|你作为保证人/u.test(s));
    if(claims.some(s=>/(?:保证人|债务人)(?:有证据证明|举证证明).{0,16}(?:财产不足|丧失履行能力)|(?:债权人|债务人)书面(?:表示)?放弃(?:该|此|拒绝)|信用状况出现特定情形|四[类种]法定例外(?:及|以及)保证人书面放弃/u.test(s)||
        guarantor&&/你有证据证明.{0,12}财产不足/u.test(s)))
      notes.push('第687条第（三）项写的是债权人有证据证明，第（四）项是保证人书面表示放弃。应按原文逐项核对，不能互换主体或重复计算。');
    return notes.join('\n\n');
  }
}

function label(value){
  return typeof value==='string'&&/^[\p{L}\p{N}（）()、，。· ._-]{1,120}$/u.test(value)&&!value.includes('_')?value:'';
}

// Bare article numbers are not citations. In brief answers we can still show
// a separate list of matching public originals, using only keys issued this turn.
function consultationArticles(answer,turn){
  const brief=turn.audit?.standaloneConsultation;
  if(!brief&&!turn.history?.length||!turn.requests.size||!answer.includes('第'))return;
  const lawName=s=>s.replace(/^中华人民共和国/u,'');
  const reads=[];
  for(const [ref,entry] of turn.reads){
    const law=entry?.receipt.native_ref;
    if(!ref.startsWith('LAW:')||typeof law?.article!=='string'||law.ambiguous)continue;
    reads.push({ref,number:normalizeArticle(law.article),title:lawName(label(law.title))});
  }
  const visible=layout.visibleText(answer).replace(/「[^「」]*」/gu,' ');
  const matched=new Set(),missing=new Set();
  let last=0,title='';
  const article=/第[零〇一二三四五六七八九十百千万0-9０-９]+条(?:之[零〇一二三四五六七八九十百千万0-9０-９]+)?/gu;
  for(const item of visible.matchAll(article)){
    const prefix=visible.slice(last,item.index).trimEnd().replace(/[*_]+$/u,'').trimEnd();
    last=item.index+item[0].length;
    const named=/《([^《》\r\n]{1,120})》(?:规定)?的?$/u.exec(prefix)?.[1];
    if(named)title=lawName(label(named))||null;
    else if(!/^[、，,与及和或\s]*$/u.test(prefix)){
      // A short title can be a suffix of another law. Require a word boundary
      // or a citation cue, and carry an unknown title across adjacent numbers.
      title=reads.find(r=>r.title&&prefix.endsWith(r.title)&&
        /(?:^|[^\p{L}]|按|见|依|依据|根据|参照|按照|适用|与|及|和|或)(?:中华人民共和国)?$/u.test(prefix.slice(0,-r.title.length)))?.title||'';
      if(!title&&/(?:法典|法|条例|办法|规定|解释|规则|合同|协议|》)(?:（[^（）\r\n]*）|\([^()\r\n]*\))?的?$/u.test(prefix))title=null;
    }
    if(title===null)continue;
    const number=normalizeArticle(item[0]);
    const hits=reads.filter(r=>r.number===number&&(!title||r.title===title));
    // Without a title, never choose between competing laws or versions.
    if(hits.length===1&&hits[0].title)matched.add(hits[0].ref);
    else if(!hits.length&&(!title||/(?:法典|法|条例|办法|规定|解释|规则)$/u.test(title)))
      missing.add((title?'《'+title+'》':'')+item[0]);
  }
  if(!last)return; // No article numbers. Preserve recovery of an empty requested appendix.
  if(!brief){
    // In a mixed case only point out old numbers, never add an automatic quotation
    // or treat a contract clause as a new statutory source.
    if(!missing.size||!matched.size||!reads[0]?.title||reads.some(r=>r.title!==reads[0].title))return;
    const prior=new Set();
    for(const m of turn.history)for(const block of m.content){
      if(block.type!=='text'||!block.text.includes(recordHeading))continue;
      for(const [ref,quotes] of answerReferences(block.text.split(recordHeading).at(-1))){
        if(!ref.startsWith('LAW:'))continue;
        const first=quotes[0]?.matchAll(article).next().value;
        if(first?.index===0)prior.add(normalizeArticle(first[0]));
      }
    }
    return {keys:[],missing:[...missing].filter(n=>!n.startsWith('《')&&prior.has(normalizeArticle(n)))};
  }
  const keys=[...turn.requests].filter(([,ref])=>matched.has(ref)).map(([key])=>key);
  return {keys,missing:[...missing].filter(name=>matched.size||name.startsWith('《'))};
}

// A model may put an abbreviated ID next to a complete article number.
// Select by the article alone. A prefix can only veto a match, never create one.
function withoutAbbreviations(answer,turn){
  if(!turn.audit?.standaloneConsultation||!answer.includes('LAW:')||!answer.includes('…')||
     /[「」]|【摘录|(?:KB|CASE):/u.test(answer)||!turn.requests.size||turn.reads.size>8)return answer;
  const visible=layout.visibleText(answer);
  const text=answer.replace(/（((?:民法典)?(第[0-9]{1,4}条))，LAW:([a-f0-9]{6})…）/gu,(raw,label,article,prefix,at)=>{
    if(!visible.startsWith(raw,at))return raw;
    const number=normalizeArticle(article);
    const hits=[...turn.reads.values()].filter(r=>normalizeArticle(r?.receipt.native_ref?.article)===number);
    if(hits.length!==1)return raw;
    const {reference,receipt}=hits[0];
    if(receipt.kind!=='law'||receipt.scope!=='public_law'||!completePublicArticle(receipt)||
       !['民法典','中华人民共和国民法典'].includes(receipt.native_ref.title)||
       !reference.startsWith('LAW:'+prefix)||![...turn.requests.values()].includes(reference))return raw;
    return '（'+label+'）';
  });
  return text.includes('LAW:')?answer:text;
}

// Requests are a drafting convenience. Only the original protocol is saved in an answer.
export async function resolveExcerptRequests(answer,turn,options,scope,recheck){
  const echoed=echoedLawMarkers(answer);
  if(echoed){
    const {body,rows}=echoed;
    if(rows.every(({title,key})=>{
      const r=turn.reads.get(turn.requests.get(key))?.receipt;
      return r?.kind==='law'&&r.scope==='public_law'&&label(r.native_ref.title)===title;
    })){
      const checked=await resolveMarkers(body+'\n\n【原文摘录】\n'+rows.map(r=>r.key).join('\n'),turn,options,scope,recheck);
      if(!checked.issues.length)return checked;
    }
    return {text:body+'\n\n摘录未通过本轮原件核对，未列作依据。正文分析仍须核实。',changed:true,issues:[],inventory:[],independentQuotes:[]};
  }
  // A model may copy whole paragraphs instead of using the issued markers.
  // Only a final, visible, verbatim list can be expanded into linked originals.
  const heading='\n【原文摘录】\n';
  if(turn.audit?.standaloneConsultation&&answer.includes(heading)&&!/(?:LAW|KB|CASE):|【摘录/u.test(answer)){
    const [body,tail,extra]=answer.split(heading);
    const lines=tail.split('\n').filter(s=>s.trim());
    const numbered=/^第[一二三四五六七八九十百千零]+条 .+$/u;
    const labelled=lines.every(s=>/^「[^「」]+」$/u.test(s)||numbered.test(s));
    if(extra===undefined&&body.trim()&&lines.length&&lines.length<=64&&
        layout.visibleText(answer).endsWith(heading+tail)&&(labelled||numbered.test(lines[0]))){
      const checked=await resolveMarkers(body.trimEnd(),turn,options,scope,recheck);
      // An unlabelled continuation is safe only in the complete ordered text.
      let last=-1;
      const matches=(labelled||lines.length===checked.independentQuotes.length)&&lines.every(line=>{
        let joined=-1;
        const hits=checked.independentQuotes.filter(({reference,quote},i,quotes)=>{
          const r=turn.reads.get(reference)?.receipt;
          if(r?.scope!=='public_law'||!completePublicArticle(r))return false;
          if(!labelled)return line===quote;
          const article=normalizeArticle(r.native_ref.article)+' ';
          if(line==='「'+quote+'」'||line===(quote.startsWith(article)?quote:article+quote))return true;
          // The list lead-in and its first item can share one printed line.
          const next=quotes[i+1];
          if(!quote.startsWith(article)||!quote.endsWith('：')||next?.reference!==reference||
             !next.quote.startsWith('（一）')||line!==quote+next.quote)return false;
          joined=i;
          return true;
        });
        const at=checked.independentQuotes.indexOf(hits[0]);
        if(hits.length!==1||at<=last)return false;
        last=at===joined?at+1:at;
        return true;
      });
      if(matches&&!checked.articleGap&&!checked.issues.length)return checked;
      return {...checked,text:answer+'\n\n手写摘录未通过本轮逐段比对，请核对原件。',changed:true,inventory:[],independentQuotes:[]};
    }
  }
  return resolveMarkers(withoutAbbreviations(answer,turn),turn,options,scope,recheck);
}

async function resolveMarkers(answer,turn,options,scope,recheck){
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
  // Short responses sometimes end immediately after the requested appendix
  // heading. Only list this turn's public law receipts, never private KB reads.
  const articles=consultationArticles(answer,turn);
  if(articles?.missing.length)result.articleGap='本轮读取记录未覆盖'+articles.missing.join('、')+'。';
  const implicit=!answer.includes('【摘录');
  if(implicit&&!/\r?\n\r?\n【原文摘录】\s*$/u.test(answer)){
    if(!articles?.keys.length||/LAW:|KB:|【原文摘录】/u.test(answer))return result;
    answer+='\n\n【原文摘录】';
  }
  const visible=layout.visibleText(answer).split('\n');
  const lines=answer.split('\n');
  const heading=lines.findLastIndex((line,i)=>visible[i]===line&&(i===0||!lines[i-1].trim())&&
    (line.trimEnd()==='【原文摘录】'||!implicit&&turn.audit?.standaloneConsultation&&line==='**原文摘录**'));
  if(implicit){
    if(heading<0||lines.slice(heading+1).some(line=>line.trim()))return result;
    const issued=(turn.audit?.standaloneConsultation?articles?.keys:undefined)??[...turn.requests].filter(([,ref])=>ref?.startsWith('LAW:')&&turn.reads.get(ref)).map(([key])=>key);
    if(!issued.length||issued.length>64)return result;
    for(const key of issued){lines.push(key);visible.push(key);}
  }
  const appendix=heading>=0&&lines.slice(heading+1).every((line,i)=>visible[heading+i+1]===line&&
    (!line.trim()||marker.test(line.trimEnd())));
  const issues=result.issues,inventory=new Set(),inline=new Map(),notes=new Set();
  const onlyLaws=turn.requests.size&&turn.reads.size&&
    [...turn.reads.values()].every(entry=>entry?.receipt.kind==='law');
  const briefLaw=turn.audit?.standaloneConsultation&&onlyLaws;
  // Keep large inventories, inline citations and mixed/private sources on their
  // original path. At most eight selected articles of seven paragraphs each.
  const shortList=appendix&&onlyLaws&&(briefLaw||!implicit)&&turn.reads.size<=8;
  const body=shortList?lines.slice(0,heading).join('\n'):'';
  const claims=shortList?visibleAssertions(body):[];
  let count=0,missingExcerpt=false;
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
      // An unknown key in the separate, marker-only appendix selects no source.
      // Keep the prose subject to normal claim checks. Inline or ambiguous IDs still fail closed.
      if(independent&&turn.requests.size&&!turn.requests.has(key))missingExcerpt=true;
      else if(briefLaw&&!independent&&!quoted&&visible[i]===line&&!/「|」|(?:LAW|KB|CASE):/u.test(raw)){
        // Discard the offending line, never resolve its token. Other lines still go through citation checks.
        missingExcerpt=true;
        if(i>0&&visible[i-1]===lines[i-1]&&/^(?:【原文摘录】|\*\*【原文摘录】\*\*)$/u.test(lines[i-1].trimEnd()))
          lines[i-1]='';
      }else issues.push({code:'request_invalid',reason:'摘录标记格式、位置或本轮唯一读取记录未通过核对。'});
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
        const quote=answerReferences(line).get(reference)[0];
        const full=shortList&&shortCivilExcerpt(source,entry.receipt);
        const note=shortList&&source.text===entry.receipt.native_ref?.quote&&civilClaimNote(claims,entry.receipt,quote,full,briefLaw&&body);
        if(note)notes.add(note);
        const omitted=!full&&(shortList||briefLaw)&&source.kind==='law'&&source.text.trim()!==quote&&
          (/除外|另有规定|另有约定|不适用/u.test(source.text.replace(quote,' '))||/除外[：:]$/u.test(quote));
        result.inventory.push(sourceHeading(source,turn)+(omitted?'（原文另有限制或例外，摘录未列全）':'')+'\n\n'+
          (full?(note?'':full.note)+full.text:line));
        for(const q of full?.quotes??[quote])result.independentQuotes.push({reference,quote:q});
      }
      else if(implicit)missingExcerpt=true;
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
    if(missingExcerpt)result.text+=(result.text?'\n\n':'')+(implicit?
      '部分法条原件未通过本轮复核，未列作依据。正文分析仍须核实。':'部分摘录未通过本轮格式或编号核对，相关行未列作依据。正文分析仍须核实。');
    if(notes.size)result.text+='\n\n**原文对照**　'+[...notes].join('\n\n');
    if(turn.lawCounts?.search_law===0&&turn.lawCounts.read_law>0&&
       claims.some(s=>/本(?:轮|次)未(?:检索|查)到.{1,30}(?:法|条例|办法|规定|解释)原文/u.test(s)))
      result.text+='\n\n**检索记录**　本轮按定位读取了法条，未发起法规库检索。未读到的原文仍须另查。';
  }
  return result;
}

export function sourceHeading(source,turn){
  const nested=source.kind==='law'&&typeof source.title==='string'&&source.title.match(/^([^《》]+)《([^《》]+)》([^《》]*)$/u);
  const title=nested&&label(nested[1]+nested[2]+nested[3])?nested[1]+'〈'+nested[2]+'〉'+nested[3]:label(source.title);
  const old=source.quality?.flags?.includes('older_wording_incomplete_for_current_rule');
  let heading=(title?'《'+title+'》':'已读原文')+(old?'（旧条文）':'');
  if(source.kind==='law'){
    const date=source.quality?.context?.conduct_date;
    if(typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date))heading+='，读取使用的行为日 '+date;
    if(source.quality?.legal_status==='unverified'){
      heading+=' ※';
      if(!turn?.explainedLawStatus)heading=lawStatusNote+'\n\n'+heading;
      if(turn)turn.explainedLawStatus=true;
    }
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
    if(line)inventory.push(sourceHeading(source,turn)+'。模型正文未引用这次读取的编号。\n\n'+line);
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

export async function stoppedKnowledgeAnswer(turn,options,scope,recheck,{inventoryOnly=false,rejectedClaims=[],checklist}={}){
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
    sections.push(sourceHeading(source,turn)+'\n\n'+line);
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
  if(checklist)lines.unshift(checklist);
  if(turn.audit)lines.push(...lawAuditNotes(turn.audit,!!checklist));
  else if(observations?.type==='text'&&observations.text?.startsWith('工具执行记录：'))lines.push(observations.text);
  lines.push('**仍需核对**',[...gaps].map(g=>'- '+g).join('\n'));
  return lines.join('\n\n');
}
