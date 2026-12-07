import {isDeepStrictEqual as equal} from 'node:util';
import {CONTENT_SESSION,CONTENT_PROJECT} from '../../desktop/integration/content-knowledge-scope.mjs';
import layout from '../../desktop/integration/citation-layout.cjs';
import {receiptFactIssues,receiptStatements} from './receipt-facts.mjs';
import {citedAmendments,restoredLawLines} from './law-print-layout.mjs';
import {unpackKnowledgeResult} from '../../desktop/integration/knowledge-memory.mjs';

const names=new Set(['read_knowledge','read_knowledge_citation','read_law'].map(name=>'mcp__qx_knowledge__'+name));
const consulted=new Set([...names,'mcp__qx_knowledge__search_law','mcp__qx_knowledge__search_knowledge']);
export function consultedTool(name){return consulted.has(name);}
const token=/^(?:KB:[a-f0-9-]{36}:\d+:[a-f0-9]{12}:[a-f0-9]{16}|LAW:[a-f0-9]{64})$/;
const reject=message=>{throw Object.assign(Error(message),{status:409});};

export function answerReferences(text){
  const records=new Map();
  for(const ref of layout.explicitReferences(text,true)){
    if(!ref.reference)continue;
    const quotes=records.get(ref.reference)||[];
    for(const quote of ref.quotes)if(!quotes.includes(quote))quotes.push(quote);
    records.set(ref.reference,quotes);
  }
  return records;
}

// A public statute can be read in any case. The answer which used it belongs to its original case.
export function answerOwner(events,session,seq,stored){
  const local=events.filter(e=>[e.sessionId,e.data?.sessionId].every(s=>s===undefined||s===session));
  const answers=local.filter(e=>e.seq===seq&&e.type==='assistant/message'&&e.data.message?.role==='assistant');
  if(answers.length!==1||!Number.isSafeInteger(answers[0].data.turn))reject('已保存回答不可用。');
  const {turn,message}=answers[0].data;
  const denied=()=>{throw Object.assign(Error('这份历史依据的案件归属无法核对。'),{status:403});};
  const projects=new Set();
  if(stored!=null){
    if(stored.session!==session||stored.messageSeq!==seq||stored.turn!==turn||!message.id||
       stored.answer!==message.id||typeof stored.project!=='string'||!stored.project||stored.project==='*')denied();
    projects.add(stored.project);
  }
  const prior=local.filter(e=>e.seq<seq);
  const boundary=prior.findLast(e=>e.type==='turn/start')??
    prior.findLast(e=>e.type==='user/message'&&(!e.data.source||e.data.source.kind==='user'));
  if(boundary){
    for(const e of prior.filter(e=>e.seq>boundary.seq)){
      if(e.type==='turn/end'||Number.isSafeInteger(e.data?.turn)&&e.data.turn!==turn)denied();
      const src=e.type==='user/message'&&e.data.source;
      if(src?.kind!=='qx-knowledge-budget'||src.form!=='notice')continue;
      if(typeof src.binding?.project!=='string'||!src.binding.project||src.binding.project==='*'||
          !Number.isSafeInteger(src.binding.revision))denied();
      projects.add(src.binding.project);
    }
    if(boundary.type==='turn/start'&&boundary.data.turn!==turn)denied();
  }
  if(projects.size>1)denied();
  const publicRead=prior.some(e=>e.data.turn===turn&&e.type==='tool/call'&&['mcp__qx_knowledge__read_law','mcp__qx_knowledge__search_law'].includes(e.data.name))||
    prior.some(e=>e.data.turn===turn&&e.type==='tool/result'&&unpackKnowledgeResult(e.data.message)?.receipt?.kind==='law');
  const lawAnswer=publicRead||message.content.some(b=>b.type==='text'&&/\bLAW:/.test(b.text));
  return {project:projects.values().next().value,lawAnswer,answer:message.id,turn};
}

// An intermediate tool card has no answer seq. Recover its *native* turn boundary and executed law call.
export async function lawTurnProject(query,session,turn,{loadAnswer,activeReadScope,resolveScope,snapshot},signal){
  if(!session||!Number.isSafeInteger(turn)||turn<0||(!snapshot&&!query?.readSession))return null;
  const raw=snapshot??await query.readSession(session);
  if(raw.session?.id!==session||!Number.isSafeInteger(raw.inheritedEventCount)||!Array.isArray(raw.events))return null;
  const starts=raw.events.filter(e=>e.type==='turn/start'&&e.seq>=raw.inheritedEventCount);
  const matches=starts.filter(e=>e.data.turn===turn);
  if(matches.length!==1)return null;
  const begin=matches[0],end=starts.find(e=>e.seq>begin.seq)?.seq??Infinity;
  const projects=new Set(),events=[begin];let law=false,ended=false;
  for(const e of raw.events){
    if(e.seq<=begin.seq||e.seq>=end)continue;
    signal?.throwIfAborted();
    if([e.sessionId,e.data?.sessionId].some(id=>id!==undefined&&id!==session)||Number.isSafeInteger(e.data.turn)&&e.data.turn!==turn)return null;
    if(e.type==='turn/end'){ended=true;break;}
    events.push(e);
    if(e.type==='tool/call'&&e.data.turn===turn&&e.data.callId&&
        ['mcp__qx_knowledge__read_law','mcp__qx_knowledge__search_law'].includes(e.data.name))law=true;
    const src=e.type==='user/message'&&e.data.source;
    if(src?.kind==='qx-knowledge-budget'&&src.form==='notice'){
      if(!src.binding?.project||src.binding.project==='*'||!Number.isSafeInteger(src.binding.revision))return null;
      projects.add(src.binding.project);
    }
    if(e.type==='assistant/message'&&e.data.message?.role==='assistant'&&e.data.message.id&&e.data.message.content.some(b=>b.type==='text')){
      const stored=await loadAnswer?.(session,e.seq);
      if(stored!=null){
        try{projects.add(answerOwner(events,session,e.seq,stored).project);}catch{return null;}
      }
    }
  }
  if(!law)return null;
  if(!ended&&end===Infinity){
    const pin=await activeReadScope?.(session);
    if(pin){
      const current=await resolveScope?.(session);
      if(!pin.project||pin.project==='*'||!Number.isSafeInteger(pin.revision)||pin.project!==current?.project||pin.revision!==current.revision)return null;
      const latest=await query.listEvents(session);
      if(latest.findLast(e=>e.type==='turn/start')?.seq!==begin.seq||latest.some(e=>e.seq>begin.seq&&e.type==='turn/end'))return null;
      projects.add(pin.project);
    }
  }
  return projects.size===1?[...projects][0]:null;
}

