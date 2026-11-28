import {createHash,randomUUID} from 'node:crypto';
import {relative,resolve,sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {confinedPath,fileHash} from './contract-compare.mjs';
import {attachmentReference} from './knowledge-materials.mjs';
import {isCaseId,unpackKnowledgeResult} from './knowledge-memory.mjs';

const caseModes=new Set(['contract','case','hearing','reception']);
const scopedTool=name=>/^mcp__qx_(legal|materials|case_memory)__/.test(name);
const scopeError=()=>{throw Object.assign(Error('本轮案件归属已变化，请回到原会话核对已保存的结果。'),{status:409});};
const materialError=()=>{throw Object.assign(Error('材料版本与本轮开始时固定的来源不符，请重新提交任务或回读已归档版本。'),{status:409});};
const validId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(id);
const same=(scope,b)=>b&&scope.bindingProject===b.project&&scope.bindingRevision===b.revision;
const key=(root,path)=>typeof path==='string'?relative(root,resolve(root,path)).split(sep).join('/'):null;

async function readIndex(workspace,read){
  let db;
  try{
    const index=await confinedPath(workspace,'.qx-materials/index.sqlite',{internal:true});
    db=new DatabaseSync(index.path,{readOnly:true});return read(db);
  }catch(error){if(error.code==='ENOENT')return null;throw error;}
  finally{db?.close();}
}
function caseVersions(workspace,caseId){
  return readIndex(workspace,db=>db.prepare(`SELECT path,link_id,version,sha256 FROM legal_material_links l
    WHERE case_id=? AND version=(SELECT MAX(version) FROM legal_material_links v WHERE v.case_id=l.case_id AND v.path=l.path)
    ORDER BY path`).all(caseId).map(row=>({...row})));
}
function admittedUploads(ctx,workspace,messages,previous){
  const uploads=new Map((previous||[]).map(item=>[item.path,item]));
  for(const message of messages||[]){
    if(message.role!=='user')continue;
    for(const block of message.content||[]){
      const ref=attachmentReference(block.attachment);
      if(!ref)continue;
      const path=ref.mediaType?ctx.attachments?.imageHostPath?.(ref):ctx.attachments?.fileHostPath?.(ref);
      if(!path)continue;
      const relativePath=key(workspace,path);
      if(relativePath&&!relativePath.startsWith('../'))
        uploads.set(relativePath,{path:relativePath,sha256:ref.attachmentId.slice(7)});
    }
  }
  return [...uploads.values()];
}
export function installBusinessRunScope(ctx,store,workspace){
  const live=new Map();
  const profileId=process.env.QX_PROFILE_ID||createHash('sha256').update(resolve(store.directory)).digest('hex').slice(0,32);
  const contextGeneration=Number(process.env.QX_CONTEXT_GENERATION||0);
  const binding=(id,mode)=>ctx.serial(caseModes.has(mode)?'qx/knowledge/resolve-session':'qx/knowledge/current-binding',id);
  const current=run=>live.get(run.scope.sessionId)===run&&!run.signal.aborted&&store.get(run.scope.sessionId)?.runScope?.runId===run.scope.runId;
  function save(run){const id=run.scope.sessionId;store.write(id,{...store.get(id),sessionId:id,runScope:run.scope});}
  async function matchesBinding(run){
    const b=await binding(run.scope.sessionId,run.mode);
    if(!current(run))return false;
    // Only a case created by this admitted turn may advance its temporary task binding.
    if(!run.scope.caseId&&run.createdCase&&b?.project===run.createdCase&&b.revision===run.scope.bindingRevision+1){
      run.scope={...run.scope,caseId:b.project,bindingProject:b.project,bindingRevision:b.revision};save(run);
    }
    return same(run.scope,b);
  }
  ctx.on?.('agent/pre-step',async({agent,turn,signal,messages},next)=>{
    const id=agent?.session?.id;if(!validId(id))return next();
    const state=store.get(id),mode=state?.mode;if(mode&&!caseModes.has(mode))return next();
    const active=live.get(id);
    if(active?.agent===agent&&active.scope.turn===turn)return await matchesBinding(active)?next():{kind:'reject'};
    const b=await binding(id,mode);
    if(!mode&&!isCaseId(b?.project)&&!state?.runScope?.turn)return next(); // Ordinary local chat creates no project.
    if(!b||typeof b.project!=='string'||!Number.isSafeInteger(b.revision)||signal.aborted)return {kind:'reject'};
    const original=store.get(id)?.runScope;
    if(!Number.isSafeInteger(turn)||turn<1||!Number.isSafeInteger(contextGeneration)||contextGeneration<0||(original?.turn||0)>=turn)
      return {kind:'reject'};
    const materialVersions=isCaseId(b.project)?await caseVersions(workspace,b.project):[];
    if(signal.aborted||!same({bindingProject:b.project,bindingRevision:b.revision},await binding(id,mode))||
        (store.get(id)?.runScope?.turn||0)>=turn)return {kind:'reject'};
    const reuse=original&&!original.turn&&original.profileId===profileId&&original.contextGeneration===contextGeneration;
    const uploads=admittedUploads(ctx,workspace,messages,original?.bindingProject===b.project?original.uploads:[]);
    const scope={runId:reuse?original.runId:randomUUID(),profileId,contextGeneration,sessionId:id,turn,
      bindingProject:b.project,bindingRevision:b.revision,...(isCaseId(b.project)&&{caseId:b.project}),materialVersions,uploads};
    const run={agent,signal,scope,mode,calls:new Map()};save(run);live.set(id,run);return next();
  });
  ctx.on?.('session/event',(session,event)=>{
    const run=live.get(session.id||session.header?.id);
    if(!run||event.data?.turn!==run.scope.turn)return;
    if(event.type==='turn/end'){live.delete(run.scope.sessionId);return;}
    if(event.type==='assistant/message')for(const block of event.data.message?.content||[]){
      if(block.type==='tool-call'&&scopedTool(block.name))run.calls.set(block.id,block.name);
    }
  });
  ctx.on?.('tools/execute',async(exec,next)=>{
    const id=exec.agent?.session?.id;if(!scopedTool(exec.name)||!validId(id))return next();
    const run=live.get(id);
    if(!run){
      const state=store.get(id);
      if(caseModes.has(state?.mode)||state?.runScope?.turn||
          !state?.mode&&isCaseId((await binding(id,null))?.project))scopeError();
      return next();
    }
    if(run.agent!==exec.agent||run.calls.get(exec.callId)!==exec.name||!current(run))scopeError();
    run.calls.delete(exec.callId);
    if(!await matchesBinding(run)||exec.signal?.aborted)scopeError();
    const {scope}=run,args=exec.arguments||{},tool=exec.name.split('__').at(-1),create=tool==='create_case',materials=exec.name.startsWith('mcp__qx_materials__');
    if(create&&(scope.caseId||run.creating||run.createdCase))scopeError();
    const owner=args.case_id??args.spec?.case_id;
    if(owner!==undefined&&(!scope.caseId||owner!==scope.caseId))scopeError();
    if(args.hearing_id){
      const hearing=await readIndex(workspace,db=>db.prepare('SELECT case_id FROM legal_hearings WHERE id=?').get(args.hearing_id));
      if(!scope.caseId||hearing?.case_id!==scope.caseId)scopeError();
    }
    const pins=[...(scope.materialVersions||[]),...(scope.registeredMaterials||[])];
    const findPin=path=>pins.find(item=>item.path===key(workspace,path));
    const findInput=path=>findPin(path)||scope.uploads.find(item=>item.path===key(workspace,path));
    const source=scope.caseId&&args.path?findInput(args.path):null;
    const checkLedger=async()=>{
      const rows=await caseVersions(workspace,scope.caseId);
      if(!scope.materialVersions||!rows||rows.length!==pins.length||rows.some(row=>{
        const pin=findPin(row.path);return !pin||pin.version!==row.version||pin.sha256!==row.sha256||pin.link_id!==row.link_id;
      }))materialError();
    };
    const currentFile=async path=>{
      const pin=findInput(path);if(!pin)materialError();
      try{if(await fileHash((await confinedPath(workspace,path)).path)!==pin.sha256)materialError();}
      catch{materialError();}
    };
    if(scope.caseId){
      if(tool==='read_case_material'){
        if(!source?.version||args.version!=null&&args.version!==source.version)materialError();
        // Keep the ordinary interactive receipt when the link is still current. Older links read the archived version.
        const rows=await caseVersions(workspace,scope.caseId);
        if(!rows?.some(row=>row.link_id===source.link_id))exec.arguments={...args,version:source.version};
      }
      if(tool==='get_case'||tool==='search_case_materials')await checkLedger();
      if(tool==='link_case_materials')for(const path of args.paths||[])await currentFile(path);
      if(materials&&args.path)await currentFile(args.path);
      if(tool==='list_materials'||tool==='search_materials'&&!args.path)materialError();
      if(tool==='record_case_note'&&Array.isArray(args.citations)){
        exec.arguments={...args,citations:args.citations.map(citation=>{
          if(!citation?.path)return citation;
          const pin=findPin(citation.path);
          if(citation.case_id!=null&&citation.case_id!==scope.caseId)scopeError();
          if(!pin||['sha256','version','link_id'].some(field=>citation[field]!=null&&citation[field]!==pin[field])){
            // The bridge preserves unlocatable references. Do not let it verify this claim against a later path.
            const {path,...claim}=citation;
            return {...claim,submitted_path:path,source_warning:'本轮未固定该材料或指定版本，来源待核。'};
          }
          return {...citation,sha256:pin.sha256,version:pin.version,link_id:pin.link_id};
        })};
      }
    }
    if(!current(run)||exec.signal?.aborted||!await matchesBinding(run))scopeError();
    if(create){if(run.creating||run.createdCase)scopeError();run.creating=true;}
    try{
      const result=await next(),value=unpackKnowledgeResult(result);
      if(!await matchesBinding(run)||exec.signal?.aborted)scopeError();
      if(!value)return result;
      if(create&&isCaseId(value.id))run.createdCase=value.id;
      if(scope.caseId){
        if(tool==='read_case_material'&&(value.case_id!==scope.caseId||value.path!==source.path||value.sha256!==source.sha256||value.material_version!==source.version))materialError();
        if(tool==='get_case'||tool==='search_case_materials')await checkLedger();
        if(materials&&args.path)await currentFile(args.path);
        if(tool==='link_case_materials'){
          const added=[];
          for(const row of value.materials||[]){
            const pin=findInput(row.path);
            if(row.case_id!==scope.caseId||!pin||row.sha256!==pin.sha256||!row.link_id||!Number.isSafeInteger(row.version)||
                pin.link_id&&pin.link_id!==row.link_id)materialError();
            if(!pin.link_id)added.push({path:row.path,link_id:row.link_id,version:row.version,sha256:row.sha256});
          }
          if(added.length){run.scope={...scope,registeredMaterials:[...(scope.registeredMaterials||[]),...added]};save(run);}
        }
      }
      if(!current(run)||exec.signal?.aborted||!await matchesBinding(run))scopeError();
      return result;
    }finally{if(create)run.creating=false;}
  });
}
