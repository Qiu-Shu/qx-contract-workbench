import {spawn} from 'node:child_process';
import {createWorkerClient, normalizeError} from './worker-client.mjs';
import {readFile,realpath} from 'node:fs/promises';
import {resolve,join,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {registerConversation} from './conversation.mjs';

export const name='qx-media';
export const inject=['connection','tools','systemPrompt','sessionQuery','webServer'];
const root=fileURLToPath(new URL('../../',import.meta.url));
const LIMIT=256*1024;
const actions=new Set(['status','list','save_profile','save_project','add_memory','confirm_memory','revoke_memory',
  'import_source','confirm_source','save_event','save_content','save_feedback','approve','submit','job','job_by_request','cancel','recommendations']);
const json=(value,status=200)=>Response.json(value,{status,headers:{'cache-control':'no-store'}});

function rejected(status,code,message,retryClass='user_action'){
  const detail={code,safe_message:message,retry_class:retryClass};
  return json({ok:false,error:message,detail},status);
}


export function apply(ctx,config={}){
  if(!config.workspace||!config.python)throw Error('新媒体需要配置工作区和 Python。');
  const resolveCredential = async () => (await ctx.credentials?.resolve('DEEPSEEK_API_KEY'))?.value || '';
  const client = createWorkerClient({resolveCredential, spawnWorker() {
    const args=['-X','utf8',join(root,'bridge/media_service.py'),'--workspace',resolve(config.workspace)];
    if(config.scraperPython) args.push('--scraper-python',config.scraperPython);
    return spawn(config.python,args,{cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe'],
      env:{...process.env,DEEPSEEK_API_KEY:'',PYTHONIOENCODING:'utf-8'}});
  }});
  const run = client.request;
  const externalKinds = new Set(['brief','script','shooting_plan','interview','source_search','source_fetch']);
  ctx.connection.fetch.register({path:'/api/qx-media/action',methods:['POST'],requestBody:'streaming',fetch:async request=>{
    try{
      const expected=new URL(request.url);if(request.headers.get('host'))expected.host=request.headers.get('host');
      if(request.headers.get('x-qx-media')!=='1'||(request.headers.get('origin')&&request.headers.get('origin')!==expected.origin))return rejected(403,'ACCESS_DENIED','请从本机工作台操作。');
      if(request.headers.get('content-type')?.split(';')[0]!=='application/json')return rejected(415,'CONTENT_TYPE','请求格式不正确。');
      if(Number(request.headers.get('content-length'))>LIMIT)return rejected(413,'BODY_TOO_LARGE','内容超过 256 KiB，请分段保存。');
      const reader=request.body?.getReader();if(!reader)return rejected(400,'EMPTY_BODY','没有请求内容。');
      const chunks=[];let size=0;
      try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>LIMIT){await reader.cancel();return rejected(413,'BODY_TOO_LARGE','内容过长，请分段保存。');}chunks.push(value);}}finally{reader.releaseLock();}
      const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if(Object.keys(value).some(k=>!['action','args'].includes(k))||!actions.has(value.action))return rejected(400,'UNKNOWN_ACTION','不支持此操作。');
      if(value.action==='submit' && externalKinds.has(value.args?.kind) && value.args.model_authorized===true){
        const key=await resolveCredential();
        return json({ok:true,result:await run('_submit_with_credential',{value:key,request:value.args})});
      }
      return json({ok:true,result:await run(value.action,value.args)});
    }catch(error){const detail=normalizeError(error);return json({ok:false,error:detail.safe_message,detail},error.status||400);}
  }});
  if(ctx.tools&&ctx.systemPrompt&&ctx.sessionQuery)registerConversation(ctx,run);
  ctx.connection.fetch.register({path:'/api/qx-media/panel',methods:['GET'],requestBody:'buffered',fetch:async()=>
    new Response(null,{status:303,headers:{location:'/', 'cache-control':'no-store'}})});
  for(const [route,file,mime] of [['client.js','client.js','text/javascript'],['style.css','style.css','text/css']]){
    ctx.connection.fetch.register({path:'/api/qx-media/'+route,methods:['GET'],requestBody:'buffered',fetch:async()=>
      new Response(await readFile(join(root,'plugins/media',file)),{headers:{'content-type':mime+'; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}})});
  }
  ctx.connection.fetch.register({path:'/api/qx-media/download',methods:['GET'],requestBody:'buffered',fetch:async request=>{
    try{
      const id=new URL(request.url).searchParams.get('id');if(!/^[a-f0-9-]{36}$/.test(id||''))return rejected(400,'INVALID_PACKAGE','内容包编号无效。');
      const result=await run('download',{id});const path=await realpath(result.path);
      const base=await realpath(join(config.workspace,'.qx-media','exports'));
      if(!path.startsWith(base+sep))return rejected(403,'ACCESS_DENIED','内容包路径无效。','none');
      return new Response(await readFile(path),{headers:{'content-type':'application/zip','content-disposition':`attachment; filename="media-${id}.zip"`,'cache-control':'no-store'}});
    }catch(error){const detail=normalizeError(error,'download');return json({ok:false,error:detail.safe_message,detail},error.status||400);}
  }});
  ctx.effect(()=>() => client.dispose(),'qx media worker cleanup');
}
