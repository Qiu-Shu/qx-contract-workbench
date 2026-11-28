import {readFile,realpath} from 'node:fs/promises';
import {basename,isAbsolute,relative,resolve,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

const protectedNames=new Set(['build_source_bound_litigation','assess_employment_termination','assess_employment_terms','save_source_bound_register','generate_litigation_document','save_employment_review']);
const hash=value=>createHash('sha256').update(value).digest('hex');
const failure='未能确认本轮保存成果与当前文档一致。请回读当前案件记录和文件后重试；本次不交付未经核对的模型解释。';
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
export function deliveriesInTurn(messages){
 const start=messages.findLastIndex(m=>m.role==='user'&&(!m.source||m.source.kind==='user'));
 if(start<0)return null;
 const calls=new Map(),results=new Map(),exports=[],originalNotes=[],writtenNotes=[];
 for(const message of messages.slice(start+1)){
  if(message.role==='assistant')for(const block of message.content||[]){
   if(block.type!=='tool-call'||!block.name.startsWith(prefix))continue;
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
  // Only an explicit failure with unusable routing is isolated. Real save or
  // source failures still invalidate that scoped result until a valid retry.
  if(protectedNames.has(call.name))results.set(call.key,{call,value,malformedFailure:(call.malformed||call.invalidRouting)&&message.isError===true});
  if(call.name==='export_case')exports.push({call,value});
  if(call.name==='read_case_note'&&value?.case_id===call.args.case_id)originalNotes.push(value);
  if(call.name==='get_case'&&value?.case?.id===call.args.case_id&&Array.isArray(value.notes))originalNotes.push(...value.notes);
  if(call.name==='record_case_note'&&value?.id&&value.case_id===call.args.case_id)writtenNotes.push({...call.args,id:value.id});
 }
 const userText=messages[start].content.filter(b=>b.type==='text').map(b=>b.text).join('\n');
 return results.size?{results:[...results.values()],exports,originalNotes,writtenNotes,userText}:null;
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
    links.push(`[${label}](<${encodeURI(path.replaceAll('\\','/')).replaceAll('#','%23').replaceAll('?','%3F').replaceAll('>','%3E')}>)`);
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
  return warning+'以下说明由已保存成果生成；具体审查内容见对应文档。\n\n'+sections.join('\n\n');
 }catch{return failure;}finally{db?.close();}
}
function* textChunks(text){
 yield {type:'block-start',index:0,blockType:'text'};
 yield {type:'text-delta',index:0,text};
 yield {type:'block-end',index:0,block:{type:'text',text}};
}
export async function* guardStream(options,next,workspace){
 const state=deliveriesInTurn(options.messages);
 if(!state){yield* next();return;}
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
