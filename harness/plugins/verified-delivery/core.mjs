import {readFile,realpath} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {basename,isAbsolute,relative,resolve,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {paymentConflicts,reviewReadNarration} from './contract-payment.mjs';
import {asksToCheckOriginal,wholeContract} from './read-mode.mjs';
import {hasBlankAcceptance} from './contract-form-observation.mjs';
import {correctLawCallCounts,knowledgeDeliveryTurn,lawRecordHeader,unrefreshedLawAnswer,omittedDateInventory,reportsSearchContradiction,resolveExcerptRequests,sourceHeading,
 finalKnowledgeNotice,pendingConductIssues,pendingProvisionNotes,preparationChecklist,stoppedKnowledgeAnswer,templateGap} from './knowledge-summary.mjs';
import {lawAuditNotes} from '../../desktop/integration/knowledge-budget.mjs';
import {reviewConsultation} from '../../desktop/integration/consultation.mjs';
import {stageQuestion,paymentQuestion} from '../../desktop/integration/template-selection.mjs';
import {guardCitedAnswer} from '../knowledge/history.mjs';

const local=createRequire(new URL('../../package.json',import.meta.url));
const dsh=createRequire(realpathSync(local.resolve('@deepseek-ai/dsh/package.json')));
const base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'));
const {BlockAssembler,isAgentLoopRequest}=await import(pathToFileURL(base.resolve('@deepseek-ai/dsh-llm')).href);
export {isAgentLoopRequest};

const protectedNames=new Set(['build_source_bound_litigation','assess_employment_termination','assess_employment_terms','save_source_bound_register','generate_litigation_document','save_employment_review']);
const hash=value=>createHash('sha256').update(value).digest('hex');
const failure='未能确认本轮保存成果与当前文档一致。请回读当前案件记录和文件后重试；本次不交付未经核对的模型解释。';
const scopeChanged='当前会话的案件访问范围已变化，请回到所属案件重新读取资料。';
const prefix='mcp__qx_legal__';
const deliveryKey=({name,args})=>JSON.stringify([args.case_id,name,
 name==='save_source_bound_register'?args.domain||'':['build_source_bound_litigation','generate_litigation_document'].includes(name)?args.document_type||'':name==='assess_employment_terms'?args.review_stage||'':name==='save_employment_review'?args.stage||'':'']);
function missingRouting(name,args){
 const field=['build_source_bound_litigation','generate_litigation_document'].includes(name)?'document_type':
  name==='save_source_bound_register'?'domain':name==='assess_employment_terms'?'review_stage':name==='save_employment_review'?'stage':null;
 return typeof args.case_id!=='string'||!args.case_id.trim()||Boolean(field&&(typeof args[field]!=='string'||!args[field].trim()));
}
function unpack(message){
 if(message.isError)return null;
 try{
  let value=JSON.parse(message.content.filter(b=>b.type==='text').map(b=>b.text).join('\n'));
  for(let i=0;i<3;i++){
   if(value?.isError)return null;
   if(value?.structuredContent){value=value.structuredContent;continue;}
   if(Array.isArray(value?.content)){value=JSON.parse(value.content.filter(b=>b.type==='text').map(b=>b.text).join('\n'));continue;}
   return value;
  }
  return value;
 }catch{return null;}
}
// The extraction tool aligns quotes, not claims. Only pass the literal slice from an issued review read.
function rememberGroundedQuotes(quotes,args,receipt,reads){
 if(receipt?.case_id!==args.case_id||!Array.isArray(receipt?.extractions)||!Number.isSafeInteger(args.chunk))return;
 const {case_id,path,source_sha256:sha256,chunk}=args,version=receipt.material_version;
 for(const read of reads){
  if(!read.readArgs.contract_review||read.historical_snapshot||read.case_id!==case_id||read.path!==path||
     read.sha256!==sha256||read.material_version!==version||args.revision_mode&&args.revision_mode!==read.revision_mode)continue;
  const piece=Array.isArray(read.chunks)&&read.chunks.find(c=>c?.ordinal===chunk&&c.read_id&&c.location&&typeof c.text==='string');
  if(!piece)continue;
  const characters=Array.from(piece.text);
  for(const r of receipt.extractions){
   if(r?.status!=='matched'||r.path!==path||r.sha256!==sha256||r.version!==version||r.chunk!==chunk||
      r.revision_mode!==read.revision_mode||piece.location!==r.location||typeof r.label!=='string'||!r.label||
      !Number.isSafeInteger(r.start)||!Number.isSafeInteger(r.end)||r.start<0||r.start>=r.end||r.end>characters.length||
      characters.slice(r.start,r.end).join('')!==r.quote)continue;
   const source={path,sha256,version,...(read.revision_mode&&{revision_mode:read.revision_mode})};
   const record={group:r.label,quote:r.quote,chunk,start:r.start,end:r.end,location:r.location,source,case_id};
   quotes.set(JSON.stringify([case_id,source,chunk,r.start,r.end,r.label]),record);
  }
 }
}
export function deliveriesInTurn(messages){
 const start=messages.findLastIndex(m=>m.role==='user'&&(!m.source||m.source.kind==='user'));
 if(start<0)return null;
 const calls=new Map(),results=new Map(),exports=[],originalNotes=[],writtenNotes=[],paymentReads=[],groundedQuotes=new Map();
 let contractMethod=false;
 for(const message of messages.slice(start+1)){
  if(message.role==='assistant')for(const block of message.content||[]){
   if(block.type!=='tool-call')continue;
   if(block.name==='skill'){
    try{contractMethod ||= JSON.parse(block.arguments).name==='qx-contract-review';}catch{}
   }
   if(!block.name.startsWith(prefix))continue;
   let args,malformed=false;try{args=JSON.parse(block.arguments);if(!args||typeof args!=='object'||Array.isArray(args))throw Error('invalid object');}catch{args={};malformed=true;}
   const name=block.name.slice(prefix.length),invalidRouting=protectedNames.has(name)&&missingRouting(name,args);
   const key=malformed||invalidRouting?'invalid:'+block.id:deliveryKey({name,args});
   const call={name,args,key,malformed,invalidRouting};calls.set(block.id,call);
   if(protectedNames.has(name))results.set(key,{call,value:null});
  }
  if(message.role!=='tool')continue;
  const call=calls.get(message.toolCallId);
  if(!call)continue;
  const value=unpack(message);
  const fromTool=message.source?.kind==='tool'&&message.source.callId===message.toolCallId;
  if(call.name==='read_case_material'&&value&&(value.payment_review?.terms?.length||
     Array.isArray(value.chunks)&&Number.isSafeInteger(value.total_chunks)&&typeof value.sha256==='string')&&
     value.case_id===call.args.case_id&&value.path===call.args.path&&
     fromTool)paymentReads.push({...value,readArgs:call.args});
  if(call.name==='ground_case_extractions'&&fromTool)rememberGroundedQuotes(groundedQuotes,call.args,value,paymentReads);
  // Only an explicit failure with unusable routing is isolated. Real save or
  // source failures still invalidate that scoped result until a valid retry.
  if(protectedNames.has(call.name))results.set(call.key,{call,value,malformedFailure:(call.malformed||call.invalidRouting)&&message.isError===true});
  if(call.name==='export_case')exports.push({call,value});
  if(call.name==='read_case_note'&&value?.case_id===call.args.case_id)originalNotes.push(value);
  if(call.name==='get_case'&&value?.case?.id===call.args.case_id&&Array.isArray(value.notes))originalNotes.push(...value.notes);
  if(call.name==='record_case_note'&&value?.id&&value.case_id===call.args.case_id)writtenNotes.push({...call.args,id:value.id});
 }
 const userText=messages[start].content.filter(b=>b.type==='text').map(b=>b.text).join('\n');
 const checkedOriginal=asksToCheckOriginal(userText)&&paymentReads.some(r=>r.readArgs.contract_review===true&&!r.historical_snapshot&&
  (r.pdf_selection_review?.marks?.length||hasBlankAcceptance(r)));
 const review=contractMethod||checkedOriginal||wholeContract(userText)||(/合同|协议|预付款|价款/u.test(userText)&&/审查|审核|审阅|冲突|矛盾|一致/u.test(userText));
 return results.size||(review&&paymentReads.length)?{results:[...results.values()],exports,originalNotes,writtenNotes,userText,
  paymentReads:review?paymentReads:[],groundedQuotes:review?[...groundedQuotes.values()]:[]}:null;
}
function asksForReviewNote(text){
 const subject=/(?:内部(?:来源)?核对稿|内部稿|文稿)(?:的)?(?:摘要|要点|总结|小结|分析)/u;
 const save=/(?:保存|存为|存成|存入|记为|记入|另存|添加|写入)[^。；！？\n]{0,12}(?:笔记|备忘录)/u;
 return text.replace(/[，：:]\s*内容(?:是|为)/gu,'').split(/[，,。；！？：:\n]/u).some(part=>subject.test(part)&&save.test(part)&&
  !/(?:不要|不用|不必|无需|不需|别|禁止|不再)[^，。；！？\n]{0,24}(?:保存|另存|存为|存成|存入|记为|记入|添加|写入)/u.test(part));
}
function repeatedDraft(block,state){
 if(block?.type!=='tool-call'||block.name!==prefix+'record_case_note')return false;
 let note;try{note=JSON.parse(block.arguments);}catch{return false;}
 if(!['internal_note','legal_research_issue_memo'].includes(note?.kind)||typeof note.content!=='string'||!note.content.trim())return false;
 if(state.userText.includes(note.content)||state.originalNotes.some(n=>n.case_id===note.case_id&&n.content===note.content))return false;
 const candidates=state.results.filter(({call,value})=>{
  const receipt=value?.delivery;
  if(call.name!=='build_source_bound_litigation'||value?.legal_review?.authority_scope!=='case_materials_only'||
     receipt?.case_id!==note.case_id||!receipt.documents?.length||!value.case_material_analysis)return false;
  if(value.source_contexts?.some(s=>s.text?.includes(note.content)))return false;
  if(note.content.includes(value.case_material_analysis))return true;
  const citesSameSources=Array.isArray(note.citations)&&note.citations.length>0&&note.citations.every(c=>
   receipt.sources.some(s=>s.path===c.path&&(!c.sha256||s.sha256===c.sha256)));
  // Require a reference to the saved draft itself. Sharing a case or sources alone is common for independent notes.
  const identifiesFile=receipt.documents.some(d=>note.content.includes(basename(d.path)));
  const identifiesReview=/(?:内部(?:来源)?核对稿|内部稿|文稿)(?:的)?(?:要点|摘要|总结|小结|归档)/u.test(note.content);
  return identifiesReview&&(identifiesFile||citesSameSources);
 });
 return candidates.length===1?{note,receipt:candidates[0]}:null;
}
async function safeFile(root,path){
 if(typeof path!=='string'||path.includes('\0'))throw Error('invalid path');
 const full=await realpath(isAbsolute(path)?path:resolve(root,path));
 const rel=relative(root,full);
 if(!rel||rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel))throw Error('outside workspace');
 return full;
}
async function checkFile(root,file){
 if(!/^[a-f0-9]{64}$/.test(file?.sha256||''))throw Error('missing digest');
 const path=await safeFile(root,file.path);
 if(hash(await readFile(path))!==file.sha256)throw Error('file changed');
 return path;
}
export async function recheckMaterialVersions(workspace,project,reads){
 const root=await realpath(workspace),db=new DatabaseSync(await safeFile(root,'.qx-materials/index.sqlite'),{readOnly:true});
 try{
  const link=db.prepare('SELECT sha256,version FROM legal_material_links WHERE case_id=? AND path=? ORDER BY version DESC LIMIT 1');
  const receipt=reads.some(r=>r?.chunks?.length)&&db.prepare(`SELECT r.text FROM legal_read_sources r JOIN legal_material_links l USING(link_id)
    WHERE l.case_id=? AND l.path=? AND l.sha256=? AND l.version=? AND r.read_id=? AND r.ordinal=?
    AND r.page IS ? AND r.location=? AND r.revision_mode IS ?`);
  const seen=new Set();
  for(const read of reads){
   if(read?.case_id!==project)throw Error('Material outside case');
   for(const c of read.chunks||[]){
    const recorded=receipt.get(project,read.path,read.sha256,read.material_version,c.read_id,c.ordinal,
      c.page??null,c.location,read.revision_mode??null);
    if(!recorded||recorded.text!==c.text)throw Error('Material read receipt changed');
   }
   if(seen.has(read.path+':'+read.sha256+':'+read.material_version))continue;
   const row=link.get(project,read.path);
   if(!row||row.sha256!==read.sha256||row.version!==read.material_version)throw Error('Stale material read');
   await checkFile(root,read);
   seen.add(read.path+':'+read.sha256+':'+read.material_version);
  }
 }finally{db.close();}
}
export async function canonicalDelivery(state,workspace){
 let db;
 try{
  const root=await realpath(workspace);
  db=new DatabaseSync(await safeFile(root,'.qx-materials/index.sqlite'),{readOnly:true});
  const sections=[];let malformedFailures=0;
  for(const {call,value,malformedFailure} of state.results){
   if(malformedFailure){malformedFailures++;continue;}
   const d=value?.delivery;
   if(value?.recorded===false||value?.saved===false||!d||d.version!==1||d.case_id!==call.args.case_id||
      typeof d.summary!=='string'||!d.summary.trim()||d.summary.length>200000||
      !Array.isArray(d.notes)||!Array.isArray(d.sources)||!Array.isArray(d.documents))throw Error('invalid receipt');
   if(!db.prepare('SELECT 1 FROM legal_cases WHERE id=?').get(d.case_id))throw Error('unknown case');
   for(const n of d.notes){
    const row=db.prepare('SELECT content FROM legal_notes WHERE case_id=? AND id=?').get(d.case_id,n.id);
    if(!row||hash(row.content)!==n.sha256||db.prepare('SELECT 1 FROM legal_notes WHERE case_id=? AND supersedes=?').get(d.case_id,n.id))throw Error('record changed');
   }
   for(const s of d.sources){
    const row=db.prepare('SELECT sha256 FROM legal_material_links WHERE case_id=? AND path=? ORDER BY version DESC LIMIT 1').get(d.case_id,s.path);
    if(!row||row.sha256!==s.sha256)throw Error('source relinked');
    await checkFile(root,s);
   }
   const docs=[...d.documents];
   const lastExport=d.notes.length?state.exports.findLast(({call:c})=>c.args.case_id===d.case_id&&
    (!Array.isArray(c.args.note_ids)||d.notes.some(n=>c.args.note_ids.includes(n.id)))):undefined;
   if(lastExport&&!lastExport.value)throw Error('last export failed');
   // A combined export may contain other current protected records, never unchecked additions.
   const allowed=state.results.filter(r=>r.value?.delivery?.case_id===d.case_id).flatMap(r=>r.value.delivery.notes||[]);
   const v=lastExport?.value;
   const last=v?.case_id===d.case_id&&v.audience==='internal'&&Array.isArray(v.note_versions)&&
    v.note_versions.length>0&&new Set(v.note_versions.map(n=>n.id)).size===v.note_versions.length&&
    v.note_versions.every(n=>allowed.some(x=>x.id===n.id&&x.sha256===n.sha256))&&
    d.notes.every(n=>v.note_versions.some(x=>x.id===n.id&&x.sha256===n.sha256))?lastExport:undefined;
   if(last)docs.push({...last.value,label:'已保存记录的 Word'});
   const links=[];
   for(const doc of docs){
    const path=await checkFile(root,doc);
    if(!path.toLowerCase().endsWith('.docx'))throw Error('unexpected artifact');
    const label=doc.label==='内部核对稿（勿外发）'?doc.label:doc.label==='已保存记录的 Word'?doc.label:'文稿';
    if(call.name==='generate_document_from_template'){
     const target=relative(root,path).split(sep).join('/').replaceAll('%','%25').replaceAll('#','%23').replaceAll('>','%3E');
     links.push(`[${plain(basename(path))}](<${target}>)`);
    }else links.push(`[${label}](<${encodeURI(path.replaceAll('\\','/')).replaceAll('#','%23').replaceAll('?','%3F').replaceAll('>','%3E')}>)`);
   }
   let noteStatus='';
   if(call.name==='build_source_bound_litigation'&&value.case_material_analysis){
    const wantsReview=asksForReviewNote(state.userText||'');
    let hasReview=false;
    for(const n of state.writtenNotes||[]){
     const review=wantsReview&&n.content===value.case_material_analysis;
     if(n.case_id!==d.case_id||!n.content||(!review&&!state.userText.includes(n.content)))continue;
     const row=db.prepare('SELECT content FROM legal_notes WHERE case_id=? AND id=? AND NOT EXISTS (SELECT 1 FROM legal_notes newer WHERE newer.case_id=? AND newer.supersedes=?)').get(d.case_id,n.id,d.case_id,n.id);
     if(row?.content!==n.content)continue;
     hasReview ||= review;
     noteStatus+='\n\n已保存并回读'+(review?'本稿分析笔记':'原文笔记')+'（案件笔记 ID '+n.id+'）。';
    }
    if(wantsReview&&!hasReview)noteStatus+='\n\n本轮尚未核实已单独保存内部稿摘要笔记。';
   }
   sections.push(d.summary+noteStatus+'\n\n'+(links.length?links.join('\n\n'):'尚无本轮匹配的 Word 文件；已保存记录可在本案工作区查看。'));
  }
  if(!sections.length)throw Error('no verified receipts');
  const warning=malformedFailures?`另有${malformedFailures}次参数格式错误的调用未执行；下列仅交付实际成功保存并通过校验的成果，不代表失败调用的请求已经完成。\n\n`:'';
  if(state.results.length===1&&state.results[0].call.name==='generate_document_from_template')return sections[0];
  return warning+'以下说明由已保存成果生成；具体审查内容见对应文档。\n\n'+sections.join('\n\n');
 }catch{return failure;}finally{db?.close();}
}
function* textChunks(text,index=0){
 yield {type:'block-start',index,blockType:'text'};
 yield {type:'text-delta',index,text};
 yield {type:'block-end',index,block:{type:'text',text}};
}
async function* protectedStream(state,options,next,workspace){
 if(!state?.results.length){yield* next();return;}
 // Buffer before any visible text or replay metadata reaches the session log.
 const chunks=[];let bytes=0;
 for await(const chunk of next()){
  options.signal?.throwIfAborted();bytes+=Buffer.byteLength(JSON.stringify(chunk));
  if(bytes>4*1024*1024)throw Error('受约束交付超过处理上限，未展示未核对解释。');
  chunks.push(chunk);
 }
 options.signal?.throwIfAborted();
 const finish=chunks.findLast(c=>c.type==='finish');
 if(!finish)throw Error('受约束交付未完整结束。');
 if(['error','aborted','max-tokens'].includes(finish.reason.kind)){
  for(const c of chunks)if(c.type==='usage')yield c;
  yield {type:'finish',reason:finish.reason};return;
 }
 const omitted=new Set(),replacements=new Map();
 for(const chunk of chunks){
  if(chunk.type!=='block-end')continue;
  const match=repeatedDraft(chunk.block,state);
  if(!match)continue;
  const {note,receipt}=match;
  const documentsSupport=note.citations==null||Array.isArray(note.citations)&&note.citations.every(c=>
   c&&receipt.value.source_contexts?.some(s=>s.path===c.path&&(!c.sha256||s.sha256===c.sha256)&&
    (c.chunk==null||c.chunk===s.chunk)&&typeof c.quote==='string'&&c.quote.trim()&&s.text.includes(c.quote))&&
   (!(c.link_id||c.version!=null)||receipt.value.sources?.some(s=>s.path===c.path&&(!c.link_id||s.link_id===c.link_id)&&(c.version==null||s.version===c.version))));
  if(!note.supersedes&&documentsSupport&&asksForReviewNote(state.userText)&&await canonicalDelivery({results:[receipt],exports:[]},workspace)!==failure){
   replacements.set(chunk.index,{...chunk.block,arguments:JSON.stringify({...note,content:receipt.value.case_material_analysis})});
  }else omitted.add(chunk.index);
 }
 const hasTools=chunks.some(c=>!omitted.has(c.index)&&(c.type==='tool-call-delta'||c.block?.type==='tool-call'));
 if(hasTools){
  const textIndexes=new Set(chunks.filter(c=>c.type==='text-delta'||c.blockType==='text'||c.block?.type==='text').map(c=>c.index));
  for(const c of chunks){
   if(c.type==='finish'||textIndexes.has(c.index)||omitted.has(c.index))continue;
   const saved=replacements.get(c.index);
   if(!saved){yield c;continue;}
   if(c.type==='block-start'){
    yield c;
    yield {type:'tool-call-delta',index:c.index,id:saved.id,name:saved.name,argumentsDelta:saved.arguments};
    yield {type:'block-end',index:c.index,block:saved};
   }
  }
 }else{
  const text=await canonicalDelivery(state,workspace);options.signal?.throwIfAborted();yield* textChunks(text);
  for(const c of chunks)if(c.type==='usage')yield c;
 }
 // Provider replay state describes discarded prose and must not reintroduce it.
 yield {type:'finish',reason:!hasTools&&omitted.size?{kind:'stop'}:finish.reason};
}

