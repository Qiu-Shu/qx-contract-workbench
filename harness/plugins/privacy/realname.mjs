import {createHash, randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {realpath, unlink} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';
import {Readable} from 'node:stream';

const fingerprint = value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const reject = (message,status=409)=>{throw Object.assign(Error(message),{status});};
const headers = {'cache-control':'no-store','x-content-type-options':'nosniff'};

export function installRealname(ctx,{ownerRequest,workspace,vault,worker}) {
  const plans = new Map();
  ctx.effect(()=>()=>plans.clear(),'qx private Word export');
  for (const step of ['preview','export']) {
    ctx.connection.fetch.register({path:'/api/qx-privacy/realname-'+step,methods:['POST'],requestBody:'buffered',fetch:async request=>{
      let temporary;
      try {
        if (!ownerRequest(request)) reject('请从本机工作台操作。',403);
        if (!request.headers.get('content-type')?.startsWith('application/json')) reject('请求格式无效。',400);
        const raw=await request.text();
        if (raw.length>1024*1024) reject('请求内容过长。',413);
        const {sessionId,path,planId,decisions}=JSON.parse(raw);
        if (typeof sessionId!=='string'||!sessionId||sessionId.length>200||typeof path!=='string'||path.length>4096) reject('请选择当前会话的 Word 文稿。',400);
        for (const [id,p] of plans) if (p.until<=Date.now()) plans.delete(id);
        const plan=plans.get(planId);
        if (step==='export'&&(!plan||plan.sessionId!==sessionId)) reject('预览已失效，请重新打开文稿核对。');
        const getScope=async()=>{
          const s=await ctx.serial('qx/privacy/realname-scope',{sessionId,path,workspace});
          if (!s?.sha256&&!s?.legacy) reject('当前工作台无法核对 Word 成果，请在生成文稿的会话重新打开。');
          return s;
        };
        const scope=await getScope(), key=fingerprint(scope);
        if (step==='export'&&key!==plan.scope) reject('当前案件或文稿已变化，请重新预览。');
        const result=await worker({action:'realname-'+step,workspace_dir:workspace,vault_dir:vault,scope,
          expected:plan?.version,decisions},request.signal);
        if (step==='export') {
          const file=await realpath(result.export_path);
          if (dirname(file)!==await realpath(join(vault,'exports'))||!file.endsWith('.docx')) reject('本机导出路径无效。');
          temporary=file;
        }
        if (key!==fingerprint(await getScope())) reject('案件归属已变化，请重新预览。');
        if (step==='preview') {
          if (plans.size>=128) plans.delete(plans.keys().next().value);
          const id=randomUUID();
          plans.set(id,{sessionId,scope:key,version:result.version,until:Date.now()+30*60*1000});
          return Response.json({planId:id,filename:scope.filename,occurrences:result.occurrences},{headers});
        }
        const file=temporary, stream=createReadStream(file);
        stream.once('close',()=>unlink(file).catch(()=>{}));
        const filename=basename(scope.filename,'.docx')+'-实名副本.docx';
        const response=new Response(Readable.toWeb(stream),{headers:{...headers,
          'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'content-disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(filename)}});
        temporary=null;
        plans.delete(planId);
        return response;
      } catch(error) {
        const safe=error.status||/^(当前|请|仅支持|Word 文件|文稿|此文稿|预览|案件|实名文字|无法核|脱敏附件|本机脱敏附件|该处|请输入|这份)/.test(error.message);
        return Response.json({error:safe?error.message:'实名导出未完成，请在生成文稿的会话重新核对。'},{status:error.status||409,headers});
      } finally {
        if (temporary) await unlink(temporary).catch(()=>{});
      }
    }});
  }
}
