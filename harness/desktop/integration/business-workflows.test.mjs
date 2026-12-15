import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkflowStore,instructionsFor,installWorkflows} from './business-workflows.mjs';

function fixture(t){const dir=mkdtempSync(join(tmpdir(),'qx-flow-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return {dir,store:new WorkflowStore(dir)};}

test('lost contract save response reuses the persisted request after restart without folding a changed opinion into it',async t=>{
  const {dir,store}=fixture(t),session={id:'contract'},workspace=join(dir,'workspace');
  const python=process.env.QX_TEST_PYTHON||(process.platform==='win32'?'python':'python3');
  function persist(args){
    const result=spawnSync(python,['-B','-X','utf8','-c',`
import json,sys
from pathlib import Path
from business_store import CaseStore
s=CaseStore(Path(sys.argv[1]))
args=json.load(sys.stdin)
print(json.dumps(s.add_note(**args) if args else s.create("合成采购案")))
`,workspace],{input:JSON.stringify(args),encoding:'utf8',cwd:fileURLToPath(new URL('../../bridge/',import.meta.url)),windowsHide:true});
    if(result.status!==0)throw Error(result.stderr||result.error?.message);
    return JSON.parse(result.stdout);
  }
  mkdirSync(workspace);
  const case_id=persist(null).id,content='预付款60%。',kind='contract_review';
  store.update(session.id,{mode:'contract',revision:0});
  const saved=[];
  async function save(turn,args,interrupt=false){
    const hooks=new Map(),agent={session},signal=new AbortController().signal;
    installWorkflows({on:(key,fn)=>hooks.set(key,fn),serial:async()=>({project:case_id,revision:1}),
      effect:fn=>fn(),systemPrompt:{context:()=>()=>{}},connection:{fetch:{register(){}}}},{directory:dir,materialWorkspace:workspace});
    assert.equal((await hooks.get('agent/pre-step')({agent,turn,signal},async()=>({kind:'enter'}))).kind,'enter');
    const name='mcp__qx_legal__record_case_note',callId='call-'+turn;
    hooks.get('session/event')(session,{type:'assistant/message',data:{turn,message:{content:[{type:'tool-call',id:callId,name}]}}});
    const exec={agent,callId,name,arguments:args,signal};
    await hooks.get('tools/execute')(exec,async()=>{
      const result=persist(exec.arguments);
      saved.push(result);
      if(interrupt)throw Error('合成中断：SQLite 已提交，回执丢失');
      return {value:{structuredContent:result}};
    });
    hooks.get('session/event')(session,{type:'tool/result',data:{turn,message:{toolCallId:callId,content:[{type:'text',text:JSON.stringify(saved.at(-1))}]}}});
  }
  await assert.rejects(save(1,{case_id,kind,content},true),/回执丢失/);
  assert.equal(Object.values(store.get(session.id).runScope.pendingReviews)[0].id,saved[0].request_id);
  await save(2,{kind,case_id,content,source:'',citations:[]});
  assert.equal(store.get(session.id).runScope.pendingReviews,undefined);
  assert.equal(saved[1].id,saved[0].id);
  assert.ok(saved[0].request_id);
  assert.equal(saved[1].request_id,saved[0].request_id);
  assert.doesNotMatch(JSON.stringify(store.get(session.id)),/预付款/);
  await save(3,{case_id,kind,content:'补充意见50%。'});
  assert.notEqual(saved[2].request_id,saved[0].request_id);
  await assert.rejects(save(4,{case_id,kind,content:'替换为50%。',request_id:saved[0].request_id}),/同一请求编号/);
  await save(5,{case_id,kind,content:'替换为50%。'});
  assert.notEqual(saved[3].request_id,saved[0].request_id);
  const db=new DatabaseSync(join(workspace,'.qx-materials','index.sqlite'),{readOnly:true});
  try{assert.equal(db.prepare('SELECT count(*) AS n FROM legal_notes').get().n,3);}finally{db.close();}
});
test('mode persists across restart and cannot silently change an existing conversation',t=>{
  const {dir,store}=fixture(t);const a=store.update('session-a',{mode:'contract',revision:0});
  assert.equal(a.revision,1);assert.equal(new WorkflowStore(dir).get('session-a').mode,'contract');
  assert.throws(()=>store.update('session-a',{mode:'reception',revision:1}),/业务/);
  assert.equal(store.get('session-b'),null);assert.throws(()=>store.get('../outside'),/编号/);
});
test('contract waits for role and explicit review confirmation; focused review requires focus',t=>{
  const {store}=fixture(t);let a=store.update('contract',{mode:'contract',revision:0});
  assert.match(instructionsFor(a),/不得开始正式审查/);
  a=store.update('contract',{revision:a.revision,party:'乙方'});
  assert.match(instructionsFor(a),/不得开始正式审查/);
  assert.throws(()=>store.update('contract',{revision:a.revision,review:'focused',confirmed:true}),/重点/);
  a=store.update('contract',{revision:a.revision,review:'full',confirmed:true});
  assert.match(instructionsFor(a),/乙方/);assert.match(instructionsFor(a),/全面/);
  assert.match(instructionsFor(a),/校验值.*不写入意见正文/);
  assert.doesNotMatch(instructionsFor(a),/不得开始正式审查/);
});
test('only focused review sends the saved focus to the model, including after reopening',t=>{
  const {dir,store}=fixture(t);
  const focus='只核对第七条里的尾款';
  let state=store.update('contract',{mode:'contract',revision:0,party:'采购方',review:'focused',focus,confirmed:true});
  assert.ok(instructionsFor(state).includes(focus));
  for(const review of ['full','quick','focused']){
    state=store.update('contract',{revision:state.revision,review,confirmed:true});
    const reopened=new WorkflowStore(dir).get('contract');
    assert.equal(reopened.focus,focus);
    assert.equal(instructionsFor(reopened).includes(focus),review==='focused');
  }
});
test('stale edits fail, signed engagement requires lawyer confirmation and survives restart',t=>{
  const {store}=fixture(t);store.update('reception',{mode:'reception',revision:0});
  assert.throws(()=>store.update('reception',{revision:0,stage:'quoted'}),/刷新/);
  assert.throws(()=>store.update('reception',{revision:1,stage:'engaged'}),/确认/);
  const state=store.update('reception',{revision:1,stage:'engaged',confirmEngagement:true});
  assert.equal(state.stage,'engaged');assert.ok(state.engagementConfirmedAt);
});
test('case handoff only accepts explicitly confirmed summary from a reception conversation',t=>{
  const {store}=fixture(t);store.update('source',{mode:'reception',revision:0});
  assert.throws(()=>store.update('case',{mode:'case',revision:0,sourceSessionId:'source',summary:'已确认的合同款争议'}),/确认/);
  const state=store.update('case',{mode:'case',revision:0,sourceSessionId:'source',summary:'已确认的合同款争议',confirmHandoff:true});
  assert.equal(state.summary,'已确认的合同款争议');assert.match(instructionsFor(state),/已确认的合同款争议/);
  assert.equal(store.get('source').summary,undefined);
  assert.throws(()=>store.update('other',{mode:'case',revision:0,sourceSessionId:'absent',summary:'摘要',confirmHandoff:true}),/来源/);
});
test('reception contains conversion goal and reply format; arbitrary input is rejected',t=>{
  const {store}=fixture(t);const state=store.update('reception',{mode:'reception',revision:0});
  const prompt=instructionsFor(state);assert.match(prompt,/推进咨询和委托/);assert.match(prompt,/【可发送回复】/);assert.match(prompt,/【律师参考】/);assert.match(prompt,/不得自动发送/);
  assert.throws(()=>store.update('reception',{revision:1,admin:true}),/字段/);
  assert.throws(()=>store.update('reception',{revision:1,party:'甲方'}),/合同/);
});
test('HTTP route accepts the advertised Chinese handoff length and rejects stale or untrusted writes',async t=>{
  const {dir}=fixture(t);let route,section;
  installWorkflows({effect:fn=>fn(),systemPrompt:{context:value=>{section=value;return()=>{}}},sessions:{get:id=>id==='missing'?undefined:{id}},connection:{fetch:{register:value=>route=value}}},{directory:dir});
  const send=(id,input,headers={'content-type':'application/json','x-qx-workflow':'1'})=>route.fetch(new Request('http://localhost/api/qx-business/state?sessionId='+id,{method:'POST',headers,body:JSON.stringify(input)}));
  assert.equal((await send('source',{mode:'reception',revision:0})).status,200);
  assert.equal((await send('case',{mode:'case',revision:0,sourceSessionId:'source',summary:'中'.repeat(12000),confirmHandoff:true})).status,200);
  assert.equal((await send('source',{revision:0,stage:'quoted'})).status,409);
  assert.equal((await send('source',{revision:1,stage:'quoted'},{'content-type':'application/json'})).status,415);
  assert.equal((await send('missing',{mode:'case',revision:0})).status,409);
  assert.match(section.text({agent:{session:{id:'source'}}}),/推进咨询和委托/);
  assert.equal(section.text({agent:{session:{id:'other'}}}),'');
  assert.equal(section.interpolate,false);
});

test('unsubmitted fields survive restart without changing business context or another session',t=>{
  const {dir,store}=fixture(t);
  const old=store.update('a',{mode:'reception',revision:0});
  store.update('b',{mode:'reception',revision:0});
  const summary=' 待核实的中文摘要'.repeat(140);
  const first=store.saveDraft('a',{case_handoff:{summary}});
  assert.equal(new WorkflowStore(dir).getDraft('a').draft.case_handoff.summary,summary);
  assert.equal(store.getDraft('b').draft,null);
  assert.equal(store.get('a').revision,old.revision);
  assert.equal(instructionsFor(store.get('a')),instructionsFor(old));
  assert.throws(()=>store.saveDraft('a',{case_handoff:{confirmed:true}}));
  store.saveDraft('a',{case_handoff:{summary:'后来补写的内容'}});
  store.clearDraft('a',first.draft_hash);
  assert.equal(store.getDraft('a').draft.case_handoff.summary,'后来补写的内容');
});
test('contract confirmation clears only the matching draft snapshot',t=>{
  const {store}=fixture(t);store.update('c',{mode:'contract',revision:0});
  const first=store.saveDraft('c',{contract_options:{party:'甲方',focus:'付款',review:'focused'}});
  const second=store.saveDraft('c',{contract_options:{focus:'付款和解除'}});
  assert.equal(second.draft.contract_options.party,'甲方');
  assert.throws(()=>store.update('c',{revision:0,confirmed:true,submittedDraftHash:second.draft_hash}));
  store.update('c',{revision:1,party:'甲方',confirmed:true,submittedDraftHash:first.draft_hash});
  assert.equal(store.getDraft('c').draft_hash,second.draft_hash);
  store.update('c',{revision:2,party:'甲方',review:'focused',focus:'付款和解除',confirmed:true,submittedDraftHash:second.draft_hash});
  assert.equal(store.getDraft('c').draft,null);
});

test('lost case creation or cleanup response resumes the same handoff after restart',t=>{
  const {dir,store}=fixture(t);store.update('source',{mode:'reception',revision:0});
  const save={case_handoff:{summary:'合成交接'}};
  const {draft_hash}=store.saveDraft('source',save);
  assert.equal(store.handoffTarget('source',draft_hash),null);
  assert.equal(store.handoffTarget('source',draft_hash,'dest'),'dest');
  store.update('dest',{mode:'case',revision:0,sourceSessionId:'source',confirmHandoff:true,summary:'合成交接'});
  const reopened=new WorkflowStore(dir);
  assert.equal(reopened.handoffTarget('source',draft_hash,'other'),'dest');
  reopened.clearDraft('source',draft_hash);
  assert.equal(reopened.handoffTarget('source',draft_hash),'dest');
  reopened.saveDraft('source',save);
  assert.equal(reopened.handoffTarget('source',draft_hash),null);
});

test('the first saved checkpoint binds a legacy workflow to its profile and survives a later generation',t=>{
  const previousId=process.env.QX_PROFILE_ID,previousGeneration=process.env.QX_CONTEXT_GENERATION;
  t.after(()=>{
    if(previousId===undefined)delete process.env.QX_PROFILE_ID;else process.env.QX_PROFILE_ID=previousId;
    if(previousGeneration===undefined)delete process.env.QX_CONTEXT_GENERATION;else process.env.QX_CONTEXT_GENERATION=previousGeneration;
  });
  const dir=mkdtempSync(join(tmpdir(),'qx-scope-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=new WorkflowStore(dir);
  delete process.env.QX_PROFILE_ID; store.update('contract',{mode:'contract',revision:0});
  process.env.QX_PROFILE_ID='profile-a';process.env.QX_CONTEXT_GENERATION='3';
  const saved=store.update('contract',{party:'甲',revision:1}).runScope;
  assert.equal(saved.profileId,'profile-a');assert.equal(saved.contextGeneration,3);assert.equal(saved.sessionId,'contract');assert.ok(saved.runId);
  process.env.QX_CONTEXT_GENERATION='5';
  assert.deepEqual(store.update('contract',{review:'full',revision:2}).runScope,saved);
});

test('contract turn admission pins the case before tool execution and rejects late results across restart',async t=>{
  const {dir,store}=fixture(t),session={id:'contract'},agent={session};
  const a='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',b='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  store.update(session.id,{mode:'contract',revision:0});
  let binding={project:'task-contract',revision:0},writes=[];
  function boot(){
    const hooks=new Map();
    installWorkflows({on:(name,handler)=>hooks.set(name,handler),serial:async(name,id)=>{
      assert.equal(name,'qx/knowledge/resolve-session');assert.equal(id,session.id);return {...binding};
    },effect:fn=>fn(),systemPrompt:{context:()=>()=>{}},connection:{fetch:{register(){}}}},{directory:dir});
    const signal=new AbortController().signal;
    return {
      start:turn=>hooks.get('agent/pre-step')({agent,turn,step:1,signal},async()=>({kind:'enter'})),
      call(turn,callId,tool,arguments_,execute){
        const name='mcp__qx_legal__'+tool;
        hooks.get('session/event')(session,{type:'assistant/message',data:{turn,message:{content:[{type:'tool-call',id:callId,name}]}}});
        return hooks.get('tools/execute')({agent,callId,name,arguments:arguments_,signal},execute);
      },
      end:turn=>hooks.get('session/event')(session,{type:'turn/end',data:{turn}}),
    };
  }
  const host=boot();
  await host.start(1);
  await host.call(1,'create','create_case',{},async()=>({value:{structuredContent:{id:a}}}));
  binding={project:a,revision:1}; // The existing knowledge post-execute hook adopts the new case.
  const write=case_id=>async()=>{writes.push(case_id);return {value:{id:'note',case_id}};};
  await host.call(1,'save-a','record_case_note',{case_id:a},write(a));
  const first=store.get(session.id).runScope;
  assert.equal(first.caseId,a);assert.equal(first.turn,1);
  await assert.rejects(host.call(1,'write-b','record_case_note',{case_id:b},write(b)),/案件|归属/);
  let entered,finish;
  const started=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{finish=resolve;});
  const late=host.call(1,'delayed','record_case_note',{case_id:a},async()=>{
    writes.push(a);entered();await gate;return {value:{id:'old-note',case_id:a}};
  });
  await started;binding={project:b,revision:2};
  finish();await assert.rejects(late,/案件|归属/);
  assert.equal((await host.start(1)).kind,'reject','another model step cannot consume the new case during the old turn');
  await assert.rejects(host.call(1,'after-bind','export_case',{case_id:b},write(b)),/案件|归属/);
  host.end(1);
  const reopened=boot();
  assert.deepEqual(store.get(session.id).runScope,first);
  assert.equal((await reopened.start(1)).kind,'reject','unfinished/previous admission cannot start the same turn after restart');
  assert.equal((await reopened.start(2)).kind,'enter');
  await assert.rejects(reopened.call(1,'stale','record_case_note',{case_id:b},write(b)),/案件|归属/);
  await reopened.call(2,'new-turn','record_case_note',{case_id:b},write(b));
  const second=store.get(session.id).runScope;
  assert.notEqual(second.runId,first.runId);assert.equal(second.caseId,b);
  assert.deepEqual(writes,[a,a,b],'the old completed write stays under A; no late write reaches B');
});

test('an unfiled case image can be checked without exposing the desktop or other local files',async t=>{
  const {dir}=fixture(t),hooks=new Map(),hidden=new Set(),binding={project:'inbox',revision:0};
  const risky=['mcp__windows__Screenshot','mcp__bb_browser__browser','wechat_send_file','cua','exec','read','read_image'];
  const legal=['mcp__qx_knowledge__read_law','mcp__qx_legal__get_case'];
  installWorkflows({on:(name,fn)=>hooks.set(name,fn),serial:async()=>binding,bail:()=>binding,
    tools:{getAll:()=>[...risky,...legal].map(name=>({name}))},
    effect:fn=>fn(),systemPrompt:{context(){}},connection:{fetch:{register(){}}}},{directory:dir,materialWorkspace:dir});
  const agent={session:{id:'unfiled'},ctx:{tools:{restrict:({deny})=>{deny.forEach(n=>hidden.add(n));return ()=>hidden.clear();}}}};
  const photo={type:'image',attachment:{mediaType:'image/png',attachmentId:'sha256:'+'a'.repeat(64)}};
  const claim=(text,turn=2)=>hooks.get('agent/inbox/claimed')({agent,turn,message:{role:'user',source:{kind:'user'},content:[photo,{type:'text',text}]}});
  const call=name=>hooks.get('tools/execute')({name,agent,arguments:{},signal:new AbortController().signal},async()=>true);
  claim('继续，按我发的图核对本案材料。');
  assert.deepEqual(hidden,new Set(risky));
  hooks.get('agent/inbox/claimed')({agent,turn:2,message:{role:'user',source:{kind:'user'},content:[{type:'text',text:'再看一下。'}]}});
  assert.deepEqual(hidden,new Set(risky));
  for(const name of [...risky,'run_code'])await assert.rejects(call(name),/图片/);
  for(const name of legal)assert.equal(await call(name),true);
  hooks.get('session/event')(agent.session,{type:'turn/end',data:{turn:2}});
  assert.equal(hidden.size,0);
  claim('看一下这个界面上的按钮',3);
  assert.equal(hidden.size,0);
  assert.equal(await call('read'),true);
});

test('case work cannot use unbound desktop, browser, delivery or filesystem tools to bypass material admission',async t=>{
  const {dir,store}=fixture(t),workspace=join(dir,'workspace'),hooks=new Map();
  mkdirSync(join(workspace,'.qx-materials'),{recursive:true});
  const db=new DatabaseSync(join(workspace,'.qx-materials','index.sqlite'));
  const a='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',b='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  db.exec('CREATE TABLE legal_material_links(case_id TEXT,path TEXT,link_id TEXT,version INTEGER,sha256 TEXT)');
  for(const [id,path] of [[a,'A.txt'],[b,'B.txt']]){
    writeFileSync(join(workspace,path),id);
    db.prepare('INSERT INTO legal_material_links VALUES(?,?,?,1,?)').run(id,path,id,createHash('sha256').update(id).digest('hex'));
  }
  db.close();
  let binding={project:a,revision:1},dispatches=0;
  const imageHash=createHash('sha256').update('synthetic image').digest('hex');
  const images=join(workspace,'inbox/.harness/attachments/v1/objects',imageHash.slice(0,2));
  mkdirSync(images,{recursive:true});writeFileSync(join(images,imageHash),'synthetic image');
  const blocked=['mcp__windows__Screenshot','mcp__windows__Click','mcp__windows__PowerShell','mcp__windows__Clipboard',
    'mcp__bb_browser__browser','mcp__agent_desktop__desktop_batch','mcp__agent_desktop__desktop_screenshot',
    'mcp__scrapling__browser_actions','mcp__scrapling__make_request','wechat_send_file','feishu_send_file',
    'read_mcp_resource','spawn_teammate','write','edit','glob','grep','apply_patch','pwsh','run_code',
    'cua','cua_run_code','cua_click','cua_screenshot','subagent','subagent_fork','workflow',
    'working_directory','send_message','interrupt_agent','wait_agent','list_agents',
    'team_task_create','team_task_list','team_task_get','team_task_update'];
  const permitted='mcp__qx_legal__get_case',hidden=new Set();
  installWorkflows({on:(name,fn)=>hooks.set(name,fn),serial:async()=>binding,bail:()=>binding,
    attachments:{fileHostPath:()=>join(workspace,'A.txt'),imageHostPath:()=>join(images,imageHash)},
    tools:{getAll:()=>[...blocked,permitted].map(name=>({name}))},
    effect:fn=>fn(),systemPrompt:{context(){}},connection:{fetch:{register(){}}}},{directory:dir,materialWorkspace:workspace});
  const agent={session:{id:'bound'},ctx:{tools:{restrict:({deny})=>{deny.forEach(n=>hidden.add(n));return ()=>hidden.clear();}}}};
  let turn=1;
  const signal=new AbortController().signal,message={source:{kind:'user'},role:'user',content:[{type:'text',text:'请核对材料目录'}]};
  const previous={...message,content:[{type:'image',attachment:{mediaType:'image/png',bytes:15,width:1,height:1,
    attachmentId:'sha256:'+imageHash}},{type:'file',attachment:{name:'A.txt',bytes:a.length,
    attachmentId:'sha256:'+createHash('sha256').update(a).digest('hex')}}]};
  const call=(name,args={})=>{
    const callId='call-'+name;
    hooks.get('session/event')(agent.session,{type:'assistant/message',data:{turn,message:{content:[{type:'tool-call',name,id:callId}]}}});
    return hooks.get('tools/execute')({name,callId,agent,signal,arguments:args},async()=>{dispatches++;return {value:args.file_path};});
  };
  hooks.get('agent/inbox/claimed')({agent,turn,message});
  await hooks.get('agent/pre-step')({agent,turn,signal,messages:[previous]},()=>({kind:'enter'}));
  for(const name of ['read','read_image'])await assert.rejects(call(name,{file_path:'B.txt'}),/材料|本案/);
  for(const name of blocked)await assert.rejects(call(name,{arguments:['eval','untrusted','--tab','fake'],confirmed:true}),/本案|案件/);
  assert.equal(dispatches,0);
  assert.deepEqual(hidden,new Set(blocked.filter(name=>name!=='run_code')));
  const prompt=hooks.get('system-prompt/assemble');
  const assemble=async names=>{
    const view={session:agent.session,ctx:{tools:{get:(name,scope)=>scope===undefined||scope===view&&names.includes(name)}}};
    const sections=['qunxing:business-workflow','computer-use:dsh-cua','team:policy'].map(name=>({name}));
    return (await prompt(null,{agent:view},async()=>({sections}))).sections.map(s=>s.name);
  };
  assert.deepEqual(await assemble([]),['qunxing:business-workflow']);
  assert.deepEqual(await assemble(['cua','team_task_list']),['qunxing:business-workflow','computer-use:dsh-cua','team:policy']);
  assert.equal((await call('read',{file_path:'A.txt'})).value,'A.txt');
  await call('read_image',{file_path:join(images,imageHash)});
  writeFileSync(join(workspace,'A.txt'),'替换后的文件');
  await assert.rejects(call('read',{file_path:'A.txt'}),/材料/);
  binding={project:b,revision:2};
  await assert.rejects(call('read',{file_path:'B.txt'}),/案件/);
  hooks.get('session/event')(agent.session,{type:'turn/end',data:{turn}});
  assert.equal(hidden.size,0);
  await assert.rejects(call('mcp__windows__Click'),/案件/);
  assert.equal(dispatches,2);
  writeFileSync(join(workspace,'A.txt'),a);
  turn++;
  await hooks.get('agent/pre-step')({agent,turn,signal,messages:[previous,message]},()=>({kind:'enter'}));
  await assert.rejects(call('read',{file_path:'A.txt'}),/材料|本案/);
  await assert.rejects(call('read_image',{file_path:join(images,imageHash)}),/材料|本案/);
  assert.equal(dispatches,2);
  agent.session={id:'ordinary'};binding={project:'inbox',revision:0};
  await call('mcp__agent_desktop__desktop_version');
  assert.equal(dispatches,3);
  store.update('ordinary',{mode:'case',revision:0});
  await assert.rejects(call('mcp__bb_browser__browser'),/案件/);
});

test('bound legal workflows and ordinary conversations share case and material version admission',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'qx-scope-')),store=new WorkflowStore(dir),workspace=join(dir,'workspace');
  mkdirSync(join(workspace,'.qx-materials'),{recursive:true});
  const db=new DatabaseSync(join(workspace,'.qx-materials','index.sqlite'));t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  db.exec('CREATE TABLE legal_material_links(case_id TEXT,path TEXT,link_id TEXT,version INTEGER,sha256 TEXT);CREATE TABLE legal_hearings(id TEXT,case_id TEXT)');
  const a='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',b='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',old='a'.repeat(64),replacement='b'.repeat(64);
  const insert=db.prepare('INSERT INTO legal_material_links VALUES(?,?,?,?,?)');
  insert.run(a,'terms.txt','old',1,old);db.prepare('INSERT INTO legal_hearings VALUES(?,?)').run('hearing-b',b);
  const hooks=new Map(),lookups=[],cases=new Map();let seq=0,bodyRuns=0;
  const host={on:(name,handler)=>hooks.set(name,handler),bail:(name,id)=>name==='qx/knowledge/current-binding'&&cases.get(id),serial:async(name,id)=>{
    lookups.push([name,id]);return cases.get(id)||{project:'inbox',revision:0};
  },effect:fn=>fn(),systemPrompt:{context(){}},connection:{fetch:{register(){}}}};
  installWorkflows(host,{directory:dir,materialWorkspace:workspace});
  const enter=async(id,mode,turn=1,messages=[])=>{
    if(mode)store.update(id,{mode,revision:0});
    const restrictions=[],controller=new AbortController(),signal=controller.signal;
    const agent={session:{id},ctx:{tools:{get:()=>true,restrict:({allow})=>{restrictions.push(allow);return ()=>restrictions.splice(restrictions.indexOf(allow),1);}}}};
    for(const message of messages)hooks.get('agent/inbox/claimed')({agent,turn,message});
    const assembled=restrictions.flat();
    const admission=await hooks.get('agent/pre-step')({agent,turn,signal,messages},()=>({kind:'enter',messages}));
    assert.equal(admission.kind,'enter');
    const run=(name,args,body=async()=>{bodyRuns++;return {value:{}};})=>{
      const callId='id-'+(++seq),exec={name,callId,agent,signal,arguments:args};
      hooks.get('session/event')(agent.session,{type:'assistant/message',data:{turn,message:{content:[{type:'tool-call',id:callId,name}]}}});
      return hooks.get('tools/execute')(exec,()=>body(exec.arguments,exec));
    };
    const event=(type,data)=>hooks.get('session/event')(agent.session,{type,data:{turn,...data}});
    return {run,event,admission,restrictions,controller,assembled};
  };
  await enter('plain',null);assert.equal(store.get('plain'),null);
  assert.deepEqual(lookups.filter(row=>row[1]==='plain').map(row=>row[0]),['qx/knowledge/current-binding']);
  const autoText={role:'user',source:{kind:'user'},content:[{type:'text',text:'请根据当前案件准备现在这一步要交出去的 Word。'}]};
  const listHost=async()=>({value:'unbound or different task'});
  const unbound=await enter('plain-doc',null,1,[autoText]);
  assert.equal((await unbound.run('glob',{},listHost)).value,'unbound or different task');
  cases.set('bound-doc',{project:a,revision:1});
  const auto=await enter('bound-doc',null,1,[autoText]);
  for(const name of ['glob','grep','mcp__windows__FileSystem','mcp__windows__PowerShell'])
    await assert.rejects(auto.run(name,{mode:'list'}),/read_case_material/);
  await assert.rejects(auto.run('mcp__qx_materials__generate_document_from_template',{defer_formalities:true}),/本轮当前案件的原件/);
  const readNote=text=>auto.run('mcp__qx_legal__read_case_material',{case_id:a,path:'terms.txt'},async()=>{
    const content=[{type:'text',text:JSON.stringify({case_id:a,path:'terms.txt',sha256:old,material_version:1,chunks:[{text}]})}];
    return {isError:false,value:{content},content};
  });
  const selected=()=>auto.run('mcp__qx_materials__list_document_templates',{template_id:'proc-arbitration-claim'},async()=>{
    const content=[{type:'text',text:JSON.stringify({templates:[{id:'proc-arbitration-claim'}]})}];
    return {isError:false,value:{content},content};
  });
  await selected();
  const afterRead=JSON.parse((await readNote('仲裁程序进度待确认。')).value.content[0].text);
  assert.equal(afterRead.sha256,old);assert.deepEqual(afterRead.chunks,[{text:'仲裁程序进度待确认。'}]);
  assert.deepEqual(afterRead.draft_clarification,{template_id:'proc-arbitration-claim',question:'目前仅咨询、已正式受理，还是已经作出裁决？',binding_revision:1});
  const detail=await selected();
  assert.equal(JSON.parse(detail.content[0].text).status,'needs_clarification');
  assert.deepEqual(JSON.parse(detail.content[0].text).draft_clarification,afterRead.draft_clarification);
  await assert.rejects(auto.run('mcp__qx_materials__generate_document_from_template',{template_id:'proc-arbitration-claim',defer_formalities:true}),/请先问律师/);
  await assert.rejects(auto.run('mcp__qx_materials__write_word_draft',{filename:'仲裁申请书.docx'}),/请先问律师/);
  await auto.run('mcp__qx_materials__write_word_draft',{filename:'授权委托书.docx'},listHost);
  await readNote('另经核实，目前仅咨询，尚未申请仲裁。');
  await auto.run('mcp__qx_materials__write_word_draft',{filename:'仲裁申请书.docx'},listHost);
  for(const name of ['progress','answer'])insert.run(b,name+'.txt',name,1,old);
  cases.set('two-docs',{project:b,revision:2});
  const dual=await enter('two-docs',null,1,[autoText]);
  await dual.run('mcp__qx_materials__list_document_templates',{template_id:'proc-arbitration-claim'},async()=>({value:{templates:[{id:'proc-arbitration-claim'}]}}));
  const linked=(name,text)=>dual.run('mcp__qx_legal__read_case_material',{case_id:b,path:name+'.txt'},async()=>({value:{
    case_id:b,path:name+'.txt',sha256:old,material_version:1,total_chunks:1,chunks:[{ordinal:0,text}]}}));
  const first=await linked('progress','仲裁程序进度待确认。');
  const decoded=r=>r.value.content?JSON.parse(r.value.content[0].text):r.value;
  assert.equal(decoded(first).draft_clarification,undefined);
  await assert.rejects(dual.run('mcp__qx_materials__generate_document_from_template',{template_id:'proc-arbitration-claim',defer_formalities:true}),/其余关联原件/);
  const second=await linked('answer','本人确认，只是咨询，从未向仲裁委员会正式提出仲裁。');
  assert.equal(decoded(second).draft_clarification,undefined);
  const reply=text=>({role:'user',source:{kind:'user'},content:[{type:'text',text}]});
  const fieldText='下周到园区看出租车间的屋面能不能做发电项目。请结合案卷把已查清和待核实的事项整理好，让法务和总工带去现场逐项核对、补记并签字。';
  for(const [id,question,bound,want] of [
    ['field',fieldText,true,true],['field-else',fieldText+'并评估工程是否合法。',true,false],
    ['site-note','在异地仓库踏勘，做一份供现场查验、填写和会签的表。',true,true],['field-free',fieldText,false,false]]){
    if(bound)cases.set(id,{project:a,revision:1});
    const admission=await enter(id,null,1,[reply(question)]);
    assert.equal(admission.assembled.length,want?5:0);
    const hint=admission.admission.messages.find(m=>m.source.kind==='qx-field-checklist');
    assert.equal(!!hint,want);
    if(hint){
      assert.match(hint.content[0].text,/完整内置目录/);assert.doesNotMatch(hint.content[0].text,/dd-solar/);
      const details=()=>admission.run('mcp__qx_materials__list_document_templates',{template_id:'dd-solar'},async()=>({value:{
        templates:[{id:'dd-solar',kind:'practice',name:'现场资料与屋顶使用核查表'}]}}));
      const read=()=>admission.run('mcp__qx_legal__read_case_material',{case_id:a,path:'terms.txt'},async()=>({value:{
        case_id:a,path:'terms.txt',sha256:old,material_version:1,total_chunks:1,chunks:[{ordinal:0,text:'现场查验资料。'}]}}));
      const [firstResult,lastAction]=id==='field'?[await read(),details]:[await details(),read];
      assert.equal(decoded(firstResult).field_record,undefined);
      const ready=decoded(await lastAction());
      assert.deepEqual(ready.field_record,{template_id:'dd-solar',binding_revision:1});
      await admission.run('mcp__qx_materials__generate_document_from_template',{template_id:'dd-solar',data:{},defer_formalities:true},
        async(args,exec)=>{assert.equal(exec.qxFieldRecord,id==='field'?'legal_engineering':'review');return {isError:true,content:[{type:'text',text:'合成调用仅检查可信工作流元数据'}]};});
    }
    admission.event('turn/end',{reason:{kind:'completed'}});
    assert.equal(admission.restrictions.length,0);
  }
  const replyText='确认了，以前只是打电话咨询过，没有立案，也没有裁决。现在要第一次正式提出请求，就按材料里的金额和约定的机构办。';
  for(const [id,ending,next,extra] of [['resume','completed',2,''],['changed','completed',2,'同时分析时效。'],['gap','completed',3,''],['rebound','completed',2,''],['cancel','aborted',2,''],['unasked','completed',2,'']]){
    cases.set(id,{project:a,revision:1});
    const firstTurn=await enter(id,null,1,[autoText]);
    await firstTurn.run('mcp__qx_materials__list_document_templates',{template_id:'proc-arbitration-claim'},async()=>({value:{templates:[{id:'proc-arbitration-claim'}]}}));
    const read=await firstTurn.run('mcp__qx_legal__read_case_material',{case_id:a,path:'terms.txt'},async()=>({value:{
      case_id:a,path:'terms.txt',sha256:old,material_version:1,total_chunks:1,chunks:[{ordinal:0,text:'仲裁程序进度待确认。'}]}}));
    const marker=decoded(read).draft_clarification;
    assert.equal(marker.template_id,'proc-arbitration-claim');
    if(id!=='unasked')firstTurn.event('assistant/message',{message:{content:[{type:'text',text:marker.question}]}});
    firstTurn.event('turn/end',{reason:{kind:ending}});
    assert.equal(!!store.get(id).runScope.draftFollowup,ending==='completed'&&id!=='unasked');
    if(id==='rebound')cases.set(id,{project:b,revision:2});
    const secondTurn=await enter(id,null,next,[reply(replyText+extra)]);
    assert.equal(secondTurn.restrictions.length,id==='resume'?1:0);
    assert.equal(secondTurn.assembled.length,id==='resume'?5:0);
    assert.equal(secondTurn.admission.messages.some(m=>m.source.kind==='qx-draft-continuation'),id==='resume');
    if(id==='resume'){
      assert.ok(secondTurn.restrictions[0].includes('mcp__qx_legal__read_case_material'));
      assert.ok(!secondTurn.restrictions[0].includes('mcp__qx_knowledge__search_law'));
      await assert.rejects(secondTurn.run('mcp__qx_materials__generate_document_from_template',{template_id:marker.template_id,defer_formalities:true}),/本轮当前案件的原件/);
      await secondTurn.run('mcp__qx_legal__read_case_material',{case_id:a,path:'terms.txt'},async()=>({value:{
        case_id:a,path:'terms.txt',sha256:old,material_version:1,total_chunks:1,chunks:[{ordinal:0,text:'经办登记记载仲裁程序进度待确认。'}]}}));
      for(const name of ['generate_document_from_template','write_word_draft']){
        await assert.rejects(secondTurn.run('mcp__qx_materials__'+name,{defer_formalities:true,template_id:marker.template_id,
          data:{'事实与理由':'依据《中华人民共和国民法典》第五百七十七条应承担违约责任。'}}),/法条原文读取收据/);
      }
      secondTurn.controller.abort();assert.equal(secondTurn.restrictions.length,0);
    }
    secondTurn.event('turn/end',{reason:{kind:'completed'}});
    assert.equal(store.get(id).runScope.draftFollowup,undefined);
  }
  const active=[];
  for(const mode of ['contract','case','hearing','reception',null]){
    const id='session-'+(mode||'free');
    cases.set(id,{project:a,revision:1});
    const {run}=await enter(id,mode);
    assert.deepEqual(store.get(id).runScope.materialVersions,[{path:'terms.txt',link_id:'old',version:1,sha256:old}]);
    await assert.rejects(run('mcp__qx_legal__record_case_note',{case_id:b}),/案件|归属/);
    const dossier='mcp__qx_legal__generate_judge_dossier';
    await assert.rejects(run(dossier,{case_id:a,spec:{case_id:b}}),/案件|归属/);
    await assert.rejects(run(dossier,{spec:JSON.stringify({case_id:b})}),/案件|归属/);
    await run(dossier,{spec:{title:'提纲'}},async args=>{
      assert.equal(args.spec.case_id,a);
      return {value:{case_id:a}};
    });
    await assert.rejects(run('mcp__qx_legal__record_hearing_turn',{hearing_id:'hearing-b'}),/案件|归属/);
    active.push({id,run});
  }
  assert.equal(store.list().some(row=>row.sessionId==='session-free'),false);
  assert.equal(instructionsFor(store.get('session-free')),'');
  const draftRel='drafts/'+a+'/test.docx',target=join(workspace,draftRel);
  mkdirSync(join(workspace,'drafts',a),{recursive:true});writeFileSync(target,'synthetic');
  const sha256=createHash('sha256').update('synthetic').digest('hex');
  const output={path:target,sha256,delivery:{case_id:a,documents:[{path:target,sha256}]}};
  const draftRun=active[1].run,inspect='mcp__qx_materials__inspect_word_document';
  await assert.rejects(draftRun(inspect,{path:draftRel}),/材料版本/);
  await draftRun('mcp__qx_materials__generate_document_from_template',{},async()=>({value:output}));
  await draftRun(inspect,{path:draftRel},async()=>({value:{source_sha256:sha256}}));
  await assert.rejects(draftRun('mcp__qx_materials__parse_material',{path:draftRel}),/材料版本/);
  await assert.rejects(active[0].run(inspect,{path:draftRel}),/材料版本/);
  writeFileSync(target,'changed after generation');
  await assert.rejects(draftRun(inspect,{path:draftRel}),/材料版本/);
  insert.run(a,'terms.txt','new',2,replacement);
  const [{run}]=active;
  const read='mcp__qx_legal__read_case_material';
  await run(read,{case_id:a,path:'terms.txt'},async args=>{
    assert.equal(args.version,1);return {value:{case_id:a,path:'terms.txt',sha256:old,material_version:1,chunks:[{text:'old'}]}};
  });
  await assert.rejects(run(read,{case_id:a,path:'terms.txt',version:2}),/材料版本|固定/);
  await assert.rejects(run(read,{case_id:a,path:'terms.txt'},async()=>({value:{case_id:a,path:'terms.txt',sha256:replacement,material_version:2}})),/材料版本|固定/);
  await assert.rejects(run('mcp__qx_legal__search_case_materials',{case_id:a,query:'new'}),/材料版本|固定/);
  for(const {id,run:call} of active){
    cases.set(id,{project:b,revision:2});
    await assert.rejects(call('mcp__qx_materials__write_word_draft',{filename:'late.docx'}),/案件|归属/);
  }
  assert.equal(bodyRuns,0);
});
