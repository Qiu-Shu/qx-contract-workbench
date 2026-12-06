import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import leases from '../../desktop/directory-lease.cjs';
import {mkdir,realpath,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createContentWatch} from './core.mjs';
import {createConnectionStore} from './connection.mjs';
import {createXhsClient} from './xiaohongshu.mjs';
import {createXhsRuntime} from './xhs-runtime.mjs';
import {createSessionDelivery} from './session.mjs';
import {prepareContentWatch} from '../../scripts/prepare-content-watch.mjs';

export const name='qx-content-watch';
export const inject=['connection','agents','workspaceRegistry','qxKnowledge'];
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status});};
const json=(value,status=200)=>Response.json(value,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
async function body(request,signal){
  if(!request.headers.get('content-type')?.startsWith('application/json'))fail('需要 JSON 请求。',415);
  const reader=request.body?.getReader();if(!reader)fail('请求为空。');const parts=[];let bytes=0;
  const cancel=()=>{void reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  try{while(true){const {value,done}=await reader.read();if(signal.aborted)fail('拓客助手已停止。',503);if(done)break;bytes+=value.byteLength;if(bytes>16384){await reader.cancel();fail('请求过长，请缩短输入。',413);}parts.push(value);}}
  finally{signal.removeEventListener('abort',cancel);reader.releaseLock();}
  let result;try{result=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{fail('请求格式无效。');}
  if(!result||typeof result!=='object'||Array.isArray(result))fail('请求格式无效。');return result;
}

export async function installContentWatch(ctx,config={},dependencies={}){
  if(!config.workspace||!config.stateDir)throw Error('拓客助手需要明确的工作区与资料目录。');
  const stateDir=resolve(config.stateDir),workspace=resolve(config.workspace);
  await mkdir(stateDir,{recursive:true,mode:0o700});
  const canonical=await realpath(stateDir);
  const key=createHash('sha256').update(process.platform==='win32'?canonical.toLowerCase():canonical).digest('hex').slice(0,24);
  const name='qx-content-watch-'+key;
  const pipe=process.platform==='win32'?'\\\\.\\pipe\\'+name:process.platform==='linux'?'\0'+name:join(tmpdir(),name+'.sock');
  let owner;
  try{owner=await leases.claimPipes([pipe]);}
  catch(error){if(error.code==='EADDRINUSE')throw Error('此拓客资料目录已被另一个工作台使用。');throw error;}
  try{return await installOwner(ctx,{stateDir,workspace},dependencies,owner);}
  catch(error){await owner.close();throw error;}
}
async function installOwner(ctx,{stateDir,workspace},dependencies,owner){
  const connection=dependencies.connectionStore||await createConnectionStore({stateDir});
  const runtime=dependencies.runtime||createXhsRuntime({stateDir});
  const local=createXhsClient({authToken:()=>runtime.authToken});
  const api=dependencies.client?null:(await import('./justone.mjs')).createJustOneClient({token:()=>connection.token(),fetchImpl:dependencies.fetchImpl});
  const selected=()=>dependencies.client||(connection.status().provider==='justone'?api:local);
  const delivery=dependencies.sessionDelivery||createSessionDelivery(ctx,{workspace,stateDir});
  const ensureStarted=async()=>{if(connection.status().provider==='local-xhs')await runtime.ensureStarted();};
  const prepare=async()=>{
    if(connection.status().provider!=='local-xhs')return;
    await (dependencies.prepareComponent||prepareContentWatch)({stateDir});
    if(disposed)fail('拓客助手已停止。',503);
    await runtime.ensureStarted();
  };
  const service=await createContentWatch({stateDir,provider:()=>connection.status().provider,client:{checkLogin:options=>selected().checkLogin(options),
    loginQr:options=>selected().loginQr(options),collect:(profile,options)=>selected().collect(profile,options)},
    prepareDelivery:()=>delivery.prepare(),deliver:report=>delivery.deliver(report),draft:(report,item)=>delivery.draft(report,item),ensureStarted,prepare});
  let background=null,backgroundKind=null,disposed=false,mutating=false;
  ctx.provide?.('qxSelectedTopic',{resolve:service.selectedTopic,active:service.activeTopic,detach:service.detachTopic,search(input,sessionId){
    if(disposed||mutating){const message='工作台正在关闭或更新设置，请稍后重试。';throw Object.assign(Error(message),{safeMessage:message});}
    return service.collectForChat(input,sessionId);
  }});
  const activeRequests=new Set(),lifetime=new AbortController();
  const status=()=>({...service.status(),connection:connection.status(),
    ...(backgroundKind==='draft'?{scriptPending:true}:background?{status:'running'}:{})});
  const busy=()=>background||service.isBusy();
  function start(kind,task){
    if(busy())fail('正在处理，请稍后再试。',409);
    backgroundKind=kind;
    background=Promise.resolve().then(task).catch(()=>{}).finally(()=>{background=null;backgroundKind=null;});
    return json(status(),202);
  }
  function route(path,methods,handler){ctx.connection.fetch.register({path:'/api/qx-content-watch/'+path,methods,
    requestBody:methods.includes('POST')?'streaming':'buffered',fetch:async request=>{
      let held=false,finish;
      const done=new Promise(resolve=>{finish=resolve;});activeRequests.add(done);
      try{
        if(disposed)fail('拓客助手已停止，请重新打开工作台。',503);
        const expected=new URL(request.url),host=request.headers.get('host');if(host)expected.host=host;
        if(request.headers.get('x-qx-content-watch')!=='1'||(request.headers.get('origin')&&request.headers.get('origin')!==expected.origin))fail('请从工作台内操作。',403);
        if(request.method==='POST'){if(mutating)fail('设置正在保存，请稍后再试。',409);mutating=true;held=true;}
        const data=request.method==='POST'?await body(request,lifetime.signal):{};
        if(disposed)fail('拓客助手已停止。',503);
        return await handler(data);
      }catch(error){return json({error:error.status?error.message:'操作未完成，已有资料保留；请检查输入或稍后重试。'},error.status||400);}
      finally{if(held)mutating=false;activeRequests.delete(done);finish();}
    }});}
  route('status',['GET'],()=>json(status()));
  route('profile',['POST'],async data=>{
    if(busy())fail('正在整理，请完成后修改业务方向和目标客户。',409);
    if(data.platform!==undefined&&!['douyin','xiaohongshu'].includes(data.platform))fail('请选择小红书或抖音。');
    for(const [key,label] of [['practice','业务方向'],['targetClients','目标客户']])if(typeof data[key]!=='string'||!data[key].trim()||data[key].trim().length>500||data[key].includes('\0'))fail(label+'请填写 1–500 字。');
    await service.saveProfile(data);return json(status());
  });
  route('connection',['POST'],async data=>{
    if(busy())fail('正在整理，请完成后修改采集设置。',409);
    await connection.save(data);return json(status());
  });
  route('action',['POST'],async data=>{
    if(busy()&&data.action!=='pause')fail('正在处理，请稍后再试。',409);
    if(data.action==='run'){
      if(!service.status().profile)fail('请先填写业务方向和目标客户。');
      if(data.retryReportId!==undefined&&(typeof data.retryReportId!=='string'||!data.retryReportId||data.retryReportId.length>128))fail('请从已保存的报告重试。');
      return start('run',()=>service.run({retryReportId:data.retryReportId}));
    }
    if(data.action==='recover-topic'){
      await service.recoverTopic(data.token);
      return json(status());
    }
    if(data.action==='draft'){
      const report=service.status().lastReport;
      if(!report||data.reportId!==report.id||!report.items?.some(item=>item.id===data.itemId))fail('请从本期报告选择有效选题。');
      return start('draft',()=>service.draft(data));
    }
    if(['prepare','login'].includes(data.action)){
      if(service.status().profile?.platform==='douyin')fail('抖音搜集需要 JustOneAPI，请在采集设置中选择 API 方式。');
      if(connection.status().provider!=='local-xhs')fail('当前使用 API 采集，请在采集设置中更新 Token。');
    }
    if(data.action==='prepare')return start('prepare',()=>service.prepare());
    if(data.action==='login')return json({...await service.login(),connection:connection.status()});
    if(data.action==='check-login')await service.checkLogin();
    else if(data.action==='pause')await service.pause();
    else if(data.action==='resume')await service.resume();
    else fail('操作无效。');
    return json(status());
  });
  for(const [file,type] of [['client.js','text/javascript'],['panel.css','text/css']])ctx.connection.fetch.register({
    path:'/api/qx-content-watch/'+file,methods:['GET'],requestBody:'buffered',fetch:async()=>new Response(await readFile(new URL(file,import.meta.url)),
      {headers:{'content-type':type+'; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}})});
  let shutdown;
  function dispose(){
    if(shutdown)return shutdown;
    disposed=true;lifetime.abort();delivery.dispose();
    shutdown=(async()=>{
      await Promise.all([Promise.allSettled([...activeRequests,service.dispose(),background]),runtime.stop()]);
      await owner.close();
    })();
    return shutdown;
  }
  ctx.effect(()=>dispose,'qx-content-watch lifetime');
  return {status,dispose,whenIdle:async()=>{await background;},service};
}
export async function apply(ctx,config){await installContentWatch(ctx,config);}
