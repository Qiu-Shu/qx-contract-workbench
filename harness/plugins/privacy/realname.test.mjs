import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {apply} from './index.mjs';
import {caseDraftReadGuard} from '../../desktop/integration/attachment-preview.mjs';
import {presentWithCaseScope} from '../present/paths.mjs';
import {flatDraftReceipt,realnameScope,installRealnameReceipts} from '../../desktop/integration/realname-scope.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
test('case Word and legacy opinion receipts survive reopening the same case only',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'qx-receipt-'));
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  const bridge=fileURLToPath(new URL('../../bridge',import.meta.url));
  const run=spawnSync(process.env.QX_TEST_PYTHON||'python',['-c',`
import sys,json
sys.path.insert(0,sys.argv[1])
from types import SimpleNamespace
from business_store import CaseStore
from reader import parse
import server
cases=CaseStore(sys.argv[2])
server.store=cases.store
case=cases.create("合成甲案")["id"]
ctx=SimpleNamespace(request_context=SimpleNamespace(meta={"qxProject":case}))
data={"parties":["甲","乙"],"claims":["交付货物"],"facts":["已付款"],"court":"合成法院","signature":"甲","date":"2026年11月3日"}
template=server.generate_document_from_template("complaint-sales","申请稿.docx",data,ctx=ctx)
opinion=server.write_contract_opinion("意见书","合成意见",[{"paragraphs":["预付60%"]}])
source=cases.root/"订单.txt"
source.write_text("预付60%。",encoding="utf-8")
cases.store.register(source.name)
parse(cases.store,source.name)
cases.link_materials(case,[source.name])
note=cases.add_note(case,"contract_review","预付60%",citations=[{"path":source.name,"quote":"预付60%。"}])
saved=server.write_contract_opinion("已存意见书",note_id=note["id"],content_sha256=note["content_sha256"],ctx=ctx)
draft=server.write_word_draft("通用稿.docx","标题","合成甲案",ctx=ctx)
print(json.dumps([template,opinion,saved,draft]))
`,bridge,workspace],{encoding:'utf8',windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf8'}});
  assert.equal(run.status,0,run.stderr);
  const [template,opinion,saved,draft]=JSON.parse(run.stdout),sessionId='owner',events=[],hooks=new Map(),settings=new Map();
  const a=template.case_id,b='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  let binding={project:a,revision:1};
  const ctx={on:(name,fn)=>hooks.set(name,fn),sessionQuery:{readSurface:async()=>({events})},
    serial:async(name,args)=>['qx/knowledge/compare-scope','qx/knowledge/current-binding'].includes(name)?binding:hooks.get(name)?.(args)};
  installRealnameReceipts(ctx,{bindingInfo:()=>binding,setting(k,v){if(v!==undefined)settings.set(k,v);return settings.get(k);}},async()=>{});
  for(const [tool,output] of [['generate_document_from_template',template],['write_contract_opinion',opinion],['write_contract_opinion',saved],['write_word_draft',draft]]){
    const name='mcp__qx_materials__'+tool,id='generate-'+events.length;
    await hooks.get('tools/execute')({name,agent:{session:{id:sessionId}}},async()=>({value:output}));
    events.push({type:'assistant/message',data:{turn:1,message:{content:[{type:'tool-call',name,id,arguments:'{}'}]}}},
      {type:'tool/result',data:{turn:1,message:{toolCallId:id,content:[{type:'text',text:JSON.stringify(output)}]}}});
  }
  const open=path=>realnameScope(ctx,workspace,{sessionId,path});
  assert.equal((await open(draft.path)).case_id,a);
  const dossier={status:'draft',case_id:a,path:join(workspace,'drafts',a,'庭审.docx'),sha256:hash('庭审')};
  const call={id:'dossier',type:'tool-call',name:'mcp__qx_legal__generate_judge_dossier',arguments:'{"spec":{"title":"庭审"}}'};
  events.push({type:'assistant/message',data:{turn:2,message:{content:[call]}}},
    {type:'tool/result',data:{turn:2,message:{toolCallId:call.id,content:[{type:'text',text:JSON.stringify(dossier)}]}}});
  assert.equal((await open(dossier.path)).case_id,a);
  call.arguments=JSON.stringify({case_id:a,spec:{case_id:b}});
  await assert.rejects(open(dossier.path));
  assert.deepEqual((await open(template.path)).notes,template.delivery.notes);
  const review=await open(saved.word.path);
  assert.deepEqual(review.notes,saved.note_versions);
  assert.deepEqual(review.sources,[{path:'订单.txt',sha256:hash('预付60%。'),version:1,link_id:saved.citations[0].link_id}]);
  assert.equal((await open(opinion.word.path)).sha256,opinion.word.sha256);
  const html=()=>flatDraftReceipt(ctx,workspace,{sessionId,path:opinion.html.path,binding});
  const present=()=>presentWithCaseScope(workspace,()=>binding,
    ()=>({files:[template,saved.word,saved.html,opinion.word,opinion.html]}),
    path=>caseDraftReadGuard(ctx,workspace,sessionId,path));
  assert.equal((await present()).files.length,5);
  assert.equal((await html()).sha256,opinion.html.sha256);
  binding={project:b,revision:2};
  await assert.rejects(open(draft.path));
  await assert.rejects(open(template.path));
  await assert.rejects(open(saved.word.path));
  await assert.rejects(open(opinion.word.path));
  await assert.rejects(html());
  await assert.rejects(present());
  binding={project:a,revision:3};
  assert.equal((await open(template.path)).revision,3);
  assert.equal((await open(saved.word.path)).sha256,saved.word.sha256);
  assert.equal((await open(opinion.word.path)).case_id,a);
  const receipt=hooks.get('qx/privacy/generation-binding');
  hooks.set('qx/privacy/generation-binding',args=>args.path===opinion.html.path?undefined:receipt(args));
  assert.equal((await html()).sha256,opinion.html.sha256);
  assert.equal((await present()).files.length,5);
  await writeFile(opinion.html.path,'同名文件已被替换');
  await assert.rejects(present());
  settings.clear();
  await assert.rejects(open(opinion.word.path));
  await assert.rejects(html());
  assert.equal((await open(template.path)).case_id,a); // Producer's case-bound delivery remains authoritative.
  await hooks.get('tools/execute')({name:'mcp__qx_materials__write_contract_opinion',agent:{session:{id:sessionId}}},
    async()=>{binding={project:a,revision:5};return {value:opinion};});
  await assert.rejects(open(opinion.word.path)); // A switch during generation was never a stable receipt.
});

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
