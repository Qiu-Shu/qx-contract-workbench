import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile,rename,open,unlink,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';

export const CACHE_TTL_MS=7*24*60*60*1000;
const safeError=(message,code)=>Object.assign(Error(message),{safeMessage:message,code});
const field=(value,label)=>{
  if(typeof value!=='string'||!value.trim()||value.trim().length>500||value.includes('\0'))throw safeError(`${label}请填写 1–500 字。`,'PROFILE_REQUIRED');
  return value.trim();
};
const fresh=()=>({version:1,profile:null,enabled:false,nextRunAt:null,lastRunAt:null,lastReport:null,seen:[],drafts:{},active:null,status:'unconfigured',message:'填写业务方向和目标客户，配置采集方式后开始整理。',login:null});
function platformOf(value){
  if(value===undefined||value==='xiaohongshu')return 'xiaohongshu';
  if(value==='douyin')return value;
  throw safeError('可选择小红书或抖音。','INVALID_PLATFORM');
}
const platformLabel=value=>platformOf(value)==='douyin'?'抖音':'小红书';
function queryKey(profile,provider){
  const parts=[provider,profile.practice,profile.targetClients];
  // Xiaohongshu already has a deployed key and seven-day cache.
  if(platformOf(profile.platform)==='douyin')parts.push('douyin');
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
// The two previous collectors wrote these fixed first lines into their source archives.
const legacyProviders=new Map([
  ['本期为近一周关键词搜索的精选样本，不代表全平台完整榜单；互动指标为采集时快照。','justone'],
  ['本期为近期搜索结果的精选样本，不代表全平台完整榜单。','local-xhs'],
]);
const apiErrors={
  TOKEN_REQUIRED:['token_required','请先在采集设置中保存 JustOneAPI Token。'],
  TOKEN_INVALID:['token_invalid','JustOneAPI 凭据已失效，请更新 Token 后重试。'],
  PLATFORM_PROVIDER:['provider_unavailable','抖音搜集需要 JustOneAPI，请在采集设置中选择 API 方式。'],
  RATE_LIMIT:['rate_limited','采集服务暂时限流，本轮已停止；请稍后手动重试。'],
  QUOTA_EXCEEDED:['quota_exceeded','采集服务今日额度已用完，请检查账户额度后恢复整理。'],
  BUDGET_EXCEEDED:['budget_exceeded','采集服务余额或 Token 预算不足，请检查账户后恢复整理。'],
  API_PERMISSION:['provider_unavailable','当前 Token 没有此接口权限，请检查 JustOneAPI 账户设置。'],
  PROVIDER_UNAVAILABLE:['provider_unavailable','采集服务暂不可用，本轮已停止；已有报告保留，请稍后重试。'],
};

function sourceReport(profile,items,warnings,at){
  const lines=[`# ${platformLabel(profile.platform)}拓客内容观察｜${new Date(at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}`,
    `业务方向：${profile.practice}`,`目标客户：${profile.targetClients}`,'',
    '以下为本轮实际采集内容；互动指标是采集时的快照。候选排序不代表全平台爆款榜。'];
  if(warnings.length)lines.push('',...warnings.map(w=>'采集说明：'+w));
  items.forEach((item,index)=>{
    const metrics=[['赞',item.likes],['评论',item.comments],['收藏',item.collected],['分享',item.shares]]
      .map(([label,value])=>label+'：'+(value==null?'未取得':value)).join('，');
    lines.push('',`## ${index+1}. ${item.title||'未取得标题'}`,item.url||'',
      `作者：${item.author||'未取得'}；发布时间：${item.publishedAt||'未取得'}；${metrics}`,
      `读取范围：${item.textCoverage||'标题简介'}`,(item.text||item.title||'未取得正文').slice(0,8000));
  });
  return lines.join('\n');
}

/** Durable single-user task. All model/network effects are injected at the boundary. */
export async function createContentWatch({stateDir,client,deliver,draft,provider=()=>'justone',prepareDelivery=async()=>{},ensureStarted=async()=>{},prepare=ensureStarted,clock=Date.now}={}){
  if(!stateDir||!client||!deliver)throw Error('拓客内容服务配置不完整。');
  const directory=resolve(stateDir),statePath=join(directory,'state.json'),lockPath=join(directory,'run.lock');
  await mkdir(join(directory,'reports'),{recursive:true,mode:0o700});
  let state;
  try{
    state=JSON.parse(await readFile(statePath,'utf8'));
    if(state.version!==1||!Array.isArray(state.seen))throw Error('invalid state');
  }catch(error){if(error.code==='ENOENT')state=fresh();else throw Error('拓客内容记录无法读取，原记录已保留，请先检查本机资料。');}
  let operation=null,chatQuery=null,disposed=false,scriptPending=false,lockNotice='';const lifetime=new AbortController();
  let stateIO=Promise.resolve();
  const withStateFile=action=>{
    const work=stateIO.then(action);
    stateIO=work.catch(()=>{});return work;
  };
  const persistState=async()=>{
    const temporary=statePath+'.'+randomUUID()+'.tmp';
    await writeFile(temporary,JSON.stringify(state)+'\n',{mode:0o600});await rename(temporary,statePath);
  };
  const save=()=>withStateFile(persistState);
  // Windows cannot replace a state file while our own reload still has it open.
  const reloadState=()=>withStateFile(async()=>{
    state=JSON.parse(await readFile(statePath,'utf8'));
    state.enabled=false;state.nextRunAt=null;
  });
  async function liveOwner(){
    try{const owner=JSON.parse(await readFile(lockPath,'utf8'));if(!Number.isSafeInteger(owner.pid)||owner.pid<1)return false;process.kill(owner.pid,0);return true;}
    catch(error){return error.code==='EPERM';}
  }
  if(state.active&&!await liveOwner()){
    state.enabled=false;state.nextRunAt=null;state.status='error';state.message='上次整理中断，已有报告保留；请先核对整理会话，再手动整理。';state.active=null;await save();
  }else if(!state.active&&(state.enabled||state.nextRunAt!=null||state.status==='paused')){
    state.enabled=false;state.nextRunAt=null;
    if(['ready','paused'].includes(state.status)){state.status=state.profile?'ready':'unconfigured';state.message='按需整理已就绪。';}
    await save();
  }
  function cacheInfo(entry,at=clock()){
    if(!entry||!Number.isFinite(entry.collectedAt)||at<entry.collectedAt||at-entry.collectedAt>=CACHE_TTL_MS)return null;
    return {collectedAt:entry.collectedAt,expiresAt:entry.collectedAt+CACHE_TTL_MS,empty:entry.empty===true};
  }
  function snapshot(){
    const entry=state.profile&&state.cacheEntries?.[queryKey(state.profile,provider())],cache=cacheInfo(entry);
    return structuredClone({profile:state.profile&&{...state.profile,platform:platformOf(state.profile.platform)},enabled:false,nextRunAt:null,lastRunAt:state.lastRunAt,cache,
      lastReportHistorical:!!state.lastReport&&(!cache||entry.id!==state.lastReport.id),
      status:lockNotice?'error':state.status,message:lockNotice||state.message,sessionId:'qx-content-watch',lastReport:state.lastReport,login:state.login,scriptPending,...(state.selectedTopic?.phase==='pending'?{topicRecovery:recoveryToken(state.selectedTopic)}:{})});
  }
  function failure(error,platform=state.profile?.platform){
    if(error.code==='COLLECTION_FAILED'){
      state.status='provider_unavailable';state.login=null;
      state.message=`JustOneAPI 已收到请求，但${platformLabel(platform)}采集失败（301）。本轮已停止，请稍后手动重试。`;
    }else if(error.code==='MODEL_REQUIRED'){
      state.status='model_required';state.message='请先在工作台选择并配置摘要模型，再点击立即整理或恢复整理。';
    }else if(apiErrors[error.code]){
      [state.status,state.message]=apiErrors[error.code];state.login=null;
    }else if(error.code==='LOGIN_REQUIRED'){
      state.status='login_required';state.login={loggedIn:false};state.message='小红书登录已失效或尚未连接，请重新扫码，再检查连接。';
    }else if(['COMPONENT_MISSING','UNAVAILABLE','COMPONENT_UNAVAILABLE','COMPONENT_NOT_READY'].includes(error.code)){
      state.status='unavailable';state.message='小红书连接组件未就绪，请准备组件后重新连接。';
    }else{
      state.status='error';state.message='本次整理未完成，已有资料已保留。请检查采集设置或工作台会话后手动重试。';
    }
  }
  async function inspectLogin(platform=state.profile?.platform){
    if(platform==='douyin'&&provider()!=='justone')throw safeError(apiErrors.PLATFORM_PROVIDER[1],'PLATFORM_PROVIDER');
    await ensureStarted();const login=await client.checkLogin({signal:lifetime.signal});
    state.login={loggedIn:login.loggedIn===true,...(typeof login.verified==='boolean'?{verified:login.verified}:{}),...(typeof login.username==='string'?{username:login.username.slice(0,100)}:{})};
    if(!state.login.loggedIn)throw Object.assign(Error('login required'),{code:'LOGIN_REQUIRED'});
    return state.login;
  }
  async function acquire(){
    lockNotice='';
    for(let attempt=0;attempt<2;attempt++){
      let handle;
      try{
        handle=await open(lockPath,'wx',0o600);
        try{await handle.writeFile(JSON.stringify({pid:process.pid}));return handle;}
        catch(error){await handle.close();await unlink(lockPath).catch(()=>{});throw error;}
      }catch(error){
        if(error.code!=='EEXIST')throw error;
        let raw,info;try{raw=await readFile(lockPath,'utf8');info=await stat(lockPath);}catch(e){if(e.code==='ENOENT')continue;throw e;}
        let owner;try{owner=JSON.parse(raw);}catch{}
        if(Number.isSafeInteger(owner?.pid)&&owner.pid>0){
          try{process.kill(owner.pid,0);return null;}catch(e){if(e.code!=='ESRCH')return null;}
        }else{
          // Give a concurrently initializing owner time to finish writing its PID.
          lockNotice='整理任务锁尚在确认，请稍后手动重试。';
          if(Date.now()-info.mtimeMs<60000)return null;
        }
        // Do not remove a lock replaced or completed since it was inspected.
        try{const current=await stat(lockPath);
          if(current.ino!==info.ino||current.mtimeMs!==info.mtimeMs||await readFile(lockPath,'utf8')!==raw)return null;
          await unlink(lockPath);lockNotice='';
        }catch(e){if(e.code!=='ENOENT')throw e;}
      }
    }
    return null;
  }
  async function readSources(id,profile,method){
    if(typeof id!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))throw Error('INVALID_REPORT');
    const report=JSON.parse(await readFile(join(directory,'reports',id+'.json'),'utf8'));
    if(report.id!==id||!Array.isArray(report.items)||report.profile?.practice!==profile.practice||
      report.profile?.targetClients!==profile.targetClients||platformOf(report.profile?.platform)!==platformOf(profile.platform)||
      (method&&report.provider&&report.provider!==method))throw Error('INVALID_REPORT');
    return report;
  }
  function reportSummary(report,content,entry){
    return {id:report.id,title:'本期'+platformLabel(report.profile.platform)+'内容观察',createdAt:report.createdAt,profile:report.profile,provider:report.provider,
      path:join(directory,'reports',report.id+'.md'),content,pending:entry.pending===true,submitted:entry.submitted===true,
      items:report.items.map(({id,title,url})=>({id,title,url}))};
  }
  async function runImpl({chat=false,profile:requested,retryReportId}={}){
    if(disposed)throw safeError('拓客内容服务已停止，请重新打开工作台。');
    const lock=await acquire();
    if(!lock){if(chat)throw safeError('另一项整理正在进行，请稍后重试。');return snapshot();}
    let panelStatus;
    try{
      try{await reloadState();}catch(error){if(error.code!=='ENOENT')throw error;}
      const saved=requested||state.profile;
      if(!saved)return snapshot();
      const profile={...saved,platform:platformOf(saved.platform)},label=platformLabel(profile.platform);
      const startedAt=clock(),method=provider(),key=queryKey(profile,method);
      if(chat&&(!state.profile||queryKey(state.profile,method)!==key)){
        const {status,message,login,lastRunAt}=state;panelStatus={status,message,login,lastRunAt};
      }
      if(profile.platform==='douyin'&&method!=='justone')throw safeError(apiErrors.PLATFORM_PROVIDER[1],'PLATFORM_PROVIDER');
      const last=state.lastReport;
      let previous=state.cacheEntries?.[key],legacyRetry=false;
      const pendingLegacy=last?.pending===true&&last.submitted===false;
      if(!previous&&(pendingLegacy||(last?.submitted===true&&cacheInfo({collectedAt:last.createdAt},startedAt)))&&(!last.provider||last.provider===method)&&
          last.profile?.practice===profile.practice&&last.profile?.targetClients===profile.targetClients&&platformOf(last.profile?.platform)===profile.platform){
        const archive=await readSources(last.id,profile);
        const originalProvider=archive.provider||last.provider||legacyProviders.get(archive.warnings?.[0]);
        if(originalProvider===method&&archive.createdAt===last.createdAt&&archive.items.length){
          previous={id:last.id,collectedAt:archive.createdAt,empty:false,submitted:last.submitted,pending:last.pending===true,seen:[...state.seen]};
          state.cacheEntries??={};state.cacheEntries[key]=previous;
        }else if(!originalProvider&&pendingLegacy&&retryReportId===last.id)legacyRetry=true;
      }
      const freshEntry=cacheInfo(previous,startedAt);
      const retryEntry=previous?.pending&&previous.submitted===false&&(freshEntry||retryReportId===previous.id)?previous:null;
      const retryId=!chat&&(retryEntry?.id||(legacyRetry&&last.id));
      if(retryReportId!==undefined&&retryId!==retryReportId)throw Error('STALE_REPORT');
      let entry=previous,report;const reused=Boolean(freshEntry||retryId);
      if(reused){
        report=await readSources(retryId||entry.id,profile,method);
        if(!entry)entry={id:report.id,collectedAt:report.createdAt,empty:!report.items.length,pending:true,submitted:false};
      }
      if(!reused){
        const id=randomUUID();state.active={id,phase:'collecting',startedAt};state.status='running';state.message='正在搜集本次请求的'+label+'内容…';await save();
        await inspectLogin(profile.platform);
        if(!chat)await prepareDelivery();
        const seen=previous?.seen||(!state.cacheEntries&&profile.platform==='xiaohongshu'&&state.profile&&queryKey(state.profile,method)===key?state.seen:[]);
        const result=await client.collect(profile,{signal:lifetime.signal,seenIds:[...seen]});
        if(disposed)throw Error('service disposed');
        if(!Array.isArray(result?.items))throw Error('INVALID_COLLECTION');
        const unique=new Map(),seenIds=new Set(seen);
        for(const item of result.items){
          const published=typeof item?.publishedAt==='string'?Date.parse(item.publishedAt):NaN;
          if(Number.isFinite(published)&&(published<startedAt-CACHE_TTL_MS||published>startedAt+24*60*60*1000))continue;
          if(item&&typeof item.id==='string'&&item.id&&!seenIds.has(item.id)&&!unique.has(item.id))unique.set(item.id,item);
        }
        const items=[...unique.values()].slice(0,6),collectedAt=clock();
        report={id,createdAt:collectedAt,profile,provider:method,items,warnings:(result.warnings||[]).slice(0,10)};
        entry={id,collectedAt,empty:!items.length,pending:!chat&&items.length>0,submitted:false,seen:[...new Set([...seen,...items.map(item=>item.id)])].slice(-10000)};
        await writeFile(join(directory,'reports',id+'.json'),JSON.stringify(report)+'\n',{mode:0o600});
        if(items.length)await writeFile(join(directory,'reports',id+'.md'),sourceReport(profile,items,report.warnings,collectedAt)+'\n',{mode:0o600});
        state.cacheEntries??={};state.cacheEntries[key]=entry;
        if(state.login?.verified===false)state.login.verified=true;
        state.lastRunAt=collectedAt;
      }
      const {id,items,createdAt}=report,warnings=report.warnings||[];
      const content=items.length?sourceReport(profile,items,warnings,createdAt):'本次在'+label+'未找到新增相关内容。';
      // Persist acquired sources before crossing a model or chat delivery boundary.
      if(items.length&&(!chat||(state.profile&&queryKey(state.profile,method)===key))){
        const archived=await readFile(join(directory,'reports',id+'.md'),'utf8');
        state.lastReport=reportSummary(report,archived.trimEnd(),entry);
      }
      if(!reused||retryId){
        if(!legacyRetry){state.cacheEntries??={};state.cacheEntries[key]=entry;}
        await save();
      }
      if(!chat&&items.length&&(!reused||retryId)){
        if(retryId)await prepareDelivery();
        if(disposed)throw Error('service disposed');
        state.active={id,phase:'preparing-session',startedAt};await save();
        const path=state.lastReport.path;
        const markSubmitted=()=>{
          entry.submitted=true;state.lastReport.submitted=true;
          if(profile.platform==='xiaohongshu')state.seen=[...new Set([...state.seen,...items.map(item=>item.id)])].slice(-10000);
        };
        const delivered=await deliver({...report,content,path,onSubmitting:async({messageId})=>{
          state.active.phase='submitting';state.active.messageId=messageId;markSubmitted();await save();
        }});
        markSubmitted();
        if(delivered?.content){state.lastReport.content=delivered.content+'\n\n---\n\n'+content;await writeFile(path,state.lastReport.content+'\n',{mode:0o600});}
        entry.pending=state.lastReport.pending=delivered?.pending===true;
        state.message=entry.pending?'本期来源已保存并交给专用会话；请到会话查看整理进度。':'本期内容已整理到专用会话。';
      }else if(reused){
        state.message=items.length?'已复用七天内保存的'+label+'搜集结果。':'已复用七天内的'+label+'搜集结果，本次条件下没有新增相关内容。';
      }else state.message=items.length?'本次搜集的来源已保存，可在七天内复用。':'本次在'+label+'没有新增相关内容，结果已保存七天。';
      state.status=state.profile?'ready':'unconfigured';
      if(chat)return {profile,items,warnings,content,collectedAt:entry.collectedAt,expiresAt:entry.collectedAt+CACHE_TTL_MS,reused};
    }catch(error){
      failure(error,(requested||state.profile)?.platform);
      if(chat)throw safeError(state.message,error.code);
    }finally{
      if(panelStatus)Object.assign(state,panelStatus);
      state.active=null;try{await save();}finally{await lock.close();await unlink(lockPath).catch(()=>{});}
    }
    return snapshot();
  }
  function run({scheduled=false,retryReportId}={}){
    if(scheduled||!state.profile)return Promise.resolve(snapshot());
    if(operation)return operation.then(snapshot);
    operation=runImpl({retryReportId}).finally(()=>{operation=null;});return operation;
  }
  function collectOne(profile){
    const key=queryKey(profile,provider());
    if(operation){
      if(chatQuery!==key)throw safeError('正在处理另一项拓客请求，请稍后重试。','BUSY');
    }else{
      chatQuery=key;
      operation=runImpl({profile,chat:true}).finally(()=>{operation=null;chatQuery=null;});
    }
    return operation;
  }
  async function collectForChat(input={},sessionId){
    const sessionKey=typeof sessionId==='string'&&sessionId?createHash('sha256').update(sessionId).digest('hex'):null;
    const previous=(sessionKey&&state.chatProfiles?.[sessionKey])||state.profile;
    const profile={practice:field(input.practice??previous?.practice,'业务方向'),targetClients:field(input.targetClients??previous?.targetClients,'目标客户')};
    const selected=input.platforms!==undefined?input.platforms:input.platform===undefined?(previous?.platforms||[platformOf(previous?.platform)]):[input.platform];
    if(!Array.isArray(selected)||selected.length<1||selected.length>2||selected.some(value=>value===undefined)||
        new Set(selected).size!==selected.length||(input.platform!==undefined&&input.platforms!==undefined))throw safeError('可选择小红书、抖音或同时选择两个平台。','INVALID_PLATFORM');
    const platforms=selected.map(platformOf);
    let reply,successful;
    if(platforms.length===1){
      reply=await collectOne({...profile,platform:platforms[0]});successful=true;
    }else{
      const results=[];
      for(const platform of platforms){
        try{results.push({platform,ok:true,...await collectOne({...profile,platform})});}
        catch(error){
          const code=Object.hasOwn(apiErrors,error.code)||['COLLECTION_FAILED','BUSY'].includes(error.code)?error.code:undefined;
          results.push({platform,ok:false,error:error.safeMessage||'本次搜集未完成，请稍后重试。',...(code?{code}:{})});
        }
      }
      successful=results.some(result=>result.ok);reply={results};
    }
    if(successful&&sessionKey)await withStateFile(async()=>{
      const prior=state.chatProfiles?.[sessionKey];
      if(prior?.practice===profile.practice&&prior?.targetClients===profile.targetClients&&JSON.stringify(prior.platforms)===JSON.stringify(platforms))return;
      state.chatProfiles??={};state.chatProfiles[sessionKey]={...profile,platforms};
      await persistState();
    });
    return reply;
  }
  async function checkLoginImpl(){
    if(operation)return snapshot();
    try{await inspectLogin();state.status=state.profile?'ready':'unconfigured';state.message=state.login.verified===false?'已保存 API 凭据；首次整理时验证服务连接。':'小红书已连接。';}
    catch(error){failure(error);}await save();return snapshot();
  }
  async function draftImpl({reportId,itemId}={}){
    if(typeof draft!=='function')throw Error('拍摄稿会话尚未就绪。');
    if(typeof reportId!=='string'||reportId!==state.lastReport?.id||typeof itemId!=='string'||!state.lastReport.items?.some(item=>item.id===itemId))throw Error('请从本期报告选择有效选题。');
    const key=reportId+':'+itemId;


    const lock=await acquire();if(!lock)throw Error('正在整理，请稍后生成拍摄稿。');
    scriptPending=true;
    try{
      await reloadState();
      if(state.drafts?.[key]){
        await withStateFile(async()=>{
          const route=readRoute();
          if(route.phase==='pending'&&route.reportId===reportId&&route.itemId===itemId){
            await recoverPending(recoveryToken(route));
          }else state.message='此选题已交给会话，请到会话继续修改稿件。';
        });
        return snapshot();
      }
      const report=JSON.parse(await readFile(join(directory,'reports',reportId+'.json'),'utf8'));
      const item=report.items?.find(item=>item.id===itemId);if(report.id!==reportId||!item)throw Error('选题来源记录无效。');
      state.active={id:randomUUID(),phase:'draft-preparing',reportId,itemId};state.message='正在核对选题来源并生成口播与拍摄稿…';await save();
      const result=await draft({...report,onSubmitting:async({messageId})=>{
        await withStateFile(async()=>{
          state.active.phase='draft-submitting';state.active.messageId=messageId;
          const previousDrafts=state.drafts;
          state.drafts={...previousDrafts,[key]:{messageId,submittedAt:clock()}};
          state.drafts=Object.fromEntries(Object.entries(state.drafts).slice(-200));
          try{await writeRoute({reportId,itemId,messageId,phase:'pending'});}
          catch(error){state.drafts=previousDrafts;throw error;}
        });
      }},item);
      if(result?.content)await writeFile(join(directory,'reports',reportId+'-draft-'+report.items.indexOf(item)+'.md'),result.content+'\n',{mode:0o600});
      state.message=result?.pending?'拍摄稿已交给会话，请到会话查看进度并继续修改。':'口播与拍摄稿已生成，请到会话查看并核对来源。';
    }catch(error){failure(error);}
    finally{scriptPending=false;state.active=null;try{await save();}finally{await lock.close();await unlink(lockPath).catch(()=>{});}}
    return snapshot();
  }
  // Called only inside withStateFile. Deduplication and routing share state.json's atomic rename.
  async function writeRoute(route){
    const previous=state.selectedTopic;
    state.selectedTopic=route;
    try{await persistState();}
    catch(error){
      if(previous===undefined)delete state.selectedTopic;else state.selectedTopic=previous;
      throw error;
    }
  }
  function readRoute(){
    if(!Object.hasOwn(state,'selectedTopic'))return {phase:'detached'};
    const route=state.selectedTopic;
    if(route?.phase==='detached'&&Object.keys(route).length===1)return route;
    if(!['pending','admitted','manual'].includes(route?.phase)||typeof route.messageId!=='string'||!route.messageId||
        typeof route.itemId!=='string'||!route.itemId||typeof route.reportId!=='string'||!/^[a-f0-9-]{36}$/.test(route.reportId))
      throw Error('SELECTED_TOPIC_UNAVAILABLE');
    if(route.phase==='pending'&&state.drafts?.[route.reportId+':'+route.itemId]?.messageId!==route.messageId)
      throw Error('SELECTED_TOPIC_UNAVAILABLE');
    return route;
  }
  function recoveryToken(route){
    return createHash('sha256').update(JSON.stringify([route.reportId,route.itemId,route.messageId])).digest('hex');
  }
  async function recoverPending(token){
    const route=readRoute();
    if(route.phase!=='pending'||recoveryToken(route)!==token)throw Object.assign(Error('选题状态已更新，请刷新后重新选择。'),{status:409});
    await loadTopic(route);
    await writeRoute({...route,phase:'manual'});
    state.message='已恢复这条选题，请到会话继续修改稿件。';
  }
  async function loadTopic(route){
    const {reportId,itemId,messageId}=route;
    if(!/^[a-f0-9-]{36}$/.test(reportId)||!itemId||!messageId)throw Error('INVALID_SELECTED_REPORT');
    const report=JSON.parse(await readFile(join(directory,'reports',reportId+'.json'),'utf8'));
    const item=report.items?.find(item=>item.id===itemId);
    if(report.id!==reportId||!item?.title||!report.profile?.targetClients)throw Error('INVALID_SELECTED_REPORT');
    return {reportId,itemId,messageId,title:item.title,audience:report.profile.targetClients};
  }
  return {
    status:snapshot,isBusy:()=>!!operation,
    selectedTopic(sessionId,messageId){
      if(sessionId!=='qx-content-watch'||!messageId)return null;
      return withStateFile(async()=>{
        const route=readRoute();
        if(route.phase==='detached'||route.phase==='manual'||route.messageId!==messageId)return null;
        if(route.phase==='pending'){
          if(state.drafts?.[route.reportId+':'+route.itemId]?.messageId!==messageId)throw Error('INVALID_SELECTED_REPORT');
          const topic=await loadTopic(route);
          await writeRoute({...route,phase:'admitted'});return topic;
        }
        if(route.phase!=='admitted')throw Error('SELECTED_TOPIC_UNAVAILABLE');
        return loadTopic(route);
      });
    },
    recoverTopic(token){return withStateFile(()=>recoverPending(token));},
    activeTopic(sessionId){
      if(sessionId!=='qx-content-watch')throw Error('OUTSIDE_CONVERSATION');
      return withStateFile(async()=>{
        const route=readRoute();
        if(route.phase==='detached')return null;
        if(route.phase==='pending')throw Object.assign(Error('SELECTED_TOPIC_PENDING'),{code:'SELECTED_TOPIC_PENDING'});
        return loadTopic(route);
      });
    },
    detachTopic(sessionId,messageId){
      if(sessionId!=='qx-content-watch')throw Error('OUTSIDE_CONVERSATION');
      return withStateFile(async()=>{
        const route=readRoute();
        if(!['admitted','manual'].includes(route.phase)||route.messageId!==messageId)throw Error('SELECTED_TOPIC_CHANGED');
        await writeRoute({phase:'detached'});
      });
    },
    async saveProfile(input){
      if(operation)throw Error('正在整理，请完成后修改业务方向和目标客户。');
      const profile={practice:field(input.practice,'业务方向'),targetClients:field(input.targetClients,'目标客户'),platform:platformOf(input.platform===undefined?state.profile?.platform:input.platform)};
      state.profile=profile;state.enabled=false;state.nextRunAt=null;
      state.status='ready';state.message='业务方向和目标客户已保存，可以按需整理。';await save();return snapshot();
    },
    run,collectForChat,
    // Historical clients and restore checks may still ask for a scheduler tick.
    tick:async()=>snapshot(),pause:async()=>snapshot(),resume:async()=>snapshot(),
    checkLogin(){if(operation)return operation;operation=checkLoginImpl().finally(()=>{operation=null;});return operation;},
    draft(input){if(operation)return Promise.reject(Error('正在整理，请稍后生成拍摄稿。'));operation=draftImpl(input).finally(()=>{operation=null;});return operation;},
    async login(){
      if(operation)throw Error('正在整理，请稍后连接。');
      try{await ensureStarted();const qr=await client.loginQr();state.login={loggedIn:qr.isLoggedIn===true};state.message=qr.isLoggedIn?'小红书已连接，请检查连接后继续。':'请用本人小红书扫码，完成后点击检查连接。';state.status=qr.isLoggedIn?'ready':'login_required';await save();return {...snapshot(),qr};}
      catch(error){failure(error);await save();return snapshot();}
    },
    async prepare(){
      if(operation)return operation;
      operation=(async()=>{
        state.status='running';state.message='正在准备小红书连接组件，首次准备可能需要几分钟…';await save();
        try{await prepare();await inspectLogin();state.status=state.profile?'ready':'unconfigured';state.message='小红书连接组件已就绪。';}
        catch(error){failure(error);}await save();return snapshot();
      })().finally(()=>{operation=null;});return operation;
    },
    async dispose(){disposed=true;lifetime.abort();await operation?.catch(()=>{});},
  };
}
