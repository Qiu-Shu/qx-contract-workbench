import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {apply} from './index.mjs';
import {answerOwner} from './history.mjs';

const user={seq:1,type:'user/message',data:{role:'user',source:{kind:'user'},content:[]}};
const notice=(seq,project,turn)=>({seq,type:'user/message',data:{role:'user',...turn&&{turn},
  source:{kind:'qx-knowledge-budget',form:'notice',binding:{project,revision:1}},content:[]}});
const answer={seq:5,type:'assistant/message',data:{turn:1,message:{id:'saved-id',role:'assistant',content:[{type:'text',text:'LAW:'+ 'a'.repeat(64)}]}}};
const stored={session:'s',turn:1,messageSeq:5,answer:'saved-id',project:'old'};

test('owner evidence belongs to the exact saved message and excludes later notices or another user turn',()=>{
  assert.equal(answerOwner([user,notice(3,'old'),answer],'s',5,stored).project,'old');
  assert.equal(answerOwner([user,answer,notice(7,'later')],'s',5,null).project,undefined);
  assert.equal(answerOwner([user,notice(2,'old'),{...user,seq:4},answer],'s',5,null).project,undefined);
  assert.equal(answerOwner([user,{...notice(3,'other'),sessionId:'another'},answer],'s',5,null).project,undefined);
  for(const patch of [{session:'other'},{answer:'other'},{messageSeq:7},{turn:2},{project:'conflicting'}])
    assert.throws(()=>answerOwner([user,notice(3,'old'),answer],'s',5,{...stored,...patch}));
  assert.throws(()=>answerOwner([user,notice(2,'old'),notice(3,'new'),answer],'s',5,null));
  assert.throws(()=>answerOwner([user,notice(3,'old',2),answer],'s',5,null));
});

