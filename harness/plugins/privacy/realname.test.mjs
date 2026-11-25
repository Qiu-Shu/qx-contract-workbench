import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {apply} from './index.mjs';
import {realnameScope,installRealnameReceipts} from '../../desktop/integration/realname-scope.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
test('review upload, verified Word, local export, stale scope and case switch',async t=>{
  const root=await mkdtemp(join(tmpdir(),'qx-owner-')), workspace=join(root,'work');
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(workspace);
  const python=process.env.QX_TEST_PYTHON||'python',sessionId='synthetic-session';
  let binding={project:'task-'+hash(sessionId).slice(0,32),revision:0},events=[],paths=[];
  const hooks=new Map(),routes=new Map(),settings=new Map();
  const ctx={connection:{fetch:{register:r=>routes.set(r.path,r.fetch)}},
    effect(fn){t.after(fn());},on:(name,fn)=>hooks.set(name,fn),
    sessionQuery:{readSurface:async()=>({events})},attachments:{fileHostPath:a=>join(workspace,a.name)},
    serial:async(name,args)=>{
      if(name==='qx/knowledge/compare-scope')return {...binding,paths};
      if(name==='qx/knowledge/resolve-session')return binding;
      if(name==='qx/privacy/realname-scope')return realnameScope(ctx,workspace,args);
      return hooks.get(name)?.(args);
    }};
  installRealnameReceipts(ctx,{bindingInfo:()=>binding,setting(k,v){if(v!==undefined)settings.set(k,v);return settings.get(k);}},async()=>{});
  apply(ctx,{workspace,python});
  const post=(action,body,origin='http://localhost')=>{
    const url='/api/qx-privacy/'+action;
    return routes.get(url.split('?')[0])(new Request('http://localhost'+url,{method:'POST',headers:{
      origin,'x-qx-privacy':'1','content-type':typeof body==='string'?'application/octet-stream':'application/json'},
      body:typeof body==='string'?body:JSON.stringify(body)}));
  };
  const prepared=await post('prepare?review=1&name=local.txt&context=sample&session='+sessionId,'电话：13800138000');
  assert.equal(prepared.status,200,await prepared.clone().text());
  const meta=await prepared.json();
  const confirmed=await post('confirm',{document_id:meta.document_id,review_token:meta.review_token,text:meta.safe_text});
  assert.equal(confirmed.status,200,await confirmed.clone().text());
  const safe=Buffer.from(await confirmed.arrayBuffer()), name=decodeURIComponent(confirmed.headers.get('x-qx-safe-name'));
  const file=join(workspace,name);
  await writeFile(file,safe);
  paths=[file];
  const args={filename:'draft.docx',title:'测试文稿',content:meta.safe_text};
  const bridge=fileURLToPath(new URL('../../bridge',import.meta.url));
  const run=spawnSync(python,['-c',"import sys,json;sys.path.insert(0,sys.argv[1]);import server;from store import MaterialStore;server.store=MaterialStore(sys.argv[2]);print(json.dumps(server.write_word_draft(**json.load(sys.stdin))))",bridge,workspace],
    {input:JSON.stringify(args),encoding:'utf8',windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf8'}});
  assert.equal(run.status,0,run.stderr);
  const output=JSON.parse(run.stdout), tool='mcp__qx_materials__write_word_draft', path=output.path;
  await hooks.get('tools/execute')({name:tool,agent:{session:{id:sessionId}}},async()=>({value:output}));
  events=[{seq:1,type:'user/message',data:{source:{kind:'user'},content:[{type:'file',attachment:{name,bytes:safe.length,attachmentId:'sha256:'+hash(safe)}}]}},
    {seq:2,type:'assistant/message',data:{turn:1,message:{content:[{type:'tool-call',name:tool,id:'native',arguments:JSON.stringify(args)}]}}},
    {seq:3,type:'tool/result',data:{turn:1,message:{toolCallId:'native',content:[{type:'text',text:JSON.stringify(output)}]}}}];
  const open=()=>post('realname-preview',{sessionId,path});
  assert.equal((await post('realname-preview',{sessionId,path},'https://other.test')).status,403);
  assert.equal((await post('realname-preview',{sessionId,path:file})).status,409);
  const response=await open();
  assert.equal(response.status,200,await response.clone().text());
  const plan=await response.json();
  assert.deepEqual(plan.occurrences.map(r=>r.candidates),[['13800138000']]);
  const decisions=plan.occurrences.map(r=>({id:r.id,action:'restore',value:r.candidates[0]}));
  const exported=await post('realname-export',{sessionId,path,planId:plan.planId,decisions});
  assert.equal(exported.status,200,await exported.clone().text());
  const bytes=Buffer.from(await exported.arrayBuffer());
  assert.equal(bytes.subarray(0,2).toString(),'PK');
  assert.equal(hash(await readFile(path)),output.sha256);
  const another=await (await open()).json();
  binding={project:'no-longer-original',revision:1};
  assert.equal((await open()).status,409);
  assert.equal((await post('realname-export',{sessionId,path,planId:another.planId,decisions})).status,409);
  settings.clear();  // Historical ordinary drafts cannot assume an earlier project after reassignment.
  assert.equal((await open()).status,409);
});
