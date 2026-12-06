import {createHash} from 'node:crypto';
import {lstat,readFile,realpath} from 'node:fs/promises';
import path from 'node:path';
import {unpack} from './paths.mjs';

const generate='mcp__qx_materials__generate_document_from_template';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const key=file=>process.platform==='win32'?file.toLowerCase():file;

// Async verification happens before the authoritative synchronous tools/result commit.
export function templateCards(ctx,workspace){
  const pending=new WeakMap(),shown=new WeakMap();
  const binding=session=>ctx.bail('qx/knowledge/current-binding',session.id);
  const boundary=session=>ctx.agents.turnBoundaryOf(session);
  const page=(session,turn)=>{
    let entry=shown.get(session);
    if(entry?.turn!==turn){entry={turn,all:new Set(),automatic:new Set()};shown.set(session,entry);}
    return entry;
  };
  const word=(result,owner)=>{
    if(result?.isError)return;
    const v=unpack(result.value??result);
    if(v?.status!=='draft'||v.case_id!==owner||v.delivery?.version!==1||v.delivery.case_id!==owner||
      typeof v.path!=='string'||typeof v.relative_path!=='string'||!(/^[a-f0-9]{64}$/.test(v.sha256))||
      !v.delivery.documents?.some(d=>d.path===v.path&&d.sha256===v.sha256))return;
    const relative=v.relative_path.replaceAll('\\','/');
    if(!relative.startsWith('drafts/'+owner+'/')||relative.split('/').length!==3||!relative.toLowerCase().endsWith('.docx')||
      !path.isAbsolute(v.path)||key(path.resolve(workspace,relative))!==key(v.path))return;
    return v;
  };
  ctx.on('tools/execute',async(exec,next)=>{
    const session=exec.agent?.session;
    if(exec.name!==generate||!session||exec.arguments?.defer_formalities!==true)return next();
    const before={...binding(session)},start=boundary(session);
    if(!uuid.test(before?.project)||start.openTurnStartSeq==null)return next();
    const result=await next(),v=word(result,before.project);
    if(!v||exec.signal.aborted)return result;
    try{
      const root=await realpath(workspace);
      if(!(await lstat(v.path)).isFile()||key(await realpath(v.path))!==key(path.resolve(root,v.relative_path)))return result;
      const actual=createHash('sha256').update(await readFile(v.path,{signal:exec.signal})).digest('hex');
      if(actual===v.sha256)pending.set(exec.token,{before,turn:start.lastTurn,seq:start.openTurnStartSeq,path:v.path,sha256:v.sha256});
    }catch{/* A failed file check leaves the draft off the deliverables card. */}
    return result;
  });
  ctx.on('tools/result',(exec,result)=>{
    const item=pending.get(exec.token);
    pending.delete(exec.token);
    if(!item||result.isError||exec.signal.aborted)return;
    const session=exec.agent.session,scope=binding(session),now=boundary(session),v=word(result,item.before.project);
    if(!v||item.path!==v.path||item.sha256!==v.sha256||scope?.project!==item.before.project||scope.revision!==item.before.revision||
      now.lastTurn!==item.turn||now.openTurnStartSeq!==item.seq)return;
    const state=page(session,item.turn),id=key(v.path);
    if(!state.all.has(id))session.append('deliverables/presented',{turn:item.turn,callId:exec.callId,files:[{path:v.path}]});
    state.automatic.add(id);state.all.add(id);
  });
  return function nativeResult(listener,exec,result){
    if(exec.name!=='present'||result.isError||!exec.agent||!Array.isArray(result.value?.files))return listener(exec,result);
    const session=exec.agent.session,{turn,files}=result.value,state=page(session,turn);
    const fresh=files.filter(file=>!state.automatic.has(key(file.path)));
    for(const file of files)state.all.add(key(file.path));
    if(fresh.length===files.length)return listener(exec,result);
    // Let native present clear its pending entry. Publish only additional files.
    listener(exec,{isError:true});
    if(fresh.length)session.append('deliverables/presented',{turn,callId:exec.callId,files:fresh});
  };
}
