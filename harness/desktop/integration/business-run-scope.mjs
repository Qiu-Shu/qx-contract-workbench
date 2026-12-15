import {createHash,randomUUID} from 'node:crypto';
import {relative,resolve,sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {confinedPath,fileHash} from './contract-compare.mjs';
import {attachmentReference} from './knowledge-materials.mjs';
import {isCaseId,unpackKnowledgeResult} from './knowledge-memory.mjs';
import {assertTemplateSelection,isBlockedTemplateFallback,fieldChecklistRequested,requestsFieldChecklist,answeredDraftClarification,bindContractTerms} from './template-selection.mjs';
import {assertDraftSourceFields,assertCaseRecordDraft,completeDraftCredit,draftOriginDate} from './draft-source-fields.mjs';

const caseModes=new Set(['contract','case','hearing','reception']);
const fileRead=name=>name==='read'||name==='read_image';
// These tools have no case-bound target or verifiable delivery receipt. A model-supplied
// confirmation, window name or path cannot grant access to the shared desktop.
const unboundTools=new Set(['glob','grep','write','edit','apply_patch','exec','bash','pwsh','shell','run_code','read_mcp_resource','spawn_teammate',
  'working_directory','subagent','subagent_fork','workflow','send_message','interrupt_agent','wait_agent','list_agents',
  'team_task_create','team_task_list','team_task_get','team_task_update',
  'wechat_find_desktop_files','wechat_send_file','feishu_send_file']);
const unboundTool=name=>unboundTools.has(name)||/^(?:cua(?:_|$)|mcp__(?:windows|agent_desktop|bb_browser|scrapling)__)/.test(name);
const scopedTool=name=>fileRead(name)||unboundTool(name)||/^mcp__qx_(legal|materials|case_memory)__/.test(name);
const alternativeWriters=new Set(['write_word_draft','render_custom_word_template','generate_litigation_document']);
const templateWriter='mcp__qx_materials__generate_document_from_template';
const resumeTools=['mcp__qx_legal__get_case','mcp__qx_legal__read_case_material','mcp__qx_materials__list_document_templates',templateWriter,'ask_user_question'];
function draftToolMask(agent,names){
  const tools=agent.ctx?.tools;
  if(tools?.get(templateWriter))return tools.restrict({allow:names.filter(name=>tools.get(name))});
}
function restrictDraftTools(run,names){
  if(run.releaseDraftTools||run.signal.aborted)return;
  const remove=draftToolMask(run.agent,names);
  if(!remove)return;
  const release=()=>{remove();run.signal.removeEventListener('abort',release);run.releaseDraftTools=null;};
  run.releaseDraftTools=release;
  run.signal.addEventListener('abort',release,{once:true});
}
function unreadTemplateSources(run){
  return [...run.scope.materialVersions||[],...run.scope.registeredMaterials||[]].some(row=>!run.templateSources.get(row.path)?.complete);
}
function clarificationFor(run,id){
  if(!id||!run.templateReads.length||unreadTemplateSources(run))return;
  try{assertTemplateSelection(id,run.templateReads,run.userText);}
  catch(error){
    const question=error.message.match(/请先问律师[：:]\s*(.+[？?])$/u)?.[1];
    if(!question)throw error;
    run.blockedTemplates.set(id,undefined);
    return {template_id:id,question,binding_revision:run.scope.bindingRevision};
  }
}
function withDraftMetadata(value,metadata,result){
  const payload={...value,...metadata};
  const content=[{type:'text',text:JSON.stringify(payload)}];
  return {...result,isError:false,content,value:{...result?.value,content,...(result?.value?.structuredContent&&{structuredContent:payload})}};
}
const scopeError=()=>{throw Object.assign(Error('本轮案件归属已变化，请回到原会话核对已保存的结果。'),{status:409});};
const materialError=()=>{throw Object.assign(Error('材料版本与本轮开始时固定的来源不符，请重新提交任务或回读已归档版本。'),{status:409});};
const validId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(id);
const same=(scope,b)=>b&&scope.bindingProject===b.project&&scope.bindingRevision===b.revision;
const key=(root,path)=>typeof path==='string'?relative(root,resolve(root,path)).split(sep).join('/'):null;

// Match CaseStore's request payload. Retain only the fingerprint and request ID until the session records success.
function reviewKey({case_id,kind,content,source='',supersedes='',citations,extra_clause_candidates}){
  const payload=[case_id,kind,content,source,supersedes,citations||[],extra_clause_candidates||[]];
  return createHash('sha256').update(JSON.stringify(payload,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
    ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)).digest('hex');
}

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
function admittedUploads(ctx,workspace,user,previous){
  const uploads=new Map((previous||[]).map(item=>[item.path,item]));
  for(const block of user?.content||[]){
    const ref=attachmentReference(block.attachment);
    if(!ref)continue;
    const path=ref.mediaType?ctx.attachments?.imageHostPath?.(ref):ctx.attachments?.fileHostPath?.(ref);
    if(!path)continue;
    const relativePath=key(workspace,path);
    if(relativePath&&!relativePath.startsWith('../'))
      uploads.set(relativePath,{path:relativePath,sha256:ref.attachmentId.slice(7)});
  }
  return [...uploads.values()];
}
export function installBusinessRunScope(ctx,store,workspace){
  const live=new Map(),claimedMasks=new Map(),caseMasks=new Map();
  const profileId=process.env.QX_PROFILE_ID||createHash('sha256').update(resolve(store.directory)).digest('hex').slice(0,32);
  const contextGeneration=Number(process.env.QX_CONTEXT_GENERATION||0);
  const binding=(id,mode)=>ctx.serial(caseModes.has(mode)?'qx/knowledge/resolve-session':'qx/knowledge/current-binding',id);
  const current=run=>live.get(run.scope.sessionId)===run&&!run.signal.aborted&&store.get(run.scope.sessionId)?.runScope?.runId===run.scope.runId;
  function save(run){const id=run.scope.sessionId;store.write(id,{...store.get(id),sessionId:id,runScope:run.scope});}
  const messageText=message=>(message?.content||[]).filter(b=>b.type==='text').map(b=>b.text).join('\n');
  function isResumedDraft(original,id,b,turn,text){
    return !!original?.draftFollowup&&original.sessionId===id&&original.turn+1===turn&&original.profileId===profileId&&
      original.contextGeneration===contextGeneration&&isCaseId(b?.project)&&same(original,b)&&answeredDraftClarification(original.draftFollowup.question,text);
  }
  function releaseClaim(id){const remove=claimedMasks.get(id);if(remove){remove();claimedMasks.delete(id);}}
  function releaseCase(id){caseMasks.get(id)?.release?.();caseMasks.delete(id);}
  // CUA and Team register standalone sections, independent of the visible declarations.
  ctx.on?.('system-prompt/assemble',async(_assembly,{agent},next)=>{
    const result=await next();
    if(!agent)return result;
    // get(name) alone reads the unscoped root, even on agent.ctx.
    const visible=name=>agent.ctx.tools.get(name,agent);
    result.sections=result.sections.filter(({name})=>{
      if(name==='computer-use:dsh-cua')return visible('cua')||visible('cua_run_code')||
        !caseMasks.has(agent.session.id)&&visible('run_code');
      if(name==='team:policy')return visible('team_task_list');
      return true;
    });
    return result;
  });
  // The SDK advertises its tool set before pre-step. Claiming the real user message is the preceding synchronous boundary.
  ctx.on?.('agent/inbox/claimed',({agent,turn,message})=>{
    const id=agent?.session?.id;
    if(!validId(id)||message?.role!=='user'||message.source?.kind!=='user')return;
    const continuing=caseMasks.get(id);
    releaseClaim(id);releaseCase(id);
    const state=store.get(id),text=messageText(message),checklist=requestsFieldChecklist(text);
    const bound=ctx.bail?.('qx/knowledge/current-binding',id);
    const filed=caseModes.has(state?.mode)||isCaseId(bound?.project);
    // An inline image is already model input. Reviewing it in the inbox does
    // not require a second screenshot, a local path or a desktop session.
    const imageOnly=!filed&&!state?.mode&&((continuing?.turn===turn&&continuing?.imageOnly)||
      (message.content?.some(b=>b.type==='image')&&!message.content.some(b=>b.type==='file')&&
       /本案|案件|合同|协议|证据|起诉状|判决书/u.test(text)&&/核对|核实|审查|识别|辨认|提取|看一下|看看/u.test(text)));
    if(filed||imageOnly){
      // restrict only inherited tools. Agent-local tools are checked again at dispatch.
      // run_code is the reserved PTC entry. DSH refuses to put it in a restriction.
      // Deny its execution below even if a user switches to a program-based preset.
      const inherited=ctx.tools?.getAll?.(agent);
      const deny=inherited?.map(tool=>tool.name).filter(name=>name!=='run_code'&&(unboundTool(name)||imageOnly&&fileRead(name)));
      caseMasks.set(id,{turn,imageOnly,release:deny?.length?agent.ctx.tools.restrict({deny}):null});
    }
    if(state?.mode&&!caseModes.has(state.mode)||!checklist&&!state?.runScope?.draftFollowup)return;
    if(!isCaseId(bound?.project)||!checklist&&!isResumedDraft(state?.runScope,id,bound,turn,text))return;
    const remove=draftToolMask(agent,resumeTools);
    if(remove)claimedMasks.set(id,remove);
  });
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
    releaseClaim(id); // declarations assembled; execution is independently scoped below
    const state=store.get(id),mode=state?.mode;if(mode&&!caseModes.has(mode))return next();
    const active=live.get(id);
    if(active?.agent===agent&&active.scope.turn===turn){
      if(await matchesBinding(active))return next();
      active.releaseDraftTools?.();return {kind:'reject'};
    }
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
    // History can include another case's uploads after rebinding. Only this user's
    // new attachments and admissions from the same binding can authorize file reads.
    const user=messages?.findLast(m=>m.role==='user'&&m.source?.kind==='user');
    const continued=original?.profileId===profileId&&original.contextGeneration===contextGeneration&&same(original,b);
    const uploads=admittedUploads(ctx,workspace,user,continued?original.uploads:[]);
    const scope={runId:reuse?original.runId:randomUUID(),profileId,contextGeneration,sessionId:id,turn,
      bindingProject:b.project,bindingRevision:b.revision,...(isCaseId(b.project)&&{caseId:b.project}),materialVersions,uploads};
    if(original?.pendingReviews&&original.profileId===profileId&&original.contextGeneration===contextGeneration)
      scope.pendingReviews=original.pendingReviews;
    const userText=messageText(user);
    const autoDraft=/(?:word|docx|出稿|起草|拟写|拟稿|草拟|成稿|文书.{0,8}(?:准备|生成)|(?:写|拟|生成|准备|备好).{0,18}(?:申请|诉状|合同|协议|函|清单|文书|一份))/i.test(userText);
    const previous=original?.draftFollowup;
    const resume=isResumedDraft(original,id,b,turn,userText);
    const checklist=isCaseId(b.project)&&requestsFieldChecklist(userText);
    const run={agent,signal,scope,mode,calls:new Map(),drafts:new Map(),userText,autoDraft:autoDraft||resume||checklist,resumed:resume,templateReads:[],templateSources:new Map(),blockedTemplates:new Map()};
    save(run);live.set(id,run);
    if(!resume&&!checklist)return next();
    restrictDraftTools(run,resumeTools);
    const decision=await next();
    if(decision.kind!=='enter'){run.releaseDraftTools?.();return decision;}
    if(!await matchesBinding(run)){run.releaseDraftTools?.();return {kind:'reject'};}
    const instruction=resume?'律师已补答上轮出稿追问“'+previous.question+'”。请接续同一份 Word，重新用 get_case、read_case_material 核对本轮案件原件与律师补答。上轮候选为 '+previous.template_id+'，请按已确认的事实核对文种。':
      '律师要带到现场逐项填写、核对和签字的工作稿。请先用 get_case、read_case_material 读取本案原件，向 list_document_templates(task=律师原始任务) 索取完整内置目录。根据用途和案件材料自行选择文种、核对字段；陈述归于来源，现场待查事项留作补记和会签。';
    const notice={id:randomUUID(),role:'user',source:{kind:resume?'qx-draft-continuation':'qx-field-checklist'},content:[{type:'text',
      text:'系统记录：'+instruction+'当前案件 ID 为 '+b.project+'。调用 generate_document_from_template（defer_formalities=true）生成 Word。缺原始附件或未核验的法条可在工作稿注明核对范围，只有仍缺影响文种或请求的关键事实才追问。'}]};
    return {...decision,messages:[...decision.messages||[],notice]};
  });
  ctx.on?.('session/event',(session,event)=>{
    const id=session.id||session.header?.id;
    if(event.type==='turn/end'){releaseClaim(id);releaseCase(id);}
    const run=live.get(id);
    if(!run||event.data?.turn!==run.scope.turn)return;
    if(event.type==='turn/end'){
      run.releaseDraftTools?.();
      if(event.data.reason?.kind==='completed'&&current(run)&&run.deliveredQuestion){
        run.scope={...run.scope,draftFollowup:run.deliveredQuestion};save(run);
      }
      live.delete(run.scope.sessionId);return;
    }
    if(event.type==='tool/result'&&run.scope.pendingReviews&&current(run)){
      const message=event.data.message,record=unpackKnowledgeResult(message);
      if(record?.id&&record.case_id===run.scope.caseId){
        for(const [key,pending] of Object.entries(run.scope.pendingReviews)){
          if(pending.callId===message.toolCallId&&pending.id===record.request_id){
            delete run.scope.pendingReviews[key];
            if(!Object.keys(run.scope.pendingReviews).length)delete run.scope.pendingReviews;
            save(run);
            break;
          }
        }
      }
    }
    if(event.type==='tool/result'&&event.data.message?.toolCallId===run.fieldRecordCall&&run.fieldRecordCall){
      run.fieldRecordCall=null;
      if(!event.data.message.isError){
        run.releaseDraftTools?.();restrictDraftTools(run,[templateWriter,'ask_user_question']);
      }
    }
    if(event.type==='assistant/message'){
      const blocks=event.data.message?.content||[];
      for(const block of blocks)if(block.type==='tool-call'&&scopedTool(block.name))run.calls.set(block.id,block.name);
      const spoken=blocks.filter(b=>b.type==='text').map(b=>b.text).join('').trim();
      run.deliveredQuestion=run.pendingQuestion&&spoken===run.pendingQuestion.question&&!blocks.some(b=>b.type==='tool-call')?run.pendingQuestion:null;
    }
  });
  ctx.on?.('tools/execute',async(exec,next)=>{
    const id=exec.agent?.session?.id;if(!validId(id))return next();
    const run=live.get(id);
    if(!scopedTool(exec.name))return next();
    if(caseMasks.get(id)?.imageOnly&&(fileRead(exec.name)||unboundTool(exec.name)))
      throw Error('本轮请直接核对已上传的图片。需要其他原件时，请律师补充材料或关联案件。');
    if(!run){
      const state=store.get(id);
      if(caseModes.has(state?.mode)||state?.runScope?.turn||
          !state?.mode&&isCaseId((await binding(id,null))?.project))scopeError();
      return next();
    }
    if(run.agent!==exec.agent||run.calls.get(exec.callId)!==exec.name||!current(run))scopeError();
    run.calls.delete(exec.callId);
    if(!await matchesBinding(run)||exec.signal?.aborted)scopeError();
    if(unboundTool(exec.name)||run.scope.caseId&&run.autoDraft&&fileRead(exec.name))
      throw Error('本案请用 get_case 和 read_case_material 核对已关联的材料。需要对外操作时，请律师核对目标并亲自办理。');
    const {scope}=run,args=exec.arguments||{},tool=exec.name.split('__').at(-1),create=tool==='create_case',materials=exec.name.startsWith('mcp__qx_materials__');
    if(scope.caseId&&materials&&tool==='list_document_templates'&&args.task)run.autoDraft=true;
    if(scope.caseId&&materials&&tool==='generate_document_from_template'&&(args.defer_formalities===true||run.autoDraft)){
      run.autoDraft=true;
      if(scope.materialVersions?.length&&!run.templateReads.length)
        throw Error('请先用 read_case_material 读取本轮当前案件的原件，再用已核对的材料出稿。');
      if(run.resumed&&unreadTemplateSources(run))throw Error('请用 read_case_material 读完本案本轮固定的其余关联原件，再按律师补答出稿。');
      try{assertTemplateSelection(args.template_id,run.templateReads,run.userText,args.data);}
      catch(error){
        if(unreadTemplateSources(run))throw Error('请先通过 read_case_material 读完本案其余关联原件，再判断是否需要向律师追问。');
        run.blockedTemplates.set(args.template_id,args.data);throw error;
      }
      run.blockedTemplates.delete(args.template_id);
      assertDraftSourceFields(args.data,run.templateReads,run.userText,[...run.templateSources.keys()]);
      if(run.resumed)assertCaseRecordDraft(args.data,run.templateReads,run.userText,[...run.templateSources.keys()]);
      exec.qxDraftOriginDate=draftOriginDate(run.templateReads,run.userText);
      if(args.defer_formalities===true&&requestsFieldChecklist(run.userText))
        exec.qxFieldRecord=/法务/u.test(run.userText)&&/总工/u.test(run.userText)?'legal_engineering':'review';
      const fields=run.templateForm?.id===args.template_id?run.templateForm.input_fields:[];
      const terms=bindContractTerms(args.data,run.templateReads,run.userText,fields);
      const data=completeDraftCredit(terms,run.templateReads,run.userText,fields);
      if(data!==args.data)exec.arguments={...args,data};
    }
    if(scope.caseId&&alternativeWriters.has(tool))for(const [id,data] of run.blockedTemplates){
      if(!isBlockedTemplateFallback(args,id))continue;
      assertTemplateSelection(id,run.templateReads,run.userText,data);
      run.blockedTemplates.delete(id);
    }
    if(scope.caseId&&run.autoDraft&&alternativeWriters.has(tool)&&run.templateReads.length){
      assertDraftSourceFields(args.data||args,run.templateReads,run.userText,[...run.templateSources.keys()]);
      if(run.resumed)assertCaseRecordDraft(args.data||args,run.templateReads,run.userText,[...run.templateSources.keys()]);
    }
    if(create&&(scope.caseId||run.creating||run.createdCase))scopeError();
    if(args.case_id!==undefined&&(!scope.caseId||args.case_id!==scope.caseId))scopeError();
    if(tool==='generate_judge_dossier'){
      const spec=args.spec;
      if(!spec||typeof spec!=='object'||Array.isArray(spec)||spec.case_id&&spec.case_id!==scope.caseId)scopeError();
      if(scope.caseId)exec.arguments={...args,spec:{...spec,case_id:scope.caseId}};
    }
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
      const pin=findInput(path)||(tool==='inspect_word_document'&&run.drafts.get(key(workspace,path)));if(!pin)materialError();
      try{
        const image=pin.path==='inbox/.harness/attachments/v1/objects/'+pin.sha256.slice(0,2)+'/'+pin.sha256;
        const file=await confinedPath(workspace,path,{internal:image});
        if(await fileHash(file.path)!==pin.sha256)materialError();
        return file.path;
      }
      catch{materialError();}
    };
    if(fileRead(exec.name)){
      const path=args.file_path;
      exec.arguments={...args,file_path:await currentFile(path)};
      if(!await matchesBinding(run)||exec.signal?.aborted)scopeError();
      const result=await next();
      await currentFile(path);
      if(!await matchesBinding(run)||exec.signal?.aborted)scopeError();
      return result;
    }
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
      if(tool==='list_materials'||tool==='search_materials'&&!args.path)
        throw Error('当前会话限于本案。请用 get_case 查看本案材料，用 read_case_material 读取原件，或用 search_case_materials 搜索本案材料。');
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
    // Explicit IDs already travel with the saved tool call. A rejected ID must never poison an automatic retry.
    if(tool==='record_case_note'&&scope.caseId&&!args.request_id&&['review','contract_review'].includes(args.kind)){
      const key=reviewKey(exec.arguments);
      const pending=run.scope.pendingReviews??={};
      const request_id=pending[key]?.id||randomUUID();
      pending[key]={id:request_id,callId:exec.callId};
      save(run);
      exec.arguments={...exec.arguments,request_id};
    }
    if(create){if(run.creating||run.createdCase)scopeError();run.creating=true;}
    try{
      const result=await next(),value=unpackKnowledgeResult(result);
      let clarified;
      if(!await matchesBinding(run)||exec.signal?.aborted)scopeError();
      if(!value)return result;
      if(create&&isCaseId(value.id))run.createdCase=value.id;
      if(scope.caseId){
        const selected=run.autoDraft&&materials&&tool==='list_document_templates'&&args.template_id&&value.templates?.some(item=>item.id===args.template_id);
        if(selected){
          run.templateId=args.template_id;
          run.templateForm=value.templates.find(item=>item.id===args.template_id);
          const clarification=clarificationFor(run,run.templateId);
          if(clarification)clarified=withDraftMetadata(value,{case_id:scope.caseId,status:'needs_clarification',question:clarification.question,draft_clarification:clarification},result);
        }
        if(materials&&tool==='generate_document_from_template'){
          const path=key(workspace,value.path);
          if(value.delivery?.case_id!==scope.caseId||!path?.startsWith('drafts/'+scope.caseId+'/')||
            !/^[a-f0-9]{64}$/.test(value.sha256)||!value.delivery.documents?.some(doc=>doc.path===value.path&&doc.sha256===value.sha256))materialError();
          run.drafts.set(path,{path,sha256:value.sha256});
          if(run.autoDraft)clarified=withDraftMetadata(value,{draft_binding_revision:scope.bindingRevision},result);
        }
        if(materials&&tool==='inspect_word_document'){
          const draft=run.drafts.get(key(workspace,args.path));
          if(draft&&value.source_sha256!==draft.sha256)materialError();
        }
        if(tool==='read_case_material'){
          if(value.case_id!==scope.caseId||value.path!==source.path||value.sha256!==source.sha256||value.material_version!==source.version)materialError();
          run.templateReads.push(...(value.chunks||[]).filter(c=>typeof c.text==='string').map(c=>c.text));
          const pages=run.templateSources.get(value.path)||{seen:new Set(),complete:false};
          for(const [i,chunk] of (value.chunks||[]).entries())if(chunk.text?.trim())
            pages.seen.add(Number.isSafeInteger(chunk.ordinal)?chunk.ordinal:(args.start||0)+i);
          pages.complete=pages.seen.size>0&&!(value.failed_pages?.length||value.status==='partial')&&
            (Number.isSafeInteger(value.total_chunks)?pages.seen.size>=value.total_chunks:value.next_start==null);
          run.templateSources.set(value.path,pages);
          if(run.autoDraft){
            const clarification=clarificationFor(run,run.templateId);
            if(clarification)clarified=withDraftMetadata(value,{draft_clarification:clarification},result);
          }
        }
        if(!clarified&&(selected||tool==='read_case_material')&&run.templateReads.length&&
          !unreadTemplateSources(run)&&fieldChecklistRequested(run.templateForm,run.userText)){
          run.fieldRecordCall=exec.callId;
          clarified=withDraftMetadata(value,{case_id:scope.caseId,field_record:{template_id:run.templateId,binding_revision:scope.bindingRevision},
            next_action:'本案原件与内置样板均已核对，请用 mcp__qx_materials__generate_document_from_template 生成 Word。按原件区分当事人陈述、已见资料和待查事项。沿用底稿排版，现场日期、补记与会签留待到场填写。'},result);
        }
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
      if(clarified){
        const marker=unpackKnowledgeResult(clarified)?.draft_clarification;
        if(marker)run.pendingQuestion={template_id:marker.template_id,question:marker.question};
      }
      return clarified||result;
    }finally{if(create)run.creating=false;}
  });
}