test('registered history, check, and export resolve the saved LAW answer owner before returning any date or quote',
  {skip:!process.env.QX_TEST_PYTHON},async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'qx-law-owner-'));
  t.after(()=>rm(workspace,{recursive:true,force:true,maxRetries:5,retryDelay:200}));
  const bridge=fileURLToPath(new URL('../../bridge/',import.meta.url)),python=process.env.QX_TEST_PYTHON;
  const seed=spawnSync(python,['-X','utf8','-c',[
    'import sys,json;from pathlib import Path;sys.path.insert(0,sys.argv[1]);from business_store import CaseStore',
    'from legal_library_adapter import search_laws,read_law_range;from cn_contract.library.index import build_generation,activate_generation;from cn_contract.library.law_sections import import_laws',
    "w=Path(sys.argv[2]); src=w/'input';src.mkdir();(src/'合成诉讼法.md').write_text('第一条 本地固定的合成法条。',encoding='utf8'); root=w/'.qx-law-library'",
    "import_laws(root,src,'fixture');activate_generation(root,build_generation(root)); hit=search_laws(root,'合成诉讼法第一条',conduct_date='2022-01-01')['matches'][0]",
    "r=read_law_range(root,**hit['locator']); store=CaseStore(w);cases=[store.create(k)['id'] for k in ('A','B')]",
    "text='「'+r['receipt']['native_ref']['quote']+'」 '+r['citation_label'];notes=[store.add_note(c,'fact',text)['id'] for c in cases];print(json.dumps([cases,notes,r,hit['locator'],text]))"
  ].join('\n'),bridge,workspace],{encoding:'utf8'});
  assert.equal(seed.status,0,seed.stderr);
  const [cases,notes,read,locator,text]=JSON.parse(seed.stdout);
  const events=[user,notice(2,cases[0]),{seq:3,type:'tool/call',data:{turn:1,step:2,name:'mcp__qx_knowledge__read_law',arguments:JSON.stringify(locator),callId:'law'}},
    {seq:4,type:'tool/result',sourceEventSeqs:[3],data:{turn:1,step:2,message:{id:'result',role:'tool',toolCallId:'law',source:{kind:'tool',callId:'law'},content:[{type:'text',text:JSON.stringify(read)}]}}},
    {seq:5,type:'assistant/message',data:{turn:1,message:{id:'saved-id',role:'assistant',content:[{type:'text',text}]}}}];
  let i=0,revision=1,storedAudit,livePinned,session='s';
  const routes=new Map(),hooks=new Map(),disposers=[];
  apply({connection:{fetch:{register:r=>routes.set(r.path,r)}},on:(n,f)=>hooks.set(n,f),effect:f=>disposers.push(f()),
    sessionQuery:{readSurface:async()=>({events}),readEvent:async({seq})=>({target:events.find(e=>e.seq===seq)}),
      readSession:async()=>({session:{id:session},inheritedEventCount:0,events:[{type:'turn/start',seq:0,data:{turn:1}},...events]}),
      listEvents:async()=>[{type:'turn/start',seq:0},...events.map(({type,seq})=>({type,seq}))]},
    serial:async(name,arg)=>{
      if(name==='qx/knowledge/resolve-session')return {project:session==='qx-content-watch'&&i===0?'lawyer-content':cases[i],revision};
      if(name==='qx/knowledge/load-answer-check'){assert.deepEqual(arg,{session,messageSeq:5});return storedAudit;}
      if(name==='qx/knowledge/save-answer-check')storedAudit=arg;
      if(name==='qx/knowledge/current-turn-audit')return {binding:livePinned};
    }},{workspace,python});
  t.after(()=>{for(const dispose of disposers)dispose();});
  const get=(name)=>routes.get('/api/qx-knowledge/'+name).fetch(new Request('http://local/?sessionId='+session+'&messageSeq=5&reference='+read.citation_label));
  const turnAccess=(turn=1)=>routes.get('/api/qx-knowledge/law-turn-access').fetch(new Request('http://local/?sessionId='+session+'&turn='+turn));
  const proof=()=>hooks.get('qx/knowledge/export-proof')({session:'s',args:{case_id:cases[i],note_ids:[notes[i]]}});
  assert.equal((await (await get('answer-evidence')).json()).text,read.receipt.native_ref.quote);
  assert.equal((await (await get('answer-check')).json()).matched.length,1);
  const exportProof=await proof();
  assert.ok(exportProof.notes[notes[0]]);
  assert.equal(exportProof.labels[notes[0]][read.citation_label],'《'+read.receipt.native_ref.title+'》'+read.receipt.native_ref.article);
  assert.deepEqual(await (await turnAccess()).json(),{turn:1,allowed:true});
  assert.equal((await turnAccess(2)).status,403);
  i=1;revision++;
  for(const route of ['answer-evidence','answer-check']){
    const denied=await get(route);assert.equal(denied.status,403);
    assert.doesNotMatch(await denied.text(),/2022-01-01|LAW:|合成法条/);
  }
  await assert.rejects(proof);
  assert.equal((await turnAccess()).status,403);
  // No current project is backfilled for an unknown old answer.
  events.splice(1,1);
  hooks.get('session/event')({id:'s'},events[1]);
  const stopping=()=>hooks.get('agent/turn-stopping')({agent:{session:{id:'s'}},turn:1});
  await stopping();assert.equal(storedAudit,undefined);
  assert.equal((await get('answer-evidence')).status,403);
  const last=events.pop();assert.equal((await turnAccess()).status,403);
  livePinned={project:cases[1],revision};
  assert.deepEqual(await (await turnAccess()).json(),{turn:1,allowed:true});
  events.push(notice(5,cases[0]));assert.equal((await turnAccess()).status,403);
  events.pop();livePinned=undefined;events.push(last);
  i=0;revision++;livePinned={project:cases[0],revision};
  await stopping();assert.equal(storedAudit.project,cases[0]);
  assert.equal((await get('answer-evidence')).status,200);
  i=1;revision++;assert.equal((await get('answer-check')).status,403);
  i=0;revision++;
  assert.equal((await (await get('answer-check')).json()).matched.length,1);
  assert.ok((await proof()).notes[notes[0]]);
  session='qx-content-watch';storedAudit=undefined;livePinned=undefined;
  events.splice(1,0,notice(2,'lawyer-content'));
  assert.equal((await get('answer-check')).status,200);
  assert.equal((await (await get('answer-evidence')).json()).text,read.receipt.native_ref.quote);
  assert.deepEqual(await (await turnAccess()).json(),{turn:1,allowed:true});
  for(const route of ['documents','read','citation','source'])assert.equal((await get(route)).status,403,route);
  i=1;assert.equal((await get('answer-evidence')).status,403);

  const {apply:registerMcp}=await import('../lazy-mcp/index.mjs');
  const tools=new Map(),cleanups=[];
  const {Context}=await import('../lazy-mcp/dependencies.mjs');
  const host={[Context.root]:{},on(){},inject(){},effect:f=>cleanups.push(f()),
    tools:{register:t=>{tools.set(t.name,t);return ()=>tools.delete(t.name);}},
    serial:async()=>({project:i===0?'lawyer-content':cases[1],revision})};
  const exec={agent:{session:{id:session}}},invoke=(name,args)=>tools.get('mcp__qx_knowledge__'+name).execute(args,exec);
  try{
    await registerMcp(host,{transport:'stdio',serverName:'qx_knowledge',command:python,args:[join(bridge,'knowledge_server.py'),'--workspace',workspace],
      env:{PYTHONIOENCODING:'utf-8',PYTHONPATH:process.env.PYTHONPATH||''}});
    await assert.rejects(invoke('search_law',{query:'合成诉讼法'}),/不能读取/);
    i=0;await assert.rejects(invoke('search_knowledge',{query:'客户'}),/不能读取/);
    const searched=await invoke('search_law',{query:'合成诉讼法第一条'});
    const hit=JSON.parse(searched.content[0].text).matches[0];
    const actual=JSON.parse((await invoke('read_law',hit.locator)).content[0].text);
    assert.equal(actual.receipt.native_ref.quote,read.receipt.native_ref.quote);
    assert.match(actual.citation_label,/^LAW:[0-9a-f]{64}$/);
  }finally{for(const release of cleanups.reverse())await release?.();}
});
