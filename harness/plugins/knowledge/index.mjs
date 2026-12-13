import {answerEvents,answerOwner,answerReferences,checkContextAccess,consultedTool,lawTurnProject,recheckCurrentRead,savedEvidence} from './history.mjs';
import {lawAuditNotes,savedLawAudit} from '../../desktop/integration/knowledge-budget.mjs';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,realpath,lstat,rename,rm,rmdir} from 'node:fs/promises';
import {createWriteStream,createReadStream} from 'node:fs';
import {resolve,join,extname,basename,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Readable,Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {CONTENT_SESSION,CONTENT_PROJECT} from '../../desktop/integration/content-knowledge-scope.mjs';
import {materialCategory} from '../../desktop/integration/knowledge-materials.mjs';

export const name='qx-local-knowledge';
export const inject=['connection','sessionQuery'];
const formats=new Set('.txt .md .csv .tsv .json .html .htm .rtf .doc .docx .pdf .xls .xlsx .ppt .pptx .odt .ods .odp .png .jpg .jpeg .webp .gif .bmp .tif .tiff'.split(' '));
const identifier=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function apply(ctx,config={}){
  if(!config.workspace||!config.python)throw new Error('知识库需要配置 workspace 和 python。');
  const workspace=resolve(config.workspace),root=resolve(fileURLToPath(new URL('../../',import.meta.url)));
  const jobs=new Map(),children=new Set(),downloads=new Map();let disposed=false,indexQueue=Promise.resolve(),transferring=false,mutations=0;
  const json=(value,status=200)=>Response.json(value,{status,headers:{'cache-control':'no-store'}});
  function stop(child){
    if(!child.pid||child.exitCode!==null)return;
    // A parser runs below this worker; terminate only this owned process tree.
    if(process.platform==='win32'){
      const killer=spawn('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
      killer.on('error',()=>child.kill());
    }else child.kill();
  }
  function run(action,args={},project='*',signal){
    if(signal?.aborted)return Promise.reject(Error('读取已取消。'));
    if(disposed)return Promise.reject(new Error('知识库正在重新加载，请稍后重试。'));
    return new Promise((resolveResult,reject)=>{
      const child=spawn(config.python,[join(root,'bridge/knowledge.py'),'--workspace',workspace],{
        cwd:workspace,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONIOENCODING:'utf-8',QX_KB_LEGACY_DB:join(resolve(process.env.QX_INSTALL_DATA||process.env.DSH_HOME||process.cwd()),'.local','layered-knowledge.sqlite')}});
      children.add(child);let stdout='',ended=false;
      const abort=()=>{stop(child);finish(Error('读取已取消。'))};
      const finish=(error,value)=>{if(ended)return;ended=true;signal?.removeEventListener('abort',abort);clearTimeout(timer);children.delete(child);error?reject(error):resolveResult(value);};
      const timer=setTimeout(()=>{stop(child);finish(new Error('处理超时，原件保留。请稍后重试。'));},['index','backup','restore'].includes(action)?1800000:60000);
      signal?.addEventListener('abort',abort,{once:true});
      child.stdout.setEncoding('utf8');child.stdout.on('data',value=>{stdout+=value;if(stdout.length>4*1024*1024){stop(child);finish(new Error('返回内容过多，请缩小读取范围。'));}});
      child.stderr.resume();
      child.on('error',()=>finish(new Error('无法启动文档服务，请检查本机运行环境。')));
      child.stdin.on('error',()=>{});
      child.on('close',code=>{
        if(ended)return;
        if(code!==0)return finish(new Error('文档进程中断，原件保留。'));
        try{const data=JSON.parse(stdout.trim());data.ok?finish(null,data.result):finish(new Error(data.error||'知识库操作失败。'));}
        catch{finish(new Error('知识库返回异常。'));}
      });
      child.stdin.end(JSON.stringify({action,args,project}));
    });
  }
  function startIndex(id,project){
    if(jobs.has(id))return;
    const job=indexQueue.then(()=>run('index',{document_id:id},project)).catch(async error=>{
      if(!disposed)await run('set_state',{document_id:id,state:'error',error:error.message},project).catch(()=>{});
    }).finally(()=>jobs.delete(id));
    indexQueue=job;
    jobs.set(id,job);
  }
  // All routes use Harness's authenticated owner-only /api carrier.
  function route(path,methods,handler,requestBody='buffered'){
    ctx.connection.fetch.register({path:'/api/qx-knowledge/'+path,methods,requestBody,fetch:async request=>{
      let counted=false;
      try{
        if(request.method!=='GET'){
          const origin=request.headers.get('origin');
          const expected=new URL(request.url);
          // Harness replaces the URL authority with dsh.internal but preserves Host.
          if(request.headers.get('host'))expected.host=request.headers.get('host');
          if(request.headers.get('x-qx-knowledge')!=='1'||(origin&&origin!==expected.origin))return json({error:'请从本机知识库页面操作。'},403);
          if(transferring)return json({error:'正在备份或恢复，请完成后再修改资料。'},409);
          mutations++;counted=true;
        }
        const session=request.headers.get('x-qx-session')||new URL(request.url).searchParams.get('sessionId')||'';
        const scope=()=>session?ctx.serial('qx/knowledge/resolve-session',session):{project:'*',revision:0};
        const before=await scope();
        const lawReview=path==='law-turn-access'||path==='answer-check'||path==='answer-evidence'&&new URL(request.url).searchParams.get('reference')?.startsWith('LAW:');
        if(!before?.project||session===CONTENT_SESSION&&(before.project!==CONTENT_PROJECT||!lawReview))return json({error:'资料不在当前工作范围内。'},403);
        if(path==='upload'||path==='restore'){
          const expected=request.headers.get('x-qx-upload-scope');
          if(expected!==null&&expected!==uploadScope(session,before))return json({error:'工作归属已变化，请在当前工作重新选择文件。'},409);
        }
        const result=await handler(request,(action,args)=>run(action,args,before.project,request.method==='GET'?request.signal:undefined),before,session);
        const after=await scope();
        if(before.project!==after?.project||before.revision!==after?.revision)return json({error:'案件归属已变化。'},409);
        return result;
      }catch(error){return json({error:error.message||'知识库暂时不可用。'},error.status||400);}
      finally{if(counted)mutations--;}
    }});
  }
  const idFrom=url=>{const id=url.searchParams.get('id');if(!identifier.test(id||''))throw new Error('资料编号无效。');return id;};
  const integer=(url,key,fallback)=>{const n=Number(url.searchParams.get(key)??fallback);if(!Number.isSafeInteger(n)||n<0)throw new Error('分页参数无效。');return n;};
  const uploadScope=(session,scope)=>encodeURIComponent(JSON.stringify([session,scope.project,scope.revision]));
  // A large file may finish streaming after the session was reassigned.
  async function checkTransfer(request,session,initial){
    request.signal.throwIfAborted();
    if(!session)return;
    const current=await ctx.serial('qx/knowledge/resolve-session',session);
    if(current?.project!==initial.project||current.revision!==initial.revision)
      throw Object.assign(Error('工作归属已变化，文件未导入。请在当前工作重新选择。'),{status:409});
  }
  route('documents',['GET'],async (request,run,scope,session)=>{
    const url=new URL(request.url),data=await run('list',{offset:integer(url,'offset',0),limit:50,archived:url.searchParams.get('archived')==='1'});
    data.documents=data.documents.map(d=>({...d,busy:jobs.has(d.id),state:d.state==='indexing'&&!jobs.has(d.id)?'interrupted':d.state}));
    return json({...data,uploadScope:uploadScope(session,scope)});
  });
  route('search',['GET'],async (request,run)=>{
    const u=new URL(request.url);return json(await run('search',{query:u.searchParams.get('q')||'',category:u.searchParams.get('category')||'',offset:integer(u,'offset',0)}));
  });
  route('read',['GET'],async (request,run)=>{const u=new URL(request.url);return json(await run('read',{document_id:idFrom(u),start:integer(u,'start',0)}));});
  route('citation',['GET'],async (request,run)=>json(await run('citation',{reference:new URL(request.url).searchParams.get('reference')||'',preview:new URL(request.url).searchParams.get('preview')==='row'})));
  async function checkEvidence(events,session,seq,reference,run,sameTurn=false,preview=false){
    if(session===CONTENT_SESSION&&!reference.startsWith('LAW:'))throw Error('内容运营会话只可核对公开法库引文。');
    const saved=savedEvidence(events,session,seq,reference,{sameTurn});
    const args=saved.action==='history'?{receipt:saved.receipt,text:saved.text,preview}:{receipt:saved.receipt};
    const result=await run(saved.action,args);
    if(result.text!==saved.text||saved.quotes.some(quote=>!result.text.includes(quote)))throw Error('固定版本原文核验失败。');
    return {...result,citedQuotes:saved.quotes,claim_support:'unverified'};
  }
  async function recordedOwner(events,session,seq){
    const stored=await ctx.serial('qx/knowledge/load-answer-check',{session,messageSeq:seq});
    if(ctx.sessionQuery.readSession){
      const raw=await ctx.sessionQuery.readSession(session);
      if(raw.session?.id!==session||!Number.isSafeInteger(raw.inheritedEventCount)||seq<raw.inheritedEventCount)
        throw Object.assign(Error('会话原始记录的归属无法核对。'),{status:403});
      const selected=events.find(e=>e.seq===seq&&e.type==='assistant/message');
      const recorded=raw.events.find(e=>e.seq===seq&&e.type==='assistant/message');
      if(!recorded||!selected||recorded.data.message.id!==selected.data.message.id||recorded.data.turn!==selected.data.turn)
        throw Object.assign(Error('已保存回答的位置无法核对。'),{status:403});
      events=raw.events.filter(e=>e.seq>=raw.inheritedEventCount);
    }
    return answerOwner(events,session,seq,stored);
  }
  async function authorizeAnswer(events,session,seq,scope){
    const ownership=await recordedOwner(events,session,seq);
    if(ownership.project?ownership.project!==scope.project:ownership.lawAnswer)
      throw Object.assign(Error('这份历史依据不在当前可核对的案件范围内。'),{status:403});
    return ownership;
  }
  route('answer-evidence',['GET'],async (request,run,scope,session)=>{
    const u=new URL(request.url),seq=integer(u,'messageSeq',-1);
    if(!session||seq<0)return json({error:'请选择已保存回答中的引文。'},409);
    const events=await answerEvents(ctx.sessionQuery,session,seq,request.signal);
    await authorizeAnswer(events,session,seq,scope);
    return json(await checkEvidence(events,session,seq,u.searchParams.get('reference')||'',run,false,u.searchParams.get('preview')==='row'));
  });
  async function assess(events,session,seq,run,signal){
    const answer=events.find(e=>e.seq===seq&&e.type==='assistant/message'&&e.data?.message?.role==='assistant');
    if(!answer)throw Object.assign(Error('已保存回答不可用。'),{status:409});
    const text=answer.data.message.content.filter(b=>b.type==='text').map(b=>b.text).join('\n');
    const references=answerReferences(text),matched=[],missing=[];
    for(const reference of references.keys()){
      if(signal?.aborted)throw Error('读取已取消。');
      if(matched.length+missing.length>=64){missing.push({reason:'本回答引用超过一次核对上限。'});break;}
      try{
        const value=await checkEvidence(events,session,seq,reference,run,true);
        if(value.citedQuotes.length)matched.push({reference,quote_matched:true,claim_support:'unverified'});
        else missing.push({reference,reason:'回答未在引用旁提供可逐字核验的原句。'});
      }catch(error){missing.push({reference,reason:error.message});}
    }
    if(!references.size&&events.some(e=>e.type==='tool/call'&&e.data?.turn===answer.data.turn&&
        e.seq<seq&&consultedTool(e.data.name)))missing.push({code:'citation_missing',reason:'本轮查阅了法规或资料库，回答没有提供可核对的固定版本引用。正文待复核。'});
    return {messageSeq:seq,matched,missing};
  }
  route('answer-check',['GET'],async (request,run,scope,session)=>{
    const seq=integer(new URL(request.url),'messageSeq',-1);
    if(!session||seq<0)return json({error:'缺少已保存回答。'},409);
    const events=await answerEvents(ctx.sessionQuery,session,seq,request.signal);
    await authorizeAnswer(events,session,seq,scope);
    const check=await assess(events,session,seq,run,request.signal);
    const gap=check.missing.find(item=>item.code==='citation_missing');
    if(gap){
      const audit=savedLawAudit(events,session,seq,scope);
      const messages=events.filter(e=>e.seq<=seq).map(e=>e.data.message??(e.type==='user/message'?e.data:null)).filter(Boolean);
      if(audit&&await checkContextAccess(contextAccess,{sessionId:session,scope,messages,signal:request.signal}))
        gap.reason+=' '+lawAuditNotes(audit).join(' ');
    }
    return json(check);
  });
  ctx.on?.('qx/knowledge/recheck-read',request=>recheckCurrentRead(ctx.sessionQuery,
    session=>ctx.serial('qx/knowledge/resolve-session',session),run,request,
    turn=>lawTurnProject(ctx.sessionQuery,request.sessionId,turn,contextAccess,request.signal)));
  ctx.on?.('qx/knowledge/adopt-library',async({session,from,project,documents})=>{
    const binding=await ctx.serial('qx/knowledge/resolve-session',session);
    if(binding?.project!==project)throw Error('资料关联时案件范围已变化。');
    return run('adopt_library',{previous:from,documents},project);
  });
  ctx.on?.('qx/knowledge/export-proof',async({session,args,signal})=>{
    const binding=await ctx.serial('qx/knowledge/resolve-session',session);
    if(binding?.project!==args.case_id)throw Error('只可导出当前会话案件的已存意见。');
    const notes=await run('case_export_targets',{case_id:args.case_id,note_ids:args.note_ids,audience:args.audience},binding.project,signal);
    const proof={project:binding.project,notes:{}};
    if(!notes.length)return proof;
    const surface=await ctx.sessionQuery.readSurface(session);
    const answers=surface.events.filter(e=>e.type==='assistant/message'&&e.data?.message?.role==='assistant')
      .map(e=>({seq:e.seq,refs:answerReferences(e.data.message.content.filter(b=>b.type==='text').map(b=>b.text).join('\n'))})).reverse();
    for(const note of notes){
      const refs=answerReferences(note.content);
      const labels={};
      if(!refs.size)throw Error('已保存笔记中的引用缺少可核对的原句。');
      for(const [reference,quotes] of refs){
        const sources=answers.filter(a=>quotes.length&&quotes.every(q=>a.refs.get(reference)?.includes(q)));
        if(!sources.length)throw Error('笔记引文与本会话已保存回答的逐字引句不一致。');
        let verified=false;
        for(const source of sources){
          const events=await answerEvents(ctx.sessionQuery,session,source.seq,signal,surface);
          try{await authorizeAnswer(events,session,source.seq,binding);}
          catch(e){if(e.status===403)continue;throw e;}
          const read=await checkEvidence(events,session,source.seq,reference,(action,data)=>run(action,data,binding.project,signal),true);
          const law=read.native_ref;
          if(reference.startsWith('LAW:')&&law?.title)
            labels[reference]='《'+law.title.replace(/^《(.+)》$/,'$1')+'》'+(law.article||'');
          else if(reference.startsWith('KB:')&&Number.isSafeInteger(read.ordinal)){
            const title=args.audience!=='client'&&read.title||'资料引用';
            labels[reference]=title+' · 片段 '+(read.ordinal+1);
          }
          verified=true;break;
        }
        if(!verified)throw Error('已保存回答的案件归属无法核对。');
      }
      proof.notes[note.id]=note.content_sha256;
      if(Object.keys(labels).length)(proof.labels??={})[note.id]=labels;
    }
    const after=await ctx.serial('qx/knowledge/resolve-session',session);
    if(after?.project!==binding.project||after.revision!==binding.revision)throw Error('核验导出时案件归属已变化。');
    return proof;
  });
  const contextAccess={
    get query(){return ctx.sessionQuery;},
    resolveScope:session=>ctx.serial('qx/knowledge/resolve-session',session),
    loadAnswer:(session,messageSeq)=>ctx.serial('qx/knowledge/load-answer-check',{session,messageSeq}),
    activeReadScope:async session=>(await ctx.serial('qx/knowledge/current-turn-audit',session))?.binding,
    checkDocuments:(project,documents,signal)=>run('check_access',{documents},project,signal),
    checkEntries:(project,entries)=>ctx.serial('qx/knowledge/derived-history-access',{project,entries}),
    checkpointCache:new WeakMap()
  };
  route('law-turn-access',['GET'],async(request,run,scope,session)=>{
    const turn=integer(new URL(request.url),'turn',-1);
    const owner=await lawTurnProject(ctx.sessionQuery,session,turn,contextAccess,request.signal);
    return owner&&owner===scope.project?json({turn,allowed:true}):json({error:'这轮资料不在当前可核对的案件范围内。'},403);
  });
  ctx.on?.('qx/knowledge/check-final-access',request=>checkContextAccess(contextAccess,request));
  ctx.on?.('agent/pre-step',async({agent,signal},next)=>{
    const session=agent?.session;
    if(!session?.id)return next();
    const allowed=await checkContextAccess(contextAccess,{sessionId:session.id,messages:session.deriveMessages(),signal},true);
    return allowed?next():{kind:'reject'};
  });
  const activeEvidence=new Map();
  ctx.on?.('session/event',(session,e)=>{
    if(e.type==='turn/end'){activeEvidence.delete(session.id);return;}
    if(e.type==='tool/call'&&consultedTool(e.data.name)||e.type==='assistant/message'&&
        e.data.message?.content?.some(b=>b.type==='text'&&/(?:KB|LAW):/.test(b.text)))activeEvidence.set(session.id,e.data.turn);
  });
  ctx.on?.('agent/turn-stopping',async({agent,turn,signal})=>{
    const session=agent?.session?.id;
    if(!session||activeEvidence.get(session)!==turn||signal?.aborted)return;
    const binding=await ctx.serial('qx/knowledge/resolve-session',session);
    if(!binding?.project)return;
    const surface=await ctx.sessionQuery.readSurface(session);
    const answer=surface.events.findLast(e=>e.type==='assistant/message'&&e.data?.turn===turn&&
      e.data.message?.content?.some(b=>b.type==='text'&&b.text.trim()));
    if(!answer)return;
    const events=await answerEvents(ctx.sessionQuery,session,answer.seq,signal,surface);
    let original;
    try{original=await recordedOwner(events,session,answer.seq);}
    catch{return;} // A conflicting or unbound historical notice cannot establish a new answer owner.
    const live=(await ctx.serial('qx/knowledge/current-turn-audit',session))?.binding;
    if(activeEvidence.get(session)!==turn||signal?.aborted||live&&
       (live.project!==binding.project||live.revision!==binding.revision))return;
    const owner=original.project||live?.project;
    if(!owner||owner!==binding.project)return;
    let result;
    try{
      result=await assess(events,session,answer.seq,(action,args)=>run(action,args,binding.project,signal),signal);
    }catch(error){if(signal?.aborted)return;result={messageSeq:answer.seq,matched:[],missing:[{reason:error.message}]};}
    const after=await ctx.serial('qx/knowledge/resolve-session',session);
    if(after?.project!==binding.project||after.revision!==binding.revision||activeEvidence.get(session)!==turn||signal?.aborted)return;
    await ctx.serial('qx/knowledge/save-answer-check',{session,turn,answer:answer.data.message.id,project:binding.project,...result});
  });
  route('index',['POST'],async (request,run,scope,session)=>{const id=idFrom(new URL(request.url));await run('read',{document_id:id,start:0,limit:1});startIndex(id,scope.project);return json({id,state:'indexing'},202);});
  route('archive',['POST'],async (request,run,scope,session)=>{
    const u=new URL(request.url),id=idFrom(u);
    if(jobs.has(id))return json({error:'资料正在解析，请完成后再归档。'},409);
    return json(await run('archive',{document_id:id,archived:u.searchParams.get('restore')!=='1'}));
  });
  route('source',['GET'],async (request,run,scope,session)=>{
    const data=await run('source',{document_id:idFrom(new URL(request.url))});
    const base=await realpath(join(workspace,'knowledge')),file=await realpath(data.path);
    if(!file.startsWith(base+sep))throw new Error('原件路径不在知识库内。');
    return new Response(Readable.toWeb(createReadStream(file)),{headers:{'content-type':'application/octet-stream',
      'content-disposition':`attachment; filename*=UTF-8''${encodeURIComponent(data.title)}`,'cache-control':'no-store','x-content-type-options':'nosniff'}});
  });
  async function transferPath(id){
    let parent=await realpath(workspace);
    for(const part of ['knowledge','.qx-materials','transfers']){
      parent=join(parent,part);await mkdir(parent,{recursive:true});
      if((await lstat(parent)).isSymbolicLink()||(await realpath(parent))!==parent)throw new Error('备份目录不能是符号链接或联接。');
    }
    return join(parent,id+'.zip');
  }
  function beginTransfer(){
    if(jobs.size||mutations>1)throw new Error('资料正在上传或解析，请完成后再备份或恢复。');
    transferring=true;
  }
  async function discardDownload(id){
    const entry=downloads.get(id);if(!entry)return;
    downloads.delete(id);clearTimeout(entry.timer);await rm(entry.file,{force:true}).catch(()=>{});
  }
  route('backup',['POST'],async (_request,run,scope,session)=>{
    beginTransfer();const id=randomUUID();let file;
    try{
      file=await transferPath(id);
      const result=await run('backup',{destination:file});
      const timer=setTimeout(()=>void discardDownload(id),30*60*1000);timer.unref?.();
      downloads.set(id,{file,timer,session,scope,fingerprint:result.scope_fingerprint});
      return json({documents:result.documents,download:'/api/qx-knowledge/backup-download?id='+id+(session?'&sessionId='+encodeURIComponent(session):'')});
    }catch(error){if(file)await rm(file,{force:true}).catch(()=>{});throw error;}
    finally{transferring=false;}
  });
  route('backup-download',['GET'],async (request,run,scope,session)=>{
    const id=idFrom(new URL(request.url)),entry=downloads.get(id);
    if(!entry||entry.session!==session||entry.scope.project!==scope.project||entry.scope.revision!==scope.revision)return json({error:'备份下载已过期，请重新生成。'},404);
    if(await run('scope_fingerprint',{})!==entry.fingerprint){
      await discardDownload(id);return json({error:'可见资料已变化，请重新生成备份。'},409);
    }
    const file=await realpath(entry.file);
    if(file!==entry.file||(await lstat(entry.file)).isSymbolicLink())throw new Error('备份文件路径已变化。');
    return new Response(Readable.toWeb(createReadStream(file)),{headers:{'content-type':'application/zip',
      'content-disposition':`attachment; filename="knowledge-backup-${new Date().toISOString().slice(0,10)}.zip"`,
      'cache-control':'no-store','x-content-type-options':'nosniff'}});
  });
  route('restore',['POST'],async (request,run,scope,session)=>{
    if(!request.body)throw new Error('没有收到备份文件。');
    beginTransfer();let file;
    try{
      file=await transferPath(randomUUID());let bytes=0;
      const limit=new Transform({transform(chunk,encoding,callback){bytes+=chunk.length;callback(bytes>2*1024**3+16*1024**2?new Error('备份文件超过大小上限（2 GiB 加归档开销）。'):null,chunk);}});
      await pipeline(Readable.fromWeb(request.body),limit,createWriteStream(file,{flags:'wx'}),{signal:request.signal});
      await checkTransfer(request,session,scope);
      return json(await run('restore',{archive:file}));
    }finally{if(file)await rm(file,{force:true}).catch(()=>{});transferring=false;}
  },'streaming');
  route('upload',['POST'],async (request,run,scope,session)=>{
    const filename=decodeURIComponent(request.headers.get('x-qx-filename')||'');
    if(!filename||filename.length>180||basename(filename)!==filename||/[<>:"/\\|?*\x00-\x1f]/.test(filename)||/[. ]$/.test(filename)||/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(filename))throw new Error('文件名无效，请重命名后上传。');
    if(!formats.has(extname(filename).toLowerCase()))throw new Error('请上传文档、表格、PDF 或图片。');
    if(!request.body)throw new Error('没有收到文件内容。');
    const category=decodeURIComponent(request.headers.get('x-qx-category')||'')||materialCategory(filename);
    if(category.length>80)throw new Error('分类不超过 80 字。');
    const id=randomUUID();
    await mkdir(workspace,{recursive:true});const canonical=await realpath(workspace);
    let parent=canonical;
    for(const part of ['knowledge','documents',id]){
      parent=join(parent,part);await mkdir(parent,{recursive:true});
      if((await lstat(parent)).isSymbolicLink()||(await realpath(parent))!==parent)throw new Error('知识库目录不能是符号链接或联接。');
    }
    const temporary=join(parent,'.upload-part'),target=join(parent,filename);
    try{
      await pipeline(Readable.fromWeb(request.body),createWriteStream(temporary,{flags:'wx'}),{signal:request.signal});
      await checkTransfer(request,session,scope);
      await rename(temporary,target);
      const document=await run('register',{document_id:id,title:filename,category});
      let linkWarning;
      if(session)try{await ctx.serial('qx/knowledge/document',{session,scope,document:id,title:filename.slice(0,120)});}catch{linkWarning='资料已保存；工作归属正在变化，可在管理中关联，无需重复上传。';}
      startIndex(id,scope.project);return json({...document,state:'indexing',...linkWarning?{linkWarning}:{}},201);
    }catch(error){await rm(temporary,{force:true}).catch(()=>{});await rmdir(parent).catch(()=>{});throw error;}
  },'streaming');
  ctx.effect(()=>()=>{disposed=true;for(const child of children)stop(child);for(const id of downloads.keys())void discardDownload(id);},'qx knowledge worker cleanup');
}