function plain(value){
 return String(value).replace(/[\r\n]+/g,' ').replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]))
  .replace(/([\\`*_{}[\]()#!|])/g,'\\$1');
}

async function paymentSection(conflicts,workspace,signal){
 const root=await realpath(workspace);
 const db=new DatabaseSync(await safeFile(root,'.qx-materials/index.sqlite'),{readOnly:true});
 try{
  const source=db.prepare(`SELECT r.text FROM legal_read_sources r JOIN legal_material_links l USING(link_id)
    WHERE l.case_id=? AND l.path=? AND l.sha256=? AND l.version=? AND r.read_id=? AND r.ordinal=?
    AND r.page IS ? AND r.location=? AND r.revision_mode IS ? AND NOT EXISTS
    (SELECT 1 FROM legal_material_links newer WHERE newer.case_id=l.case_id AND newer.path=l.path AND newer.version>l.version)`);
  const checkedFiles=new Set(),entries=[];
  for(const {left,right} of conflicts){
   signal?.throwIfAborted();
   const sides=[];
   for(const {source:s} of [left,right]){
    const row=source.get(s.case_id,s.path,s.sha256,s.version,s.read_id,s.ordinal,s.page,s.location,s.revision_mode);
    if(!row||Array.from(row.text).slice(s.start,s.end).join('')!==s.quote)throw Error('Stale payment source');
    const key=JSON.stringify([s.path,s.sha256]);
    if(!checkedFiles.has(key)){await checkFile(root,s);checkedFiles.add(key);}
    const coordinates=`版本 ${s.version}，片段 ${s.ordinal}，字符 [${s.start}, ${s.end})`;
    const location=/^(?:word\/document\.xml:[^`\r\n<>]+|page:\d+(?::[^`\r\n<>]+)?):chars:\d+-\d+$/.test(s.location)&&/\.(?:pdf|docx)$/i.test(s.path)?
     '`'+s.location+'`':plain(s.location);
    sides.push(`- ${plain(s.path)}：${plain(s.quote)} ${location}（${coordinates}）`);
   }
   entries.push(`同一${plain(left.item)}按同一基数约定了 ${plain(left.percent)}% 和 ${plain(right.percent)}%，比例不一致。请核对适用顺序并确认最终比例。\n\n${sides.join('\n')}`);
  }
  return entries.length?'\n\n**合同原文核对**\n\n'+entries.join('\n\n'):'';
 }finally{db.close();}
}

function currentDraftOutcome(messages){
 const lastUser=messages.findLastIndex(m=>m.role==='user'&&(!m.source||m.source.kind==='user'));
 const lastAssistant=messages.findLastIndex(m=>m.role==='assistant');
 if(lastUser<0||lastAssistant<=lastUser)return null;
 const calls=new Map((messages[lastAssistant].content||[]).filter(b=>b.type==='tool-call').map(b=>[b.id,b]));
 const request=(messages[lastUser].content||[]).filter(b=>b.type==='text').map(b=>b.text).join('\n');
 let pending=null;
 for(const m of messages.slice(lastAssistant+1)){
  if(m.role!=='tool'||m.source?.kind!=='tool'||m.source.callId!==m.toolCallId)continue;
  const call=calls.get(m.toolCallId);
  if(call?.name==='mcp__qx_materials__generate_document_from_template'&&calls.size===1){
   const v=unpack(m);
   let args;try{args=JSON.parse(call.arguments);}catch{continue;}
   if(!v?.case_id||!args?.template_id||args.template_id!==v.template_id||!Number.isSafeInteger(v.draft_binding_revision)||
     v.delivery?.case_id!==v.case_id||!v.delivery.notes?.some(n=>n.id===v.id)||
     !v.delivery.documents?.some(d=>d.path===v.path&&d.sha256===v.sha256))continue;
   // A combined assignment remains open for the other documents or analysis requested.
   if(/分别|各一份|[两二三四五六多几\d]+(?:份|种|个)(?:材料|文件|文书|草稿|文档|表格)?|另(?:做|拟|写|出|起草|行|附一份)|(?:并|再|同时|以及|顺便|还要|然后).{0,8}(?:解释|分析|审查|核验|查询|研究|计算|告诉|准备|做|写|拟|起草|生成)|(?:清单|协议|申请书|函|诉状|答辩状)(?:和|及|与|、).{0,16}(?:书|单|函|表|状|协议)/u.test(request))continue;
   return {project:v.case_id,revision:v.draft_binding_revision,word:{call:{name:'generate_document_from_template',args:{case_id:v.case_id}},value:v}};
  }
  if(!call||!['mcp__qx_materials__list_document_templates','mcp__qx_legal__read_case_material'].includes(call.name))continue;
  let args;try{args=JSON.parse(call.arguments);}catch{continue;}
  const v=unpack(m);
  if(!v||!args)continue;
  const q=v.draft_clarification;
  if(call.name.endsWith('__read_case_material')){
   if(!v.chunks?.length||v.case_id!==args.case_id||v.path!==args.path)continue;
  }else if(!args.template_id||!v.templates?.some(t=>t.id===args.template_id))continue;
  pending=null;
  if(!q||![stageQuestion,paymentQuestion].includes(q.question)||!Number.isSafeInteger(q.binding_revision)||
    !q.template_id||args.template_id&&q.template_id!==args.template_id||!v.case_id)continue;
  pending={project:v.case_id,revision:q.binding_revision,question:q.question};
 }
 return pending;
}
export async function* guardStream(options,next,workspace,resolveBinding,recheck,checkAccess,resolveAudit,revise){
 const pending=options.sessionId&&currentDraftOutcome(options.messages);
 if(pending){
  const scope=await resolveBinding?.(options.sessionId);
  const permitted=b=>b?.project===pending.project&&b.revision===pending.revision;
  let answer=scopeChanged;
  if(permitted(scope)){
   if(pending.word){
    const receipt=await canonicalDelivery({results:[pending.word],exports:[]},workspace);
    if(permitted(await resolveBinding(options.sessionId)))answer=receipt;
   }else answer=pending.question;
  }
  options.signal?.throwIfAborted();
  yield* textChunks(answer);yield {type:'finish',reason:{kind:'stop'}};return;
 }
 const state=deliveriesInTurn(options.messages);
 const payment={prefix:''};
 const verify=recheck&&resolveBinding&&options.sessionId;
 const audit=verify&&await resolveAudit?.(options.sessionId);
 const turn=verify&&knowledgeDeliveryTurn(options,audit);
  const stream=businessStream(state,options,turn?.directDraft?()=>next(turn):next,workspace,resolveBinding,payment);
 if(verify){
  if(turn&&(!turn.historyOnly||!state)){
   const session=options.sessionId;
   const scope=await resolveBinding(session);
   options.signal?.throwIfAborted();
   const initial=turn.historyOnly?scope:audit?audit.binding:turn.final?.source.binding;
   async function allowed(){
    try{const result=await checkAccess?.({sessionId:session,scope,messages:options.messages,signal:options.signal});
     options.signal?.throwIfAborted();return result===true;}
    catch{options.signal?.throwIfAborted();return false;}
   }
   if(!scope?.project||!Number.isInteger(scope.revision)||initial?.project!==scope.project||
       initial.revision!==scope.revision||!await allowed()){
    yield* textChunks(scopeChanged);yield {type:'finish',reason:{kind:'stop'}};return;
   }
   const held=[];let bytes=0;
   for await(const chunk of stream){
    options.signal?.throwIfAborted();
    if(chunk.type!=='finish'){
     bytes+=Buffer.byteLength(JSON.stringify(chunk));
     if(bytes>4*1024*1024)throw Error('收尾回答超过处理上限。');
     held.push(chunk);continue;
    }
    const usage=held.filter(c=>c.type==='usage');
    if(['aborted','error','max-tokens'].includes(chunk.reason.kind)){yield* usage;yield {type:'finish',reason:chunk.reason};return;}
    const fallback=turn.final&&!state&&turn.reads.size>0&&chunk.reason.kind==='tool-calls';
    let text=null,review='';
    let currentPrivateReads=true;
    const checked=new Map();
    const read=request=>{
     if(!checked.has(request.receipt))checked.set(request.receipt,recheck(request));
     return checked.get(request.receipt);
    };
    const pending=audit?.pendingConductReads??[];
    const gaps=pending.length&&(fallback||chunk.reason.kind==='stop')?await pendingConductIssues(pending,turn,options,scope,read):[];
    const provisionNotes=pendingProvisionNotes(audit);
    const checklist=(fallback||chunk.reason.kind==='stop')&&!state&&!pending.length&&!provisionNotes.length&&preparationChecklist(turn);
    if(fallback)text=[await stoppedKnowledgeAnswer(turn,options,scope,read,{rejectedClaims:gaps,checklist}),...provisionNotes].join('\n\n');
    if(chunk.reason.kind==='stop'&&turn.historyOnly){
     const assembler=new BlockAssembler();
     for(const item of held)assembler.push(item);
     assembler.push(chunk);
     const answer=assembler.blocks().filter(b=>b.type==='text').map(b=>b.text).join('\n');
     text=unrefreshedLawAnswer(answer)??null;
    }else if(chunk.reason.kind==='stop'){
     for(const [reference,entry] of turn.reads){
      if(!reference.startsWith('KB:'))continue;
      try{
       const source=entry&&await read({sessionId:session,scope,receipt:entry.receipt,signal:options.signal});
       currentPrivateReads=source?.reference===reference&&source.scope?.project===scope.project&&source.scope.revision===scope.revision;
      }catch{options.signal?.throwIfAborted();currentPrivateReads=false;}
      if(!currentPrivateReads)break;
     }
     if(currentPrivateReads&&!state?.results.length){
      const assembler=new BlockAssembler();
      const deltas=new Map();
      for(const item of held){
       assembler.push(item);
       if(item.type==='text-delta')deltas.set(item.index,(deltas.get(item.index)||'')+item.text);
      }
      assembler.push(chunk);
      // The payment prefix was independently generated from the current case file and database.
      const blocks=assembler.blocks().filter(b=>b.type==='text');
      const answer=(payment.prefix?blocks.slice(1):blocks).map(b=>b.text).join('\n');
      const discrepancy=reportsSearchContradiction(answer,audit);
      const requests=await resolveExcerptRequests(answer,turn,options,scope,read);
      const cited=await guardCitedAnswer({text:requests.text,sessionId:session,scope,reads:turn.reads,signal:options.signal,
        requestIssues:[...requests.issues,...gaps],independentQuotes:requests.independentQuotes,onlyVerifiedQuotes:discrepancy,describeSource:source=>sourceHeading(source,turn)},read);
      if(discrepancy){
       const inventory=await stoppedKnowledgeAnswer(turn,options,scope,read,{inventoryOnly:true});
       text=[cited.replacement,inventory].filter(Boolean).join('\n\n');
      }else if(!requests.changed&&!cited.factReview&&!cited.dateMismatch&&!cited.restored?.length&&
          (turn.final||audit?.readBudgetBlocks||audit?.consultedLibrary&&!payment.prefix)&&
          turn.reads.size&&cited.missing.length&&!cited.matched.length){
       // The rejected claims select no source. Rebuild a separate inventory from this turn's reads.
       text=await stoppedKnowledgeAnswer(turn,options,scope,read,{rejectedClaims:cited.missing,checklist});
      }else if(cited.replacement!==null){
       const list=!cited.factReview&&!cited.dateMismatch&&checklist;
       text=[list,cited.replacement,templateGap(turn.question),...lawAuditNotes(turn.audit,!!list)].filter(Boolean).join('\n\n');
      }else if(requests.changed){
       text=requests.text;
      }else if([...deltas.values()].join('\n')!==blocks.map(b=>b.text).join('\n')){
       // A provider may stream a draft before replacing it in its authoritative closing block.
       text=answer;
      }
      const otherDates=discrepancy?[]:await omittedDateInventory(cited,turn,options,scope,read,requests.text,requests.independentQuotes);
      const inventory=new Set([...requests.inventory,...otherDates]);
      if(requests.articleGap&&!discrepancy&&cited.replacement===null)
        text=(text??requests.text)+'\n\n'+requests.articleGap;
      if(!discrepancy&&!payment.prefix&&cited.replacement===null&&audit?.standaloneConsultation&&audit.consultationProvisions){
       review=reviewConsultation(turn.question,requests.text,new Set(audit.consultationProvisions));
       if(review)text=review+'\n\n'+(text??requests.text);
      }
      if(inventory.size){
       text=[text??requests.text,lawRecordHeader,
        ...inventory].filter(Boolean).join('\n\n');
      }
      if(provisionNotes.length)text=[text??requests.text,...provisionNotes].join('\n\n');
      const delivered=text??answer;
      const counted=correctLawCallCounts(delivered,turn.lawCounts);
      if(counted!==delivered)text=counted;
      if(text!==null)text=payment.prefix+text;
     }
    }
    if(gaps.length){
     try{await recheckMaterialVersions(workspace,scope.project,pending.map(row=>row.material));}
     catch{options.signal?.throwIfAborted();currentPrivateReads=false;}
    }
    const current=await resolveBinding(session);
    options.signal?.throwIfAborted();
    if(!currentPrivateReads||current?.project!==scope.project||current.revision!==scope.revision||!await allowed()){
     yield* textChunks(scopeChanged);yield* usage;yield {type:'finish',reason:{kind:'stop'}};return;
    }
    // A new issue can first appear in the draft. Reuse the existing one-batch
    // allowance and normal tool policy. Never retry a signed or private delivery.
    if(review&&revise&&!state&&!turn.final&&!gaps.length&&!provisionNotes.length&&
       options.provider==='deepseek-official'&&options.tools?.some(t=>t.name==='mcp__qx_knowledge__search_law')&&
       turn.reads.size&&[...turn.reads.values()].every(r=>r?.receipt?.scope==='public_law')&&audit.reserveConsultationReview?.()){
     const note={id:crypto.randomUUID(),role:'user',source:{kind:'qx-knowledge-budget',form:'notice',summary:'核对适用条件',binding:scope},
      content:[{type:'text',text:'请修正以下问题后重新答复原问题。缺少关键依据时只补一批必要检索和读回，仍不确定就说明限制。不要重复原断言。\n'+review}]};
     const revised=guardStream(options,()=>revise(note),workspace,resolveBinding,recheck,checkAccess,resolveAudit);
     const first=usage.at(-1)?.usage;
     let second;
     for await(const part of revised){
      if(part.type==='usage'){second=part.usage;continue;}
      if(part.type==='finish'&&(first||second)){
       const combined={...first,...second};
       if(first&&second){
        for(const k of Object.keys(combined))combined[k]=(first[k]||0)+(second[k]||0);
        if(first.totalTokens==null||second.totalTokens==null)delete combined.totalTokens;
       }
       yield {type:'usage',usage:combined};
      }
      yield part;
     }
     return;
    }
    if(text===null){yield* held;yield chunk;return;}
    yield* textChunks(text);yield* usage;yield {type:'finish',reason:{kind:'stop'}};return;
   }
   return;
  }
 }
 yield* stream;
}
async function* businessStream(state,options,next,workspace,resolveBinding,payment){
 const stream=protectedStream(state,options,next,workspace);
 // Offline evaluation has no session. Live saved results share the read guard through final release.
 if(!state||!state.paymentReads.length&&!options.sessionId){yield* stream;return;}
 options.signal?.throwIfAborted();
 const withheld=state.paymentReads.length?'当前案件范围或材料版本已变化，请重新读取已关联的合同材料。':scopeChanged;
 const binding=options.sessionId&&await resolveBinding?.(options.sessionId);
 options.signal?.throwIfAborted();
 if(!binding?.project||!Number.isSafeInteger(binding.revision)||state.paymentReads.some(r=>r.case_id!==binding.project)||
    [...state.results,...state.exports].some(({call,value,malformedFailure})=>!malformedFailure&&
     (call.args.case_id!==binding.project||value?.case_id!=null&&value.case_id!==binding.project||
      value?.delivery&&value.delivery.case_id!==binding.project))){
  yield* textChunks(withheld);yield {type:'finish',reason:{kind:'stop'}};return;
 }
 const conflicts=paymentConflicts(state.paymentReads,binding.project);
 const finalOnly=conflicts.length>0&&finalKnowledgeNotice(options.messages);
 // Keep the verified finding first, and recheck case access before exposing this response.
 const held=[];let bytes=0;
 for await(const chunk of stream){
  options.signal?.throwIfAborted();
  if(chunk.type!=='finish'){
   bytes+=Buffer.byteLength(JSON.stringify(chunk));
   if(bytes>4*1024*1024)throw Error('收尾回答超过处理上限。');
   held.push(chunk);continue;
  }
  if(['aborted','error','max-tokens'].includes(chunk.reason.kind)){
   yield* held.filter(c=>c.type==='usage');yield {type:'finish',reason:chunk.reason};return;
  }
  const unavailableTools=finalOnly&&chunk.reason.kind==='tool-calls';
  if(!state.results.length&&chunk.reason.kind==='stop'){
   const assembler=new BlockAssembler();
   for(const c of held)assembler.push(c);
   assembler.push(chunk);
   const prose=assembler.blocks().filter(b=>b.type==='text').map(b=>b.text).join('\n');
   const checked=reviewReadNarration(prose,state.paymentReads);
   if(checked!==prose){
    try{
     await recheckMaterialVersions(workspace,binding.project,state.paymentReads.filter(r=>!r.historical_snapshot));
    }catch{
     options.signal?.throwIfAborted();yield* textChunks(withheld);yield* held.filter(c=>c.type==='usage');yield {type:'finish',reason:{kind:'stop'}};return;
    }
    const usage=held.filter(c=>c.type==='usage');
    held.length=0;held.push(...textChunks(checked),...usage);
   }
  }
  if(!conflicts.length||(chunk.reason.kind!=='stop'&&!unavailableTools)){
   const current=await resolveBinding(options.sessionId);
   options.signal?.throwIfAborted();
   if(current?.project!==binding.project||current.revision!==binding.revision){
    yield* textChunks(withheld);yield* held.filter(c=>c.type==='usage');yield {type:'finish',reason:{kind:'stop'}};return;
   }
   yield* held;yield chunk;return;
  }
  let section;
  try{section=await paymentSection(conflicts,workspace,options.signal);}
  catch{options.signal?.throwIfAborted();section='';}
  const after=await resolveBinding(options.sessionId);
  options.signal?.throwIfAborted();
  if(after?.project!==binding.project||after.revision!==binding.revision||!section){
   yield* textChunks(withheld);
   yield* held.filter(c=>c.type==='usage');
   yield {type:'finish',reason:{kind:'stop'}};
   return;
  }
  if(unavailableTools){
   yield* textChunks('本轮已停止检索。以下是已核对的付款条款，合同其他事项仍待审阅。'+section);
   yield* held.filter(c=>c.type==='usage');
  }else{
   payment.prefix=section.trimStart()+'\n\n';
   yield* textChunks(payment.prefix);
   for(const c of held)yield Number.isInteger(c.index)?{...c,index:c.index+1}:c;
  }
  yield {type:'finish',reason:{kind:'stop'}};return;
 }
}