// Only tool results bound to actual KB calls can place case document content in a model request.
const documentTools=new Set(['list_knowledge','search_knowledge','read_knowledge','read_knowledge_citation'].map(n=>'mcp__qx_knowledge__'+n));
const layeredTools=new Set(['knowledge_start','knowledge_recall','knowledge_read']);
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function addContextDocuments(message,calls,documents,entries){
  if(message.role==='assistant'){
    for(const b of message.content||[])if(b.type==='tool-call')calls.set(b.id,b.name);
  }else if(message.role==='tool'&&entries&&layeredTools.has(calls.get(message.toolCallId))&&!message.isError){
    const name=calls.get(message.toolCallId),data=unpackKnowledgeResult(message,{includeToolError:true});
    if(data?.error)return; // The local layered tools return a sole error string on failure.
    if(!data||name==='knowledge_recall'&&!Array.isArray(data))return false;
    let index;
    if(name==='knowledge_start'){
      try{index=JSON.parse(data.memory);}catch{return false;}
      if(!Array.isArray(index?.layer1)||index.layer2!==undefined&&!Array.isArray(index.layer2))return false;
    }
    const rows=Array.isArray(data)?data:[data,...index?.layer1||[],...index?.layer2||[]];
    for(const row of rows){
      if(row===data&&index)continue;
      if(uuid.test(row?.id))entries.add(row.id);
      else if(typeof row?.id!=='string'||!(/^(?:attachment-|memory-)/).test(row.id))return false;
    }
    for(const row of data.sources||[])if(uuid.test(row?.document))documents.add(row.document);
  }else if(message.role==='tool'&&documentTools.has(calls.get(message.toolCallId))&&!message.isError){
    const data=unpackKnowledgeResult(message);
    const tool=calls.get(message.toolCallId);
    const rows=tool.endsWith('__list_knowledge')?data?.documents:tool.endsWith('__search_knowledge')?data?.matches:[data];
    if(!Array.isArray(rows))return false;
    for(const row of rows){
      const doc=row?.document_id||row?.id;
      if(typeof doc!=='string'||!uuid.test(doc))return false;
      documents.add(doc);
    }
  }
}
export function contextDocuments(messages,entries){
  const calls=new Map(),documents=new Set();
  for(const m of messages)addContextDocuments(m,calls,documents,entries);
  return documents;
}

const lawContextTools=new Set(['mcp__qx_knowledge__read_law','mcp__qx_knowledge__search_law']);
function hasLawSource(m,calls){
  if(m?.role==='assistant')return m.content?.some(b=>b.type==='tool-call'&&lawContextTools.has(b.name)||
    b.type==='text'&&/\bLAW:/.test(b.text));
  return m?.role==='tool'&&(lawContextTools.has(calls.get(m.toolCallId))||unpackKnowledgeResult(m)?.receipt?.kind==='law');
}

async function nativeContext(query,sessionId,signal){
  signal?.throwIfAborted();
  if(query.readSession){
    const log=await query.readSession(sessionId);
    if(log.session?.id===sessionId&&Number.isSafeInteger(log.inheritedEventCount))return log;
    return;
  }
  // Older hosts may only expose event metadata and individual native records.
  const records=await query.listEvents?.(sessionId)??[],events=[];
  for(const record of records){
    signal?.throwIfAborted();
    const e=record.data?record:(await query.readEvent({sessionId,seq:record.seq,before:0,after:0},signal)).target;
    if(e?.seq!==record.seq||e.type!==record.type||[record.sessionId,e.sessionId,e.data?.sessionId].some(id=>id!==undefined&&id!==sessionId))return;
    events.push(e);
  }
  const surface=await query.readSurface(sessionId);
  if(surface.session?.id!==undefined&&surface.session.id!==sessionId)return;
  const bySeq=new Map([...surface.events,...events].map(e=>[e.seq,e]));
  return {session:surface.session,events:[...bySeq.values()].sort((a,b)=>a.seq-b.seq),inheritedEventCount:surface.inheritedEventCount};
}

// An answer, question, or compact summary may retain a law lookup's case dates without any LAW token.
function lawContextTurns(snapshot,messages,calls,checkpoint){
  const byId=new Map(),localLaws=new Map(),inheritedLaws=new Map(),wanted=new Set(),frames=[],nativeCalls=new Map();
  const lawTurns=e=>e.seq<snapshot.inheritedEventCount?inheritedLaws:localLaws;
  let currentTurn,through;
  for(const e of snapshot.events){
    if(e.type==='turn/start'){currentTurn=e.data.turn;nativeCalls.clear();}
    if(e.type==='tool/call')nativeCalls.set(e.data.callId,e.data.name);
    const turn=Number.isSafeInteger(e.data?.turn)?e.data.turn:currentTurn;
    const m=e.type==='user/message'?e.data:e.data?.message;
    if(m){
      const frame={e,turn,m};frames.push(frame);
      if(m.id){
        if(!byId.has(m.id))byId.set(m.id,[]);
        byId.get(m.id).push(frame);
      }
      if(checkpoint?.id&&m.id===checkpoint.id&&m.source?.kind==='compact-checkpoint'){
        if(through!==undefined)return;
        through=e.seq;
      }
    }
    if(e.type==='tool/call'&&lawContextTools.has(e.data.name)||hasLawSource(m,nativeCalls)){
      if(!Number.isSafeInteger(turn))return;
      if(!lawTurns(e).has(turn))lawTurns(e).set(turn,e.seq);
    }
    if(e.type==='turn/end')currentTurn=undefined;
  }
  if(checkpoint){
    if(through===undefined&&(localLaws.size||inheritedLaws.size)||[...inheritedLaws.values()].some(first=>first<through))return;
    for(const [turn,first] of localLaws)if(first<through)wanted.add(turn);
  }
  for(const m of messages){
    if(m===checkpoint)continue;
    let candidates=byId.get(m.id)??[];
    if(!m.id&&['assistant','tool','user'].includes(m.role)&&(localLaws.size||inheritedLaws.size))
      candidates=frames.filter(f=>f.m.role===m.role&&equal(f.m.content,m.content)&&
        (m.role!=='tool'||m.toolCallId===f.m.toolCallId));
    const lawFrames=candidates.filter(f=>lawTurns(f.e).has(f.turn));
    if(hasLawSource(m,calls)&&!lawFrames.length||lawFrames.some(f=>f.e.seq<snapshot.inheritedEventCount))return;
    for(const f of lawFrames)wanted.add(f.turn);
  }
  return {wanted,through};
}

