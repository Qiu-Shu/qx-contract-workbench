import {createHash} from 'node:crypto';
import {resolve,relative,isAbsolute,sep} from 'node:path';
import {readFile,realpath} from 'node:fs/promises';
import {compareContracts,resolveContractReference,prepareContractAnalysis,confinedPath,comparisonError,indexedContractPaths,contractMaterialPolicy} from './contract-compare.mjs';
import {locateDossierSource,locateMessageSource,locateNoteSource,savedReviewFromSession} from './contract-source.mjs';
import {unpackKnowledgeResult} from './knowledge-memory.mjs';
import {draftLocation} from '../../plugins/present/paths.mjs';
const json=(value,status=200)=>Response.json(value,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
export function installContractComparison(ctx, {materialWorkspace} = {}){
  async function scope(sessionId){
    if(typeof sessionId!=='string'||!sessionId||sessionId.length>200)throw comparisonError('请选择当前对话',400);
    const live=ctx.sessions.get(sessionId),header=live?.header||(await ctx.sessionQuery.listSessions()).find(s=>s.header.id===sessionId)?.header;
    if(!header?.cwd)throw comparisonError('当前对话没有可用的工作区',404);
    let root=live&&ctx.workingDirectory?ctx.workingDirectory.get(live):header.cwd;
    if(!live&&ctx.sessionQuery.listEvents){const changed=(await ctx.sessionQuery.listEvents(sessionId)).findLast(event=>event.type==='working-directory/change');if(changed)root=(await ctx.sessionQuery.readEvent({sessionId,seq:changed.seq,before:0,after:0})).target.data.cwd;}
    const declaredRoot=root;root=await realpath(root);
    const normalizePath=path=>{if(typeof path!=='string'||!isAbsolute(path))return path;const rel=relative(declaredRoot,path);return rel!=='..'&&!rel.startsWith('..'+sep)&&!isAbsolute(rel)?resolve(root,rel):path;};
    const fileScope={sessionId,workspaceRoot:root};
    let binding=ctx.serial?await ctx.serial('qx/knowledge/compare-scope',sessionId):{project:'',revision:0,paths:[]};
    if(!binding||typeof binding.project!=='string'||!Number.isInteger(binding.revision))throw comparisonError('当前案件归属尚未就绪，请稍后重试',503);
    binding={...binding,paths:(binding.paths||[]).map(normalizePath)};
    const policy=await contractMaterialPolicy(root,binding);
    // Sent uploads can be in the app's attachment store even when the chat uses a different cwd.
    const externalUploads=new Map();
    const pathKey=path=>process.platform==='win32'?resolve(path).toLowerCase():resolve(path);
    if(materialWorkspace && relative(root,materialWorkspace)!==''){
      for(const path of binding.paths){
        if(!isAbsolute(path))continue;
        const key=relative(materialWorkspace,path).split(sep).join('/');
        const address=/^inbox\/\.harness\/attachments\/v1\/files\/([a-f0-9]{2})\/([a-f0-9]{64})\/[^/]+$/.exec(key);
        const fromChat=relative(root,path);
        if(address && address[2].startsWith(address[1]) && (fromChat==='..'||fromChat.startsWith('..'+sep)||isAbsolute(fromChat)))
          externalUploads.set(pathKey(path),{key,sha256:address[2]});
      }
    }
    const materialPolicy=externalUploads.size?await contractMaterialPolicy(materialWorkspace,binding):null;
    const policyFor=path=>externalUploads.has(pathKey(path))?materialPolicy:policy;
    async function resolveFile(input){
      const path=normalizePath(input);
      if(typeof path==='string' && isAbsolute(path) && externalUploads.has(pathKey(path))){
        const file=await confinedPath(materialWorkspace,path);
        if(!materialPolicy.allows(file.path))throw comparisonError('该附件不属于当前案件。',403);
        return {...file,selectionPath:file.path};
      }
      return confinedPath(root,path);
    }
    const identity=[root,sessionId,binding.project,binding.revision,policy.fingerprint];
    if(materialPolicy)identity.push(materialPolicy.fingerprint);
    const scopeKey=createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    return {root,sessionId,scopeKey,binding,policy,fileScope,normalizePath,resolveFile,externalUploads,authorizeVersion:(path,sha256)=>{
      const sentHash=externalUploads.get(pathKey(path))?.sha256;
      if(sentHash&&sentHash!==sha256)throw comparisonError('附件内容与发送时不一致，请重新核对原件。',409);
      if(!policyFor(path).allows(path,sha256))throw comparisonError('原文件与本案关联版本不一致，请在原案件中核对材料版本。',403);
    },authorize:async path=>{
      if(!policyFor(path).allows(path))throw comparisonError('该文件不属于当前案件。请在原案件中操作，或先确认材料归属。',403);
      return ctx.workspaceFiles.stat(fileScope,path);
    }};
  }
  async function execute(action,args){
    const current=await scope(args.sessionId);let result;
    if(args.expectedScope&&args.expectedScope!==current.scopeKey)throw Object.assign(comparisonError('案件或材料归属已变化，请重新打开对比',409),{code:'SCOPE_CHANGED'});
    if(action==='context'){
      const file=args.path?await current.resolveFile(args.path):null;
      return {scopeKey:current.scopeKey,project:current.binding.project,initialPath:file?.selectionPath||file?.key};
    }
    if(action==='compare')result=await compareContracts(current,current.normalizePath(args.before),current.normalizePath(args.after));
    else if(action==='analysis-draft')result=await prepareContractAnalysis(current,args);
    else if(action==='locate')result=await resolveContractReference(current,args.reference);
    else if(action==='message-source')result=await locateMessageSource(ctx,current,materialWorkspace,args);
    else if(action==='dossier-source')result=await locateDossierSource(ctx,current,materialWorkspace,args);
    else if(action==='note-source')result=await locateNoteSource(ctx,current,materialWorkspace,args);
    else if(action==='note-word'){
      const note=await savedReviewFromSession(ctx,current,args);
      const exporter=ctx.tools.executable?.('mcp__qx_legal__export_case');
      if(!exporter)throw comparisonError('Word 导出工具尚未就绪，可稍后重试。',503);
      let expectedDigest=note.content_sha256;
      if(!expectedDigest&&typeof note.content==='string'&&!(note.start||note.next_start)&&
        (note.content_chars===undefined||note.content_chars===Array.from(note.content).length)){
        expectedDigest=createHash('sha256').update(note.content).digest('hex');
      }
      if(!/^[a-f0-9]{64}$/.test(expectedDigest))throw comparisonError('历史卡片只保留了部分正文。请重新读取这份意见后导出。',409);
      let receipt;
      try{
        receipt=unpackKnowledgeResult(await exporter.execute({case_id:note.case_id,note_ids:[note.id],
          audience:'internal',filename:'合同审查意见.docx',expected_note:{id:note.id,kind:note.kind,
            content_sha256:expectedDigest,citations:note.citations||[],warnings:note.warnings||[],source:note.source||''}
        },{signal:AbortSignal.timeout(120000),qxEvidenceSession:args.sessionId}));
      }catch{throw comparisonError('Word 导出未完成。请核对这份意见是否仍为当前记录，并检查磁盘后重试。',409);}
      if(!receipt)throw comparisonError('Word 导出未完成，请核对当前记录及磁盘后重试。',409);
      const workspace=materialWorkspace||current.root;
      const draft=typeof receipt.relative_path==='string'&&draftLocation(workspace,receipt.relative_path);
      if(receipt.case_id!==note.case_id||receipt.note_ids?.length!==1||receipt.note_ids[0]!==note.id||
        receipt.note_versions?.length!==1||receipt.note_versions[0]?.id!==note.id||
        receipt.note_versions[0].sha256!==expectedDigest||
        !draft||draft.key!==receipt.relative_path||draft.caseId&&draft.caseId!==note.case_id||
        !/^drafts\/(?:[^/]+\/)?[^/\\]+\.docx$/i.test(draft.key))throw comparisonError('导出记录与卡片版本不符，请重新读取意见。',409);
      const file=await confinedPath(workspace,draft.key);
      const bytes=await readFile(file.path);
      if(createHash('sha256').update(bytes).digest('hex')!==receipt.sha256)throw comparisonError('Word 已有变化，请重新导出。',409);
      result=new Response(bytes,{headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'cache-control':'no-store','x-content-type-options':'nosniff'}});
    }
    else{
      const directory=await confinedPath(current.root,args.path||'',{directory:true});
      result=await ctx.workspaceFiles.list(current.fileScope,directory.path);
      result={...result,entries:result.entries.filter(e=>!e.name.startsWith('.')&&(e.type==='directory'||(/\.(txt|md|docx?|pdf|rtf|odt)$/i.test(e.name)&&current.policy.allows(resolve(directory.path,e.name)))))};
      if(!directory.key){
        const indexed=await indexedContractPaths(current.root),seen=new Set(result.entries.map(e=>e.path||e.name));
        const parsedUploads=new Set(current.externalUploads.size?await indexedContractPaths(materialWorkspace,current.externalUploads.values()):[]);
        for(const path of [...indexed,...current.binding.paths||[]]){
          let file;try{file=await current.resolveFile(path);}catch{continue;}
          const selectionPath=file.selectionPath||file.key;
          if(!/\.(txt|md|docx?|pdf|rtf|odt)$/i.test(file.key)||seen.has(selectionPath)||(!file.selectionPath&&!current.policy.allows(file.path)))continue;
          if(result.entries.length>=1000){result.truncated=true;break;}
          seen.add(selectionPath);result.entries.push({name:file.key.split('/').at(-1),path:selectionPath,type:'file',indexed:file.selectionPath?parsedUploads.has(file.key):indexed.includes(file.key)});
        }
      }
    }
    if((await scope(args.sessionId)).scopeKey!==current.scopeKey)throw Object.assign(comparisonError('工作区、案件或材料归属已变化，请重新选择合同',409),{code:'SCOPE_CHANGED'});
    return result;
  }
  for(const action of ['context','list','compare','locate','analysis-draft','message-source','dossier-source','note-source','note-word'])ctx.connection.fetch.register({path:'/api/qx-compare/'+action,methods:['POST'],requestBody:'buffered',fetch:async request=>{
    try{
      const expected=new URL(request.url);if(request.headers.get('host'))expected.host=request.headers.get('host');
      if(request.headers.get('x-qx-compare')!=='1'||request.headers.get('origin')&&request.headers.get('origin')!==expected.origin)throw comparisonError('请从当前工作台操作',403);
      if(!request.headers.get('content-type')?.startsWith('application/json'))throw comparisonError('请求格式无效');
      const raw=await request.text();if(raw.length>16000)throw comparisonError('请求过大',413);
      const args=JSON.parse(raw);if(!args||typeof args!=='object'||Array.isArray(args))throw comparisonError('请求格式无效');
      const result=await execute(action,args);
      return result instanceof Response?result:json(result);
    }catch(error){return json({error:error.status?error.message:'对比未完成，请检查文件是否存在，或先在对话中读取并解析材料。',code:error.code==='SCOPE_CHANGED'?error.code:undefined},error.status||400);}
  }});
  ctx.connection.fetch.register({path:'/api/qx-compare/client.js',methods:['GET'],requestBody:'buffered',fetch:async()=>new Response(await readFile(new URL('./contract-compare-client.js',import.meta.url)),{headers:{'content-type':'text/javascript; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}})});
  ctx.tools.register({name:'contract_compare',description:'只读比较当前工作区的两份合同文字，返回增删及绑定原件摘要、页码或段落的引用。Office/PDF先用已有材料工具按original视图解析；部分结果不表示全文无差异。此工具不会生成或应用修订，批注和修订继续使用现有合同审查工具。',parameters:{type:'object',properties:{before:{type:'string'},after:{type:'string'},start:{type:'integer',minimum:0}},required:['before','after'],additionalProperties:false},output:{schema:{type:'string'},render:(_args,value)=>[{type:'text',text:value}]},isConcurrencySafe:()=>true,presentCall:()=>({card:'generic',kind:'read',title:'对比合同文字'}),execute:async(args,exec)=>{
    try{
      const result=await execute('compare',{...args,sessionId:exec.agent?.session?.id});const start=Number.isSafeInteger(args.start)&&args.start>=0?args.start:0;
      const changes=result.changes.slice(start,start+4).map(({before,after,facets})=>({
        before:before&&{...before,text:before.text.slice(0,800)},
        after:after&&{...after,text:after.text.slice(0,800)},
        facets
      }));
      const {rows,...summary}=result; // Full reading context belongs to the UI, not paginated model output.
      return JSON.stringify({...summary,changes,totalChanges:result.changes.length,nextStart:start+4<result.changes.length?start+4:null,note:'长段摘录最多800字符；完整对比及原文定位见工作台的合同对比入口。文字变化不是法律影响结论。'});
    }catch(error){throw comparisonError(error.status?error.message:'对比未完成，请先读取并解析材料');}
  }});
}
