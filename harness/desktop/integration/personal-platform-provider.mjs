import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';
import {claimPlatformCall} from './personal-platform-calls.cjs';

export const name='qx-personal-platform';
export const inject=['llm','sessions','agents','sessionProjections'];

// UUIDv5 URL namespace. A restored session uses the same key without persisting its prompt or a token.
const namespace=Buffer.from('6ba7b8119dad11d180b400c04fd430c8','hex');
const requestStates=new Map([['dispatching','正在处理'],['settled','已结算'],['released','已释放预占'],['reconciliation_required','待核对']]);

async function requestState(relay,token,{key,signal}){
  const timeout=AbortSignal.timeout(10000);
  try{
    const response=await fetch(new URL('/api/model-requests/'+key,relay),{
      headers:{authorization:'Bearer '+token},signal:signal?AbortSignal.any([signal,timeout]):timeout,
      redirect:'error',cache:'no-store'
    });
    const record=await response.json();
    if(response.status===404&&record?.code==='UNKNOWN_REQUEST')return 'missing';
    if(response.ok&&record?.requestId===key&&requestStates.has(record.status))return record.status;
  }catch{/* Unavailable status cannot authorize another dispatch. */}
  return 'unknown';
}
function stepKey(session,boundary,rpcId) {
  const bytes=createHash('sha1').update(namespace).update(JSON.stringify(
    [name,session.id,rpcId,boundary.openTurnStartSeq,boundary.lastStepStartSeq])).digest().subarray(0,16);
  bytes[6]=(bytes[6]&15)|0x50;
  bytes[8]=(bytes[8]&63)|0x80;
  const hex=bytes.toString('hex');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}

// A stream is lazy. Bind each iterator operation so adapter-side projections may clone its options safely.
function scopedStream(storage,identity,next) {
  const iterator=storage.run(identity,()=>next()[Symbol.asyncIterator]());
  return {
    [Symbol.asyncIterator](){return this;},
    next(){return storage.run(identity,()=>iterator.next());},
    return(value){return storage.run(identity,()=>iterator.return?.(value)??{done:true,value});}
  };
}

export async function installPlatformProvider(ctx,env) {
  const raw=env.QX_PLATFORM_RELAY_URL,token=env.QX_PLATFORM_RELAY_TOKEN,model=env.QX_PLATFORM_MODEL;
  if(!raw&&!token&&!model)return;
  const relay=new URL(raw);
  if(relay.protocol!=='http:'||relay.hostname!=='127.0.0.1'||!relay.port||relay.origin!==raw||
      !token||!model||/[\r\n]/.test(token+model))throw Error('平台模型需要本机中继、会话凭证和指定模型。');
  // Cordis owns the process-local WeakSet behind isAgentLoopRequest. Use the same module as its agent loop.
  const load=specifier=>ctx.loader?.internal?.import
    ?ctx.loader.internal.import(specifier,ctx.loader.baseUrl??ctx.baseUrl,{})
    :import(specifier);
  const [{isAgentLoopRequest,LlmError},{DeepSeekAdapter,resolveAdapterOptions,catalogModelInfo},{z}]=await Promise.all([
    load('@deepseek-ai/dsh-llm'),load('@deepseek-ai/dsh-llm-deepseek'),load('zod')
  ]);
  const intent=await ctx.sessionProjections.register({
    key:'qxPersonalPlatformUserTurn',stateVersion:1,stateSchema:z.string().nullable(),init:()=>null,
    apply(previous,event){
      if(event.type==='turn/start'||event.type==='turn/end')return null;
      if(previous!==null||event.type!=='user/message')return previous;
      const source=event.data.source;
      return source?.kind==='user'&&typeof source.rpcId==='string'&&source.rpcId.length?source.rpcId:null;
    }
  });
  const active=new AsyncLocalStorage();
  const denied=()=>new LlmError('平台模型仅用于当前已选择的用户对话。','PLATFORM_CALL_NOT_AUTHORIZED');
  ctx.on('llm/stream',(options,next)=>{
    if(options.provider!==name)return next();
    if(options.model!==model||options.purpose||!isAgentLoopRequest(options)||!options.sessionId)throw denied();
    const session=ctx.sessions.get(options.sessionId);
    if(!session)throw denied();
    const route=session.requestHeader()?.config;
    const boundary=ctx.agents.turnBoundaryOf(session),rpcId=intent.stateOf(session);
    if(!rpcId||route?.provider!==name||route.model!==model||!Number.isSafeInteger(boundary.openTurnStartSeq)||
        !Number.isSafeInteger(boundary.lastStepStartSeq)||boundary.lastStepStartSeq<=boundary.openTurnStartSeq||
        boundary.lastStepBoundary?.kind!=='start'||boundary.lastStepBoundary.seq!==boundary.lastStepStartSeq)throw denied();
    return scopedStream(active,{key:stepKey(session,boundary,rpcId),signal:options.signal,session},next);
  });
  const options=resolveAdapterOptions({baseURL:relay.origin,maxTokens:4096,
    models:[{id:model,inputModalities:['text'],maxTokens:4096}],
    retryPolicy:{mode:'normal',maxRetries:0}});
  const adapter=new DeepSeekAdapter({
    providerName:'庭序个人平台',options:()=>options,resolveUserId:()=>'personal-desktop',
    discoverModels:async provider=>options.models.map(entry=>catalogModelInfo(provider,entry)),
    prepareExtensions:async()=>({fields:{},async accept(){}}),
    admit:(_connection,id)=>{if(id!==model)throw denied();},
    async resolveAuth(){
      const identity=active.getStore();
      if(!identity)throw denied();
      await ctx.sessions.flush(identity.session);
      const stop=state=>new LlmError('平台请求'+(requestStates.get(state)??(state==='missing'?'尚无记录':'状态未知'))+
        '，可联系维护者核对。请求编号 '+identity.key,'PLATFORM_REQUEST_UNCONFIRMED');
      const state=await requestState(relay,token,identity);
      if(state!=='missing')throw stop(state);
      // A cloud backup may predate this dispatch. Only a previously unseen local ID may leave the host.
      let claimed;
      try{claimed=claimPlatformCall(env.DSH_HOME,identity.key,identity.session.id);}
      catch{throw new LlmError('无法保存本地发送记录，本次未提交。请求编号 '+identity.key,'PLATFORM_INTENT_UNAVAILABLE');}
      if(!claimed)throw stop('reconciliation_required');
      return {
        headers:{Authorization:'Bearer '+token,'Idempotency-Key':identity.key},
        async onRequestError(){
          const outcome=await requestState(relay,token,identity);
          return stop(outcome==='missing'?'reconciliation_required':outcome);
        }
      };
    }
  });
  ctx.llm.registerAdapter([name],adapter);
}

export function apply(ctx){
  const {QX_PLATFORM_RELAY_URL,QX_PLATFORM_RELAY_TOKEN,QX_PLATFORM_MODEL,DSH_HOME}=process.env;
  delete process.env.QX_PLATFORM_RELAY_TOKEN;
  return installPlatformProvider(ctx,{QX_PLATFORM_RELAY_URL,QX_PLATFORM_RELAY_TOKEN,QX_PLATFORM_MODEL,DSH_HOME});
}