// A checkpoint retains only earlier sources, even when new turns have since appended to the log.
function checkpointSources(events,through,sessionId,signal){
  const calls=new Map(),documents=new Set(),entries=new Set();
  for(const target of events){
    if(target.seq>=through)break;
    signal?.throwIfAborted();
    if(target.type==='tool/call')calls.set(target.data.callId,target.data.name);
    else if(target.data?.message&&addContextDocuments(target.data.message,calls,documents,entries)===false)return;
  }
  return {sessionId,through,documents,entries};
}

export async function checkContextAccess(services,{sessionId,scope,messages,signal},preStep=false){
  const {query,resolveScope,checkDocuments,checkEntries,checkpointCache}=services;
  const pinned=b=>typeof b?.project==='string'&&b.project.length>0&&b.project!=='*'&&Number.isSafeInteger(b.revision);
  const same=(a,b)=>pinned(a)&&a.project===b?.project&&a.revision===b.revision;
  if(!sessionId||!Array.isArray(messages)||(!preStep&&!pinned(scope))||signal?.aborted)return false;
  const entries=new Set(),documents=new Set(),calls=new Map(),unpaired=new Map();
  for(const m of messages){
    if(m.role==='tool'&&m.source?.kind==='tool'&&!m.isError&&!calls.has(m.toolCallId))
      unpaired.set(m.toolCallId,m);
    else if(addContextDocuments(m,calls,documents,entries)===false)return false;
  }
  const checkpoint=messages.findLast(m=>m.role==='user'&&m.source?.kind==='compact-checkpoint');
  const lawMarker=messages.some(m=>hasLawSource(m,calls));
  const nativeMessages=messages.some(m=>m.role==='assistant'||m.role==='tool'||
    m.role==='user'&&(!m.source||['user','qx-knowledge-budget'].includes(m.source.kind)));
  const inspect=checkpoint||lawMarker||nativeMessages&&query;
  if(preStep&&!inspect&&!unpaired.size&&!entries.size&&!documents.size)return !signal?.aborted;
  const before=await resolveScope(sessionId);
  if(scope&&!same(scope,before)||signal?.aborted)return false;
  if(unpaired.size){
    // A projected tool/result can be visible without the raw call. Recover only its native parent.
    const surface=await query.readSurface(sessionId);
    for(const e of surface.events){
      const m=e.data?.message,id=m?.toolCallId;
      if(e.type!=='tool/result'||!unpaired.has(id)||m.id!==unpaired.get(id).id)continue;
      for(const seq of e.sourceEventSeqs||[]){
        const {target}=await query.readEvent({sessionId,seq,before:0,after:0},signal);
        if(target?.type!=='tool/call'||target.data.callId!==id||target.data.turn!==e.data.turn||target.seq>=e.seq)continue;
        calls.set(id,target.data.name);
        if(addContextDocuments(unpaired.get(id),calls,documents,entries)===false)return false;
        unpaired.delete(id);break;
      }
    }
    if(unpaired.size)return false;
  }
  let lawTurns;
  if(inspect){
    if(!query)return false;
    const snapshot=await nativeContext(query,sessionId,signal);
    if(!snapshot)return false;
    lawTurns=lawContextTurns(snapshot,messages,calls,checkpoint);
    if(!lawTurns)return false;
    for(const turn of lawTurns.wanted){
      if(!pinned(before)||await lawTurnProject(query,sessionId,turn,{...services,snapshot},signal)!==before.project)return false;
    }
    if(checkpoint){
      let prior=checkpointCache?.get(checkpoint);
      if(prior?.sessionId!==sessionId||prior.through!==lawTurns.through){
        prior=checkpointSources(snapshot.events,lawTurns.through,sessionId,signal);
        if(!prior)return false;
        checkpointCache?.set(checkpoint,prior);
      }
      for(const id of prior.documents)documents.add(id);
      for(const id of prior.entries)entries.add(id);
    }
  }
  if(preStep&&!documents.size&&!entries.size&&!lawTurns?.wanted.size)return !signal?.aborted;
  if(!pinned(before))return false;
  if(entries.size&&await checkEntries(before.project,[...entries],signal)!==true)return false;
  if(documents.size&&await checkDocuments(before.project,[...documents],signal)!==true)return false;
  return same(before,await resolveScope(sessionId))&&!signal?.aborted;
}
export function libraryAnswerDocuments(events,resolveEntry){
  const calls=new Map(),documents=new Set(),answers=new Map(),entries=new Set();
  for(const e of events){
    if(e.type==='tool/call'){calls.set(e.data.callId,e.data.name);continue;}
    const m=e.data?.message;
    if(!m)continue;
    if(m.role==='assistant'&&documents.size&&m.content?.some(b=>b.type==='text'&&b.text))answers.set(e.seq,new Set(documents));
    addContextDocuments(m,calls,documents,entries);
    for(const entry of entries)for(const doc of resolveEntry?.(entry)||[])documents.add(doc);
    entries.clear();
  }
  return answers;
}

