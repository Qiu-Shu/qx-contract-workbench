import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,realpath,lstat,readFile,unlink} from 'node:fs/promises';
import {createReadStream,createWriteStream} from 'node:fs';
import {resolve,dirname,join,basename,extname,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {installRealname} from './realname.mjs';

export const name='qx-upload-privacy';
export const inject=['connection'];
const formats=new Set('.txt .md .csv .tsv .json .html .htm .rtf .doc .docx .pdf .xls .xlsx .ppt .pptx .odt .ods .odp .png .jpg .jpeg .webp .gif .bmp .tif .tiff'.split(' '));
const exportTypes=new Map([['docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document'],['pdf','application/pdf']]);
const root=resolve(fileURLToPath(new URL('../../',import.meta.url)));
const errorResponse=(error,status=400)=>Response.json({error},{status,headers:{'cache-control':'no-store'}});
function ownerRequest(request){
  const expected=new URL(request.url);
  if(request.headers.get('host'))expected.host=request.headers.get('host');
  return request.headers.get('x-qx-privacy')==='1'&&(!request.headers.get('origin')||request.headers.get('origin')===expected.origin);
}
function stop(child){
  if(!child.pid||child.exitCode!==null)return;
  if(process.platform==='win32')spawn('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'}).on('error',()=>child.kill());
  else child.kill();
}
export function runPrivacy(python,args,children=new Set(),signal){
  return new Promise((accept,reject)=>{
    if(signal?.aborted)return reject(new Error('已取消脱敏，原件未发送。'));
    const child=spawn(python,[join(root,'bridge/privacy.py')],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONIOENCODING:'utf-8'}});
    children.add(child);let output='',settled=false;
    const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);children.delete(child);error?reject(error):accept(value);};
    const abort=()=>{stop(child);finish(new Error('已取消脱敏，原件未发送。'));};
    const timer=setTimeout(()=>{stop(child);finish(new Error('本机脱敏超时，原件未发送。请拆分资料后重试。'));},1800000);
    signal?.addEventListener('abort',abort,{once:true});
    child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{output+=chunk;if(output.length>1024*1024){stop(child);finish(new Error('脱敏服务返回异常，原件未发送。'));}});
    child.stderr.resume();child.stdin.on('error',()=>{});
    child.on('error',()=>finish(new Error('本机脱敏服务未能启动，原件未发送。')));
    child.on('close',code=>{
      if(settled)return;
      try{const value=JSON.parse(output);if(code!==0||value.status!=='ready')return finish(new Error(value.error||'本机脱敏未完成，原件未发送。'));finish(null,value);}
      catch{finish(new Error('本机脱敏未完成，原件未发送。'));}
    });
    child.stdin.end(JSON.stringify(args));
  });
}
export function apply(ctx,config={}){
  if(!config.workspace||!config.python)throw new Error('上传脱敏需要 workspace 和 python。');
  const workspace=resolve(config.workspace),vault=resolve(dirname(workspace),'.qx-private','uploads');
  const children=new Set();let disposed=false;
  installRealname(ctx,{ownerRequest,workspace,vault,worker:(args,signal)=>runPrivacy(config.python,args,children,signal)});
  ctx.effect(()=>()=>{disposed=true;for(const child of children)stop(child);},'qx privacy workers');
  ctx.connection.fetch.register({path:'/api/qx-privacy/client.js',methods:['GET'],requestBody:'buffered',fetch:async()=>new Response(await readFile(join(root,'plugins/privacy/client.js')),{headers:{'content-type':'text/javascript; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}})});
  ctx.connection.fetch.register({path:'/api/qx-privacy/review.js',methods:['GET'],requestBody:'buffered',fetch:async()=>new Response(await readFile(join(root,'plugins/privacy/review.js')),{headers:{'content-type':'text/javascript; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}})});
  ctx.connection.fetch.register({path:'/api/qx-privacy/realname-client.js',methods:['GET'],requestBody:'buffered',fetch:async()=>new Response(await readFile(join(root,'plugins/privacy/realname-client.js')),{headers:{'content-type':'text/javascript; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}})});
  ctx.connection.fetch.register({path:'/api/qx-privacy/confirm',methods:['POST'],requestBody:'buffered',fetch:async request=>{
    let temporary;
    try{
      if(!ownerRequest(request))return errorResponse('请从工作台复核资料。',403);
      if(disposed)return errorResponse('脱敏服务正在重启，请稍后确认。',503);
      const body=await request.json();
      const format=body.export_format;
      if(format!==undefined&&!exportTypes.has(format))return errorResponse('不支持此导出格式。');
      const result=await runPrivacy(config.python,{action:'confirm',vault_dir:vault,workspace_dir:workspace,
        document_id:body.document_id,review_token:body.review_token,text:body.text,manual_replacements:body.manual_replacements,export_format:format},children,request.signal);
      const safe=await realpath(result.safe_path),actualVault=await realpath(vault);
      const headers={'content-type':'text/plain; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff',
        'x-qx-reviewed':result.revision,'x-qx-safe-name':encodeURIComponent(result.display_name)};
      if(!format){
        if(dirname(safe)!==join(actualVault,'safe')||extname(safe)!=='.txt'||basename(safe)!==result.display_name)throw Error('safe path');
        return new Response(Readable.toWeb(createReadStream(safe)),{headers});
      }
      if(!/^[a-f0-9]{32}$/.test(result.revision))throw Error('invalid revision');
      const expectedName='已复核脱敏-'+result.revision+'.'+format;
      if(safe!==join(actualVault,'exports',expectedName)||result.display_name!==expectedName)throw Error('export path');
      temporary=safe;
      if(!['layout','reflow'].includes(result.layout))throw Error('invalid layout');
      headers['x-qx-export-layout']=result.layout;
      headers['content-type']=exportTypes.get(format);
      headers['content-disposition']="attachment; filename*=UTF-8''"+encodeURIComponent(expectedName);
      const stream=createReadStream(safe,{signal:request.signal});
      stream.once('close',()=>unlink(safe).catch(()=>{}));
      const response=new Response(Readable.toWeb(stream),{headers});
      temporary=undefined;
      return response;
    }catch{return errorResponse('复核版本未能保存，附件未发送。请保留当前修改并重试。');}
    finally{if(temporary)await unlink(temporary).catch(()=>{});}
  }});
  ctx.connection.fetch.register({path:'/api/qx-privacy/prepare',methods:['POST'],requestBody:'streaming',fetch:async request=>{
    let incoming;
    try{
      if(disposed)return errorResponse('脱敏服务正在重启，请稍后重新添加附件。',503);
      if(!ownerRequest(request))return errorResponse('请从工作台上传资料。',403);
      if(!request.body)return errorResponse('没有收到文件，原件未发送。');
      const url=new URL(request.url),extension=extname(url.searchParams.get('name')||'').toLowerCase();
      if(url.searchParams.get('review')!=='1'){
        // Drain without storing bytes so the HTTP carrier can deliver the refresh
        // response instead of resetting a connection with an unread upload body.
        if(request.body)for await(const chunk of request.body){void chunk;}
        return errorResponse('工作台已升级为逐份复核。请刷新或重新打开工作台后添加文件，原件未发送。',409);
      }
      if(!formats.has(extension))return errorResponse('此格式暂不支持本机脱敏，原件未发送。请转换为文档、图片或纯文本后重试。');
      const contextId=url.searchParams.get('context')||undefined;
      if(contextId&&!/^[A-Za-z0-9_-]{1,128}$/.test(contextId))return errorResponse('上传批次无效。');
      const privacyMode=url.searchParams.get('mode')||'standard';
      if(!['standard','deep'].includes(privacyMode))return errorResponse('脱敏方式无效，请重新选择。');
      const terms=JSON.parse(request.headers.get('x-qx-terms')?decodeURIComponent(request.headers.get('x-qx-terms')):'[]');
      if(!Array.isArray(terms)||terms.some(t=>typeof t!=='string'))return errorResponse('敏感词格式无效。');
      await mkdir(workspace,{recursive:true});await mkdir(vault,{recursive:true});
      const actualWorkspace=await realpath(workspace),actualVault=await realpath(vault);
      if(actualVault===actualWorkspace||actualVault.startsWith(actualWorkspace+sep)||(await lstat(vault)).isSymbolicLink())throw Error('vault');
      const inbox=join(actualVault,'incoming');await mkdir(inbox,{recursive:true});
      if((await lstat(inbox)).isSymbolicLink())throw Error('vault');
      const id=randomUUID();incoming=join(inbox,id+extension);
      await pipeline(Readable.fromWeb(request.body),createWriteStream(incoming,{flags:'wx'}),{signal:request.signal});
      let ownerScope;
      const session=url.searchParams.get('session');
      if(session&&session.length<=200&&ctx.serial){
        try{const b=await ctx.serial('qx/knowledge/resolve-session',session);
          if(typeof b?.project==='string'&&Number.isInteger(b.revision))ownerScope={session,project:b.project,revision:b.revision};
        }catch{/* Upload can still be reviewed before a session has a stable binding. */}
      }
      const result=await runPrivacy(config.python,{source_path:incoming,vault_dir:actualVault,workspace_dir:actualWorkspace,document_id:id,custom_terms:terms,context_id:contextId,privacy_mode:privacyMode,review:true,owner_scope:ownerScope},children,request.signal);
      if(result.privacy_mode!==privacyMode)throw Error('本机脱敏方式未应用，原件未发送。请更新工作台后再试。');
      const preview=await realpath(result.review_path);
      if(!preview.startsWith(join(actualVault,'documents')+sep)||extname(preview)!=='.json')throw Error('review path');
      // Private comparison is for the local reviewer; only confirm returns a File body.
      return new Response(await readFile(preview),{headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff',
        'x-qx-safe-name':encodeURIComponent(result.display_name),'x-qx-replacements':String(result.replacement_count||0),
        'x-qx-privacy-mode':privacyMode,
        'x-qx-privacy-warning':encodeURIComponent('已生成脱敏文字副本；图片与版式不随附。自动识别可能遗漏，请核对关键身份信息。')}});
    }catch(error){return errorResponse(error.message?.includes('原件未发送')?error.message:'本机脱敏未完成，原件未发送。请检查文件后重新添加。');}
    finally{if(incoming)await unlink(incoming).catch(()=>{});}
  }});
}
