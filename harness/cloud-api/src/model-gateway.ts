import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { GatewayError, integer, object, prepare, price, uuid, type PlatformOptions, type Usage } from './platform-policy.ts';
import { admit, expireUnfinished, finish, recordProviderId, status, summary } from './usage-ledger.ts';

function error(reply:FastifyReply,http:number,code:string,extra={}) {
  const type=http===401?'authentication_error':http===403?'permission_error':http===429?'rate_limit_error':
    http>=500?'api_error':'invalid_request_error';
  return reply.code(http).send({type:'error',error:{type,code,message:code},code,...extra});
}
async function* events(body:ReadableStream<Uint8Array>){
  const reader=body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
  let pending='',data:string[]=[],size=0,name='',afterCR=false;
  try{
    for(;;){
      const part=await reader.read();if(part.done)break;
      pending+=decoder.decode(part.value,{stream:true});
      let start=0;
      for(let i=0;i<pending.length;i++){
        const ch=pending[i];
        if(afterCR){afterCR=false;if(ch==='\n'){start=i+1;continue;}}
        if(ch!=='\n'&&ch!=='\r')continue;
        const line=pending.slice(start,i);
        afterCR=ch==='\r';
        start=i+1;
        if(!line){
          if(data.length){
            const frame=JSON.parse(data.join('\n'));
            if(!object(frame)||typeof frame.type!=='string'||(name&&name!==frame.type))throw Error('invalid frame');
            yield frame;
          }
          data=[];size=0;name='';continue;
        }
        size+=line.length;if(size>1_048_576)throw Error('event too large');
        const p=line.indexOf(':'),field=p<0?line:line.slice(0,p),v=p<0?'':line.slice(p+1).replace(/^ /,'');
        if(field==='event')name=v;
        if(field==='data')data.push(v);
      }
      pending=pending.slice(start);
      if(size+pending.length>1_048_576)throw Error('event too large');
    }
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}

function count(v:unknown){if(!integer(v,0,10_000_000))throw Error('invalid usage');return v as number;}
function ref(v:unknown){return typeof v==='string' && /^[\w.-]{1,160}$/.test(v)?v:undefined;}
function watchUsage(model:string){
  let usage:Usage|undefined,stop=false,outputReported=false;
  const open=new Set<number>(),seen=new Set<number>();
  return (e:Record<string,any>)=>{
    if(e.type==='ping')return;
    if(e.type==='message_start'){
      const m=e.message;
      if(usage || !object(m) || m.model!==model || !object(m.usage))throw Error('invalid start');
      usage={input:count(m.usage.input_tokens),output:count(m.usage.output_tokens===undefined?0:m.usage.output_tokens),
        cacheRead:count(m.usage.cache_read_input_tokens===undefined?0:m.usage.cache_read_input_tokens),
        cacheWrite:count(m.usage.cache_creation_input_tokens===undefined?0:m.usage.cache_creation_input_tokens)};
      return;
    }
    if(!usage)throw Error('missing start');
    switch(e.type){
      case 'content_block_start':
        if(stop||!integer(e.index,0,65535)||seen.has(e.index)||!object(e.content_block))throw Error('invalid block');
        seen.add(e.index);open.add(e.index);return;
      case 'content_block_delta':
        if(!open.has(e.index)||!object(e.delta))throw Error('invalid delta');return;
      case 'content_block_stop':
        if(!open.delete(e.index))throw Error('invalid block stop');return;
      case 'message_delta':
        if(e.usage!==undefined){
          if(!object(e.usage))throw Error('invalid usage');
          if(e.usage.output_tokens!==undefined){const n=count(e.usage.output_tokens);if(n<usage.output)throw Error('decreasing usage');usage.output=n;outputReported=true;}
          if(e.usage.input_tokens!==undefined)usage.input=count(e.usage.input_tokens);
          if(e.usage.cache_read_input_tokens!==undefined)usage.cacheRead=count(e.usage.cache_read_input_tokens);
          if(e.usage.cache_creation_input_tokens!==undefined)usage.cacheWrite=count(e.usage.cache_creation_input_tokens);
        }
        if(typeof e.delta?.stop_reason==='string'&&e.delta.stop_reason)stop=true;
        return;
      case 'message_stop':
        if(open.size||!stop||!outputReported)throw Error('missing final usage');return usage;
      default: throw Error('unrecognized stream frame');
    }
  };
}
async function emit(reply:FastifyReply,frame:object & {type?:string},signal:AbortSignal){
  const res=reply.raw;
  if(res.destroyed || res.writableEnded)return;
  if(res.write('event: '+frame.type+'\ndata: '+JSON.stringify(frame)+'\n\n'))return;
  await new Promise<void>((resolve,reject)=>{
    const clear=()=>{res.off('drain',done);res.off('close',done);res.off('error',done);signal.removeEventListener('abort',aborted);};
    const done=()=>{clear();resolve();},aborted=()=>{clear();reject(Error('timeout'));};
    res.once('drain',done).once('close',done).once('error',done);
    signal.addEventListener('abort',aborted,{once:true});
    if(res.destroyed||res.writableEnded)done();else if(signal.aborted)aborted();
  });
}
export function modelRoutes(app:FastifyInstance,db:Pool,platform:Readonly<PlatformOptions>|undefined,
  identify:(req:FastifyRequest)=>Promise<string|undefined>){
  async function access(req:FastifyRequest){
    if(!platform)throw new GatewayError(503,'PLATFORM_MODEL_DISABLED');
    const id=await identify(req);if(!id)throw new GatewayError(401,'SESSION_REQUIRED');return id;
  }
  const handler=(fn:(req:FastifyRequest,reply:FastifyReply)=>Promise<unknown>)=>async(req:FastifyRequest,reply:FastifyReply)=>{
    try{return await fn(req,reply);}catch(e){
      if(e instanceof GatewayError)return error(reply,e.status,e.code);
      return error(reply,503,'GATEWAY_UNAVAILABLE');
    }
  };
  app.get('/api/usage',handler(async(req,reply)=>{
    const id=await access(req);await expireUnfinished(db);
    const w=await summary(db,id);return w||error(reply,403,'PLATFORM_NOT_ENTITLED');
  }));
  app.get('/models',handler(async(req,reply)=>{
    const id=await access(req);if(!await summary(db,id))return error(reply,403,'PLATFORM_NOT_ENTITLED');
    return {object:'list',data:[{id:platform!.model,object:'model',owned_by:'platform',context_length:platform!.maxInputTokens}]};
  }));
  app.get('/api/model-requests/:requestId',handler(async(req,reply)=>{
    const id=await access(req),key=uuid((req.params as {requestId:string}).requestId);await expireUnfinished(db);
    const value=await status(db,id,key);return value||error(reply,404,'UNKNOWN_REQUEST');
  }));
  app.post('/v1/messages',{bodyLimit:platform?.maxRequestBytes||32768},handler(async(req,reply)=>{
    const user=await access(req),p=platform!,key=uuid(req.headers['idempotency-key']);
    const input=prepare(req.body,p);
    const {wallet,existing}=await admit(db,user,key,input.digest,p.model,p.rateVersion,input.tariff,input.reserve,p.timeoutMs);
    if(existing)return error(reply,409,'REQUEST_ALREADY_EXISTS',existing);
    const signal=AbortSignal.timeout(p.timeoutMs),measure=watchUsage(p.model);
    let upstreamId:string|undefined,started=false;
    try{
      const upstream=await fetch(p.endpoint,{method:'POST',signal,redirect:'error',body:input.wire,headers:{
        'content-type':'application/json',accept:'text/event-stream','anthropic-version':'2023-06-01',
        'x-api-key':p.apiKey,
        ...(Array.isArray((req.body as {messages:any[]}).messages) &&
          (req.body as {messages:any[]}).messages.some(m=>Array.isArray(m.content)&&m.content.some((b:any)=>b.type==='tool_addition'||b.type==='tool_removal'))?
          {'anthropic-beta':'mid-conversation-tool-changes-2026-07-01'}:{})
      }});
      upstreamId=ref(upstream.headers.get('request-id')||upstream.headers.get('x-request-id'));
      if(upstreamId)await recordProviderId(db,wallet,key,upstreamId);
      if(!upstream.ok){
        await upstream.body?.cancel();
        const rejected=[400,401,402,403,404,413,422,429].includes(upstream.status);
        await finish(db,wallet,key,rejected?'released':'reconciliation_required',rejected?'upstream_rejected':'upstream_indeterminate',undefined,upstreamId);
        return error(reply,rejected?422:502,rejected?'UPSTREAM_REJECTED':'UPSTREAM_OUTCOME_UNKNOWN',{requestId:key});
      }
      if(!upstream.body||!upstream.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream'))throw Error('invalid stream');
      for await(const frame of events(upstream.body)){
        if(JSON.stringify(frame).includes(p.apiKey))throw Error('invalid upstream response');
        const usage=measure(frame);
        if(frame.type==='message_start'&&!upstreamId){
          upstreamId=ref(frame.message.id);
          if(upstreamId)await recordProviderId(db,wallet,key,upstreamId);
        }
        if(!started){
          reply.hijack();started=true;
          if(!reply.raw.destroyed)reply.raw.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store',
            'x-content-type-options':'nosniff','x-accel-buffering':'no','request-id':key});
        }
        if(usage){
          price(input.tariff,usage);
          await finish(db,wallet,key,'settled','provider_usage',usage,upstreamId);
          await emit(reply,frame,signal);reply.raw.end();return;
        }
        await emit(reply,frame,signal);
      }
      throw Error('stream ended early');
    }catch{
      // An outbound request may have reached and billed the provider. A lost browser is not a refund.
      await finish(db,wallet,key,'reconciliation_required','incomplete_provider_receipt',undefined,upstreamId).catch(()=>{});
      if(!started)return error(reply,502,'UPSTREAM_OUTCOME_UNKNOWN',{requestId:key});
      if(!reply.raw.destroyed&&!reply.raw.writableEnded)reply.raw.end('event: error\ndata: {"type":"error","error":{"type":"api_error","message":"UPSTREAM_OUTCOME_UNKNOWN"}}\n\n');
    }
  }));
}