export async function answerEvents(query,sessionId,seq,signal,surface){
  const {events}=surface||await query.readSurface(sessionId);
  const answer=events.find(e=>e.seq===seq&&e.type==='assistant/message'&&e.data?.message?.role==='assistant');
  if(!answer||!query.readEvent)return events;
  const text=answer.data.message.content.filter(b=>b.type==='text').map(b=>b.text).join('\n');
  const references=answerReferences(text);
  const present=new Set(events.map(e=>e.seq)),additional=[];
  for(const e of events){
    if(e.seq>=seq||e.type!=='tool/result'||e.data?.turn>answer.data.turn)continue;
    const data=unpackKnowledgeResult(e.data.message);
    if(!data&&references.size)continue;
    const candidates=[data?.citation,data?.citation_label,...(Array.isArray(data?.chunks)?data.chunks:[]).map(c=>c.citation)];
    if(references.size?!candidates.some(c=>references.has(c)):e.data.turn!==answer.data.turn)continue;
    for(const parent of e.sourceEventSeqs||[]){
      if(!Number.isSafeInteger(parent)||parent<0||parent>=e.seq||present.has(parent))continue;
      const {target}=await query.readEvent({sessionId,seq:parent,before:0,after:0},signal);
      if(target.seq===parent&&target.type==='tool/call'&&target.data.turn===e.data.turn&&
          target.data.callId===e.data.message.toolCallId&&consulted.has(target.data.name))additional.push(target);
      present.add(parent);
    }
  }
  return [...events,...additional].sort((a,b)=>a.seq-b.seq);
}

function uniqueRead(events,sessionId,turn,messageSeq,reference,sameTurn){
  const local=events.filter(e=>[e.sessionId,e.data?.sessionId].every(s=>s===undefined||s===sessionId));
  const calls=new Map(),matches=new Map();
  for(const e of local){
    if(e.seq>=messageSeq||e.data?.turn>turn||sameTurn&&e.data.turn!==turn)continue;
    const d=e.data,m=d.message;
    if(e.type==='tool/call'&&names.has(d.name)){
      const id=d.turn+':'+d.callId;calls.set(id,calls.has(id)?null:e);continue;
    }
    if(e.type!=='tool/result'||m?.role!=='tool'||m.isError||d.isError||m.source&&(m.source.kind!=='tool'||m.source.callId!==m.toolCallId))continue;
    const call=calls.get(d.turn+':'+m.toolCallId);
    if(!call||e.seq<=call.seq||d.step!==call.data.step||e.sourceEventSeqs&&!e.sourceEventSeqs.includes(call.seq))continue;
    const data=unpackKnowledgeResult(m);
    if(!data)continue;
    let args;try{args=JSON.parse(call.data.arguments)}catch{continue}
    if(call.data.name.endsWith('__read_law')){
      const r=data.receipt,ref=r?.native_ref;
      if(d.turn===turn&&data.state==='read'&&r?.kind==='law'&&
          args.generation_id===ref?.generation_id&&args.record_id===ref?.record_id&&
          (!args.fragment_id||args.fragment_id===ref?.fragment_id)&&reference==='LAW:'+ref?.citation_id&&typeof ref.quote==='string')
        matches.set(JSON.stringify(r),{action:'law_history',receipt:r,text:ref.quote});
    }else{
      const each=call.data.name.endsWith('__read_knowledge');
      if(each?args.document_id!==data.document_id:args.reference!==reference)continue;
      for(const c of each?(data.chunks||[]):[data]){
        if((d.turn===turn||c.receipt?.project==='*')&&c.receipt?.kind==='kb'&&c.citation===reference&&c.receipt.citation===reference&&typeof c.text==='string')
          matches.set(JSON.stringify([c.receipt,c.text]),{action:'history',receipt:c.receipt,text:c.text});
      }
    }
  }
  if(matches.size!==1)reject('缺少唯一的固定版本读取收据。');
  return matches.values().next().value;
}

// Delivery can precede the final assistant message. Only the latest native turn's visible result
// and its exact tool/call parent establish that the model actually read this receipt.
async function currentRead(query,sessionId,reference,receipt,signal){
  signal?.throwIfAborted();
  const surface=await query.readSurface(sessionId);
  const records=await query.listEvents(sessionId);
  const start=records.findLast(e=>e.type==='turn/start')?.seq;
  if(surface.session?.id!==sessionId||!Number.isSafeInteger(start)||!Number.isSafeInteger(surface.inheritedEventCount)||
      start<surface.inheritedEventCount)reject('当前会话没有可确认的本轮读取。');
  const {target:turnStart}=await query.readEvent({sessionId,seq:start,before:0,after:0},signal);
  const turn=turnStart?.data?.turn;
  if(turnStart?.seq!==start||turnStart.type!=='turn/start'||!Number.isSafeInteger(turn))reject('当前会话的轮次无法确认。');
  const boundary=Math.max(start,surface.events.findLast(e=>e.type==='user/message'&&e.data.source?.kind==='user')?.seq??-1);
  const calls=new Map(),results=[];
  for(const e of surface.events){
    if(e.seq<=boundary||e.type!=='tool/result'||e.data.turn!==turn||!e.sourceEventSeqs?.length)continue;
    const value=unpackKnowledgeResult(e.data.message);
    if(!value||![value.citation_label,value.citation,...(Array.isArray(value.chunks)?value.chunks:[]).map(c=>c.citation)].includes(reference))continue;
    for(const seq of e.sourceEventSeqs){
      if(!Number.isSafeInteger(seq)||seq<=boundary||seq>=e.seq)continue;
      const {target}=await query.readEvent({sessionId,seq,before:0,after:0},signal);
      if(target?.seq===seq&&target.type==='tool/call'&&target.data.turn===e.data.turn&&
          target.data.callId===e.data.message.toolCallId&&names.has(target.data.name)){
        calls.set(seq,target);results.push(e);
      }
    }
  }
  if(!results.length)reject('本轮没有该收据对应的成功读取。');
  const events=[...calls.values(),...results].sort((a,b)=>a.seq-b.seq);
  const saved=uniqueRead(events,sessionId,turn,Infinity,reference,true);
  if(!equal(saved.receipt,receipt))reject('收据与本轮工具读取不一致。');
  return {saved,start,boundary,lastResult:results.at(-1).seq,turn};
}

export async function recheckCurrentRead(query,resolveScope,run,{sessionId,scope,receipt,signal},lawOwner){
  if(typeof sessionId!=='string'||!sessionId||!scope?.project||
      sessionId===CONTENT_SESSION&&(scope.project!==CONTENT_PROJECT||receipt?.kind!=='law')||!Number.isSafeInteger(scope.revision))
    reject('缺少可信的当前会话范围。');
  const {project,revision}=scope;
  const reference=receipt?.kind==='law'?'LAW:'+receipt.native_ref?.citation_id:receipt?.kind==='kb'?receipt.citation:'';
  if(!token.test(reference))reject('固定版本收据的引用编号无效。');
  const checkScope=async()=>{
    signal?.throwIfAborted();
    const binding=await resolveScope(sessionId);
    if(binding?.project!==project||binding.revision!==revision)reject('核验期间案件归属已变化。');
  };
  await checkScope();
  const first=await currentRead(query,sessionId,reference,receipt,signal),{saved}=first;
  const scoped=(action,args)=>run(action,args,project,signal);
  const law=saved.action==='law_history';
  if(law&&lawOwner&&await lawOwner(first.turn)!==project)reject('本轮法条读取的案件归属无法核对。');
  const original=await scoped(saved.action,law?{receipt:saved.receipt}:{receipt:saved.receipt,text:saved.text});
  if(original.text!==saved.text)reject('固定版本原句与原件核验不一致。');
  let evidence;
  if(law){
    if(original.state!=='historical_read'||original.native_ref?.citation_id!==receipt.native_ref.citation_id)
      reject('固定法规版本或定位不一致。');
    evidence={coverage:original.coverage,quality:original.quality,native_ref:original.native_ref,provenance:original.provenance};
  }else{
    // Historical views may retain an archived parse. New delivery also requires today's ACL and the same live chunk.
    const active=await scoped('citation',{reference});
    if(active.citation!==reference||active.text!==saved.text||active.sha256!==original.sha256||
        active.location!==original.location||active.ordinal!==original.ordinal||active.page!==original.page)
      reject('当前资料版本或定位不一致。');
    evidence={document_id:original.document_id,sha256:original.sha256,location:original.location,page:original.page,
      ordinal:original.ordinal,quality:active.receipt?.source_quality??null};
  }
  const last=await currentRead(query,sessionId,reference,saved.receipt,signal);
  if(last.start!==first.start||last.boundary!==first.boundary||last.lastResult!==first.lastResult)reject('核验期间本轮读取记录已变化。');
  if(!law&&await scoped('check_access',{documents:[original.document_id]})!==true)reject('当前资料访问范围已变化。');
  await checkScope();
  signal?.throwIfAborted();
  return {kind:saved.receipt.kind,reference,title:original.title,text:original.text,scope:{project,revision},...evidence};
}

// Use the saved answer and the host's successful tool event. Client JSON cannot supply a receipt or excerpt.
export function savedEvidence(events,sessionId,messageSeq,reference,{sameTurn=false}={}){
  if(!Number.isSafeInteger(messageSeq)||!token.test(reference))reject('历史引用编号或回答位置无效。');
  const local=events.filter(e=>[e.sessionId,e.data?.sessionId].every(s=>s===undefined||s===sessionId));
  const answer=local.find(e=>e.seq===messageSeq&&e.type==='assistant/message'&&e.data.message?.role==='assistant');
  const text=(answer?.data.message?.content||[]).filter(b=>b.type==='text').map(b=>b.text).join('\n');
  const quotes=answerReferences(text).get(reference);
  if(!quotes)reject('该引用不属于已保存回答。');
  const result=uniqueRead(local,sessionId,answer.data.turn,messageSeq,reference,sameTurn);
  const quoteRanges=quotes.map(q=>quoteRange(result.text,q));
  return {...result,quotes,quoteRanges};
}

function quoteRange(text,q){
  let found=-1;
  for(let at=text.indexOf(q);at>=0;at=text.indexOf(q,at+1)){
    const before=text.slice(0,at),after=text.slice(at+q.length);
    if(/^\p{Nd}/u.test(q)&&/(?:\p{Nd}[.,，．]?|[正负+＋−－-]\s*)$/u.test(before))continue;
    if(/\p{Nd}$/u.test(q)&&/^(?:[.,，．]?\p{Nd}|\s*[%％‰‱])/u.test(after))continue;
    if(found>=0)reject('回答引文在已读范围内无法唯一定位。');
    found=at;
  }
  if(found<0)reject('回答引文与已读取的原文不符。');
  // Python uses Unicode code point offsets relative to the read text.
  const start=Array.from(text.slice(0,found)).length;
  return {start,end:start+Array.from(q).length};
}

function checkedQuoteLine(reference,quote){
  const line='「'+quote+'」 '+reference;
  if(!/[<>\x60\[\]*_|~\\\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|(?:LAW|KB):|https?:\/\//iu.test(quote)&&
      answerReferences(line).get(reference)?.[0]===quote)return line;
}

function lawParagraph(visible,item,source,quote){
  const date=source.quality?.context?.conduct_date;
  if(!date)return {};
  const lineStart=visible.lastIndexOf('\n',item.at-1)+1,nextBreak=visible.indexOf('\n',item.at);
  const lineEnd=nextBreak<0?visible.length:nextBreak;
  let start=lineStart;
  while(start>0){
    const prior=visible.lastIndexOf('\n',start-2)+1;
    if(!visible.slice(prior,start-1).trim())break;
    start=prior;
  }
  let lead=visible.slice(start,item.at);
  // A preceding reference or table cell does not lend its date or reasoning to this citation.
  lead=lead.split(/(?:LAW|KB):[a-zA-Z0-9:_-]+|\|/u).at(-1);
  const tail=lead.trimEnd().replace(/[。，.]$/u,''),canonical='「'+quote+'」';
  const plainLine=tail.endsWith(canonical);
  const narrative=(plainLine?tail.slice(0,-canonical.length):lead)
    .replace(/「[^」]*」|“[^”]*”|"[^"]*"/gu,' ').trim();
  const next=visible.slice(item.at+item.reference.length,lineEnd).split('|',1)[0];
  const suffix=/(?:KB|LAW):/u.test(next)?'':next.replace(/「[^」]*」|“[^”]*”|"[^"]*"/gu,' ');
  function conductDates(prose){
    const dates=[];
    for(const match of prose.matchAll(/(\d{4})(?:-|年)(\d{1,2})(?:-|月)(\d{1,2})日?/gu)){
      const left=prose.slice(0,match.index),right=prose.slice(match.index+match[0].length);
      if(/(?:查询|检索|公布|发布|施行|生效|截止)(?:日期|时间|日)\s*[:：为是]?\s*$/u.test(left))continue;
      if(!/(?:行为(?:日(?:期)?|时间|时点)|行为发生(?:日|时间)?(?:在|于)?)\s*[:：为是]?\s*$/u.test(left)&&
          !/^\s*(?:的\s*)?(?:行为(?:日|发生时间)|发生的行为|案(?:件)?(?=\s*[:：，。]|$))/u.test(right))continue;
      dates.push([match[1],match[2].padStart(2,'0'),match[3].padStart(2,'0')].join('-'));
    }
    return dates;
  }
  let stated=conductDates((narrative+'\n'+suffix).replace(/\*\*|__/gu,''));
  if(!stated.length&&visible.slice(lineStart,item.at).includes('|')){
    const row=visible.slice(lineStart,lineEnd);
    const cells=row.trim().replace(/^\||\|$/gu,'').split('|').map(cell=>cell.trim());
    // Only a simple role/date cell paired with the sole citation can label its neighbor.
    // A date in this citation's own cell takes precedence; never borrow a table header or third cell.
    if(cells.length===2&&!row.includes('\\|')&&(row.match(/(?:LAW|KB):/gu)||[]).length===1){
      const label=cells.find(cell=>!cell.includes(item.reference))?.replace(/\*\*|__/gu,'')??'';
      if(/^(?:行为(?:日期?|时间|时点)\s*[:：为是]?\s*)?[\d年月日-]+\s*(?:的?\s*(?:行为日期?|案))?$/u.test(label))stated=conductDates(label);
    }
  }
  if(stated.some(value=>value!==date))return {wrongDate:true};
  if(!plainLine||!narrative)return {};
  const dateObservation=source.quality?.time_check==='conduct_before_amendment'?'行为日在修正案施行前':
    source.quality?.time_check==='conduct_on_or_after_amendment'?'行为日在修正案施行日或之后':'';
  // A dated heading can put the timing and a legal conclusion on the same line.
  // Recheck only its calendar comparison, without carrying the conclusion forward.
  const row=/^(?:[-*]\s+)?(\d{4}-\d{2}-\d{2})\s*(?:｜\s*|[：:]\s*(?:此次|本次)?读取时点)(?:(?:处于?|在)(?:修正案)?)?施行(日或之后|日之前|日之后|日前|日后|前|后)(?=[，。；：\s]|$)/u.exec(
    narrative.replace(/\*\*|__/gu,'').replace(/(?<=\d)[‐‑](?=\d)/gu,'-'));
  if(row&&!narrative.includes('\n')&&!visible.slice(lineStart,item.at).includes('|')){
    if(row[1]!==date)return {wrongDate:true};
    const ruleDates=new Set((source.quality?.relations??[]).filter(r=>r.relation==='amends').map(r=>r.effective_from));
    const [effective]=ruleDates;
    if(ruleDates.size===1&&typeof effective==='string'&&/^\d{4}-\d{2}-\d{2}$/u.test(effective)){
      const before=row[2].endsWith('前'),inclusive=row[2]==='日或之后';
      const fits=before?date<effective:inclusive?date>=effective:date>effective;
      if(fits&&source.quality.time_check===(before?'conduct_before_amendment':'conduct_on_or_after_amendment'))
        return {lead:'本次读取使用的行为日为 '+date+'。'+dateObservation+'。'};
    }
  }
  if(dateObservation&&narrative.split('\n').some(line=>line.trim().startsWith(dateObservation+'，工具回执')||
      line.trim()===dateObservation+'。'))
    return {lead:'本次读取使用的行为日为 '+date+'。'+dateObservation+'。'};
  if(tail!==narrative+canonical||/[|\n]/u.test(narrative))return {};
  if(/^(?:(?:该|本)?修正案|本法)通过于$/u.test(narrative)&&
      (!narrative.includes('修正案')||source.title?.includes('修正案'))&&
      /^[（(]\d{4}年\d{1,2}月\d{1,2}日[^（）()「」]{1,80}通过[）)]$/u.test(quote))
    return {lead:narrative,punctuation:lead.trimEnd().endsWith('。')?'。':''};
  // Only retain this narrow, evidenced attribution and an open identity question. Free-form
  // reasoning, a second conclusion and an adjacent paragraph never inherit the quote.
  const clauses=narrative.split(/[，,。；;？?]/u).map(s=>s.trim()).filter(Boolean);
  if(clauses[0]?.replace(/\s/g,'')===date+'的行为日')clauses.shift();
  if(clauses.length!==2)return {};
  const attribution=/^(?:现有|本次所读|所读|该)?(旧条(?:文)?|条文|条款)(?:列出|列明|列举|载明)(?:了)?(?:经营|相关|适用)?(?:主体|人员|职务)(?:范围)?$/u.exec(clauses[0]);
  if(!attribution||attribution[1].startsWith('旧')&&!source.quality?.flags?.includes('older_wording_incomplete_for_current_rule'))return {};
  const roles='(?:董事|监事|经理|高级管理人员|法定代表人|主要负责人)';
  const subject=new RegExp('^(?:(?:国有|民营|其他)?(?:公司|企业)|事业单位)(?:、(?:公司|企业|事业单位))*的'+
    roles+'(?:[、和与]'+roles+')+[，,]?(?:利用职务便利|从事经营|经营)','u');
  const at=source.text.indexOf(quote),prefix=source.text.slice(0,at).split(/[。！？；\n]/u).at(-1);
  if(at<0||!/^\s*(?:第[〇零一二三四五六七八九十百千万\d]+条(?:之[一二三四五六七八九十\d]+)?)?\s*$/u.test(prefix)||
      !subject.test(quote))return {};
  if(/^(?:本案(?:行为人|当事人|人员)?)?是否(?:符合|属于)(?:这些|上述|相应|所列)(?:身份|主体|人员|条件)(?:范围)?(?:仍待|尚待|有待|需要)(?:查明|核对|核实)$/u.test(clauses[1]))
    return {lead:narrative};
  return {};
}

function legalReviewTopics(visible){
  const topics=new Set();
  for(const line of visible.split('\n')){
    const subject=line.replace(/\*\*/g,'').match(/^\s*(?:(?:\d+[.、)]|[-*])\s*)?([^。；;!?！？|\n]{1,64}?)(?:仍|尚|均)?(?:未知|待核(?:实|对)?|未认定)(?:[。，,；;\s]|$)/u)?.[1];
    if(!subject)continue;
    // Emit neutral questions only, never the author's answer, its tables or a qualifying tail.
    if(/主体(?:性质|身份)|身份|职务/u.test(subject))topics.add('当事人的身份、单位性质与职务');
    if(/数额.{0,12}标准/u.test(subject))topics.add('金额及相应标准');
    if(/要件/u.test(subject))topics.add('事实是否满足条文所列要件');
    if(/程序(?:状态|阶段)|追诉时效/u.test(subject))topics.add('程序阶段与时效');
    if(/(?:各案|案件).{0,8}关联/u.test(subject))topics.add('不同行为之间的关系');
  }
  return [...topics];
}

// Normal new delivery only. A missing/short ID cannot select a receipt, even when its prefix is unique.
export async function guardCitedAnswer({text,sessionId,scope,reads,signal,onlyVerifiedQuotes=false,requestIssues=[],independentQuotes=[],describeSource},recheck){
  const original=new Map(),caseMaterials=new Map(),matched=[],missing=[...requestIssues];
  const visible=layout.visibleText(text),leads=new Map(),dateEvidence=[],restored=[];
  async function originalText(reference){
    const receipt=reads?.get(reference)?.receipt;
    if(!original.has(reference)){
      let source;
      if(receipt&&scope?.project&&Number.isSafeInteger(scope.revision)){
        try{source=await recheck({sessionId,scope,receipt,signal});}
        catch{signal?.throwIfAborted();}
      }
      const allowed=source?.reference===reference&&source.kind===receipt?.kind&&typeof source.text==='string'&&
        source.scope?.project===scope?.project&&source.scope?.revision===scope?.revision;
      original.set(reference,allowed?source:null);
      if(allowed&&source.kind==='kb'&&receipt.project===scope.project&&
          !source.quality?.allowed_use&&!receipt.source_quality?.allowed_use&&
          !/样稿|草案|模板|旧档|历史|另案|他案|其他项目/u.test((receipt.category||'')+' '+(source.title||'')))
        caseMaterials.set(reference,source.text);
    }
    return original.get(reference)?.text??null;
  }
  for(const item of layout.explicitReferences(text,true)){
    const {reference,quotes}=item;
    if(!reference)continue;
    signal?.throwIfAborted();
    if(matched.length+missing.length+restored.length>=64){missing.push({code:'limit',reason:'引用超过本次核对上限。'});break;}
    if(!token.test(reference)){missing.push({code:'incomplete_id',reason:'引用编号不完整或格式无效，无法核对来源。'});continue;}
    if(!quotes.length){missing.push({code:'quote_missing',reason:'引用旁缺少可定位的原句。'});continue;}
    const source=await originalText(reference);
    if(source===null){missing.push({code:'read_unavailable',reason:'本轮的唯一收据、当前访问范围或对应原件未通过复核。'});continue;}
    for(const quote of quotes){
      const law=original.get(reference)?.kind==='law';
      const paragraph=law?lawParagraph(visible,item,original.get(reference),quote):{};
      if(paragraph.wrongDate)missing.push({code:'conduct_date_mismatch',reason:'引文旁的行为日与这份固定收据实际使用的行为日不符。'});
      try{
        const match={reference,quote,range:quoteRange(source,quote)};
        if(paragraph.wrongDate)dateEvidence.push(match);
        else{
          matched.push(match);
          if(paragraph.lead)leads.set(match,paragraph);
        }
      }catch(error){
        missing.push({code:'quote_mismatch',reason:error.message});
        if(law&&!paragraph.wrongDate&&!onlyVerifiedQuotes){
          const lines=restoredLawLines(original.get(reference),quote);
          if(!lines.length||restored.length+matched.length+lines.length>64)continue;
          try{
            const segments=lines.map(q=>{
              if(!checkedQuoteLine(reference,q))reject('还原的原件无法安全展示。');
              return {reference,quote:q,range:quoteRange(source,q)};
            });
            restored.push(...segments);
          }catch{ /* A partial or ambiguous reconstruction cannot replace a failed quotation. */ }
        }
      }
    }
  }
  signal?.throwIfAborted();
  const independent=[];
  for(const excerpt of independentQuotes){
    const source=await originalText(excerpt.reference);
    if(source&&caseMaterials.has(excerpt.reference)){
      try{independent.push({...excerpt,range:quoteRange(source,excerpt.quote)});}
      catch{ /* Only an independently rechecked, uniquely located original can test a factual assertion. */ }
    }
  }
  signal?.throwIfAborted();
  const privateReads=Array.from(reads||[]).filter(([,entry])=>entry?.receipt?.kind==='kb'&&entry.receipt.project===scope?.project);
  const statements=privateReads.length?receiptStatements(text):[];
  const reviewLines=new Set();
  let factReview=false,unlocated=false;
  if(statements.length){
    // The model's choice of citation does not limit which current-case facts can contradict it.
    // A checked read gets no answer citation of its own here.
    for(const [reference] of privateReads){
      signal?.throwIfAborted();
      if(!original.has(reference))await originalText(reference);
    }
    for(const {sources,...issue} of receiptFactIssues(statements,caseMaterials)){
      factReview=true;
      missing.push(issue);
      for(const {reference,quote} of sources){
        const source=caseMaterials.get(reference);
        const line=quote&&checkedQuoteLine(reference,quote);
        if(!line){unlocated=true;continue;}
        let range;
        try{range=quoteRange(source,quote);}
        catch{unlocated=true;continue;}
        if([...matched,...independent].some(m=>m.reference===reference&&m.range.start<=range.start&&m.range.end>=range.end&&
            checkedQuoteLine(reference,m.quote)))continue;
        if(reviewLines.has(line))continue;
        if(matched.length+independent.length+reviewLines.size>=64){
          missing.push({code:'limit',reason:'其余复核原句超过本次引用展示上限。'});break;
        }
        reviewLines.add(line);
      }
    }
    if(unlocated)missing.push({code:'receipt_fact_location',reason:'部分撤回依据无法在已读原件中唯一定位并安全展示，请人工核对。'});
  }
  if(!missing.length&&(!onlyVerifiedQuotes||!matched.length))return {replacement:null,matched,missing};
  const lines=new Set(),localProse=[],paragraphs=[],displayed=[];
  const relationLines=new Set(),relations=[];
  if(!onlyVerifiedQuotes&&!factReview){
    const candidates=[...matched,...restored].filter(m=>checkedQuoteLine(m.reference,m.quote));
    const restoredSet=new Set(restored);
    for(const amendment of citedAmendments(candidates,original)){
      relations.push('**《'+amendment.title+'》的修正关系**',amendment.description);
      for(const {position,quotes} of amendment.provisions){
        if(quotes.some(q=>restoredSet.has(q)))relations.push(position+'的模型引文合并了段落和引号。以下按同一编号从固定原件逐段核回。');
        for(const {reference,quote} of quotes){
          const line=checkedQuoteLine(reference,quote);
          if(relationLines.has(line))continue;
          relations.push(position+'的原件写明'+line);
          relationLines.add(line);
        }
      }
    }
  }
  for(const match of matched){
    const {reference,quote}=match;
    const line=checkedQuoteLine(reference,quote);
    if(line){
      if(!lines.has(line)){
        displayed.push(match);
        if(relationLines.has(line)){lines.add(line);continue;}
        const source=original.get(reference),local=source?.kind==='law'&&missing.length&&!onlyVerifiedQuotes&&!factReview;
        const paragraph=local&&leads.get(match),heading=local&&describeSource?.(source);
        if(paragraph){
          const sentence=paragraph.lead+'「'+quote+'」'+(paragraph.punctuation||'')+(paragraph.punctuation?'':' ')+reference;
          if(answerReferences(sentence).get(reference)?.[0]===quote)localProse.push(sentence);
          else paragraphs.push([heading,line].filter(Boolean).join('\n\n'));
        }else paragraphs.push([heading,line].filter(Boolean).join('\n\n'));
      }
      lines.add(line);
    }
    else missing.push({code:'quote_display',reason:'引句无法在依据视图中完整、无歧义地呈现。'});
  }
  const sections=localProse.length?['**可独立核对的说明**',...localProse]:[];
  sections.push(...relations);
  if(paragraphs.length)sections.push('**已核对的原句**',...paragraphs);
  if(!lines.size&&!independent.length&&!factReview&&!dateEvidence.length&&!restored.length)sections.push('当前回答没有可展示的已核原句。');
  if(missing.length)sections.push('**缺失或未通过核对的依据**',[...new Set(missing.map(issue=>'- '+issue.reason))].join('\n'),
    '请补读相应原文后再判断所述结论及其适用条件。');
  if(reviewLines.size)sections.push('**本轮独立核验的撤回依据**',...reviewLines);
  if(dateEvidence.length){
    sections.push('**本轮独立核验的读取记录**','以下原句仅按收据中的行为日列出，原答对另一日期的归属未通过核对。');
    for(const match of dateEvidence){
      const line=checkedQuoteLine(match.reference,match.quote),source=original.get(match.reference);
      if(line&&!lines.has(line)){
        sections.push([describeSource?.(source)||'读取使用的行为日 '+source.quality.context.conduct_date,line].join('\n\n'));lines.add(line);
      }
    }
  }
  const separate=restored.filter(r=>!relationLines.has(checkedQuoteLine(r.reference,r.quote)));
  if(separate.length){
    sections.push('**按原件分段核回的引文**','模型合并了原件的段落和引号。以下保留原件分段；原答中的拼接引句未通过逐字核对。');
    for(const [reference,source] of original){
      const passages=separate.filter(r=>r.reference===reference).map(r=>checkedQuoteLine(reference,r.quote));
      if(passages.length)sections.push([describeSource?.(source),...new Set(passages)].filter(Boolean).join('\n\n'));
    }
  }
  if(!onlyVerifiedQuotes&&!factReview&&missing.length&&displayed.some(match=>original.get(match.reference)?.kind==='law')){
    const topics=legalReviewTopics(visible);
    sections.push('**个案适用待核**',...(topics.length?['原答中仍待核对的事项包括'+topics.join('、')+'。']:[]),
      '对具体行为适用哪个版本及能否作出实体判断，仍需核对事实、完整条文及其效力。');
  }
  return {replacement:sections.join('\n\n'),matched:displayed,missing,restored,...dateEvidence.length&&{dateMismatch:true},
    ...factReview&&{factReview:true}};
}
