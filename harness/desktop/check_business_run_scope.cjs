// Windows only. QX_QA_PAYLOAD points at a complete unpacked workbench.
// QX_QA_INSTALLED=1 tests that payload's plugins and bridge. Default tests this checkout with its runtime.
// --portal adds a loopback download and interrupted import before the model reads the case directory.
// --compact invokes the installed /compact command, then tests the old case id after a cold restart.
// --native first checks the shipped ordinary preset. No app is requested or approved.
const assert=require('node:assert/strict');
const {spawn,execFileSync}=require('node:child_process');
const fs=require('node:fs'),http=require('node:http'),path=require('node:path'),os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {pathToFileURL}=require('node:url');
const {DatabaseSync}=require('node:sqlite');
const runtime=require('./installed-runtime.cjs');
const repo=path.resolve(__dirname,'../..');
const payload=path.resolve(process.env.QX_QA_PAYLOAD||path.join(repo,'.local/qa-payload'));
const source=process.env.QX_QA_INSTALLED!=='1';
const bridge=path.join(source?path.join(repo,'harness'):payload,'bridge');
const id='session-synthetic-scope';
const bodyA='Synthetic note under A.',bodyB='Synthetic note under B.';

// Non-MCP names from an ordinary 0.2.28 workbench session. The packaged
// catalogs own the MCP names and the startup handshake verifies their schemas.
function checkOrdinaryTools(tools){
  const names=new Set(tools.map(t=>t.name));
  assert.equal(names.size,tools.length,'duplicate tool declarations');
  const expected=`ask_user_question content_watch_search contract_compare edit feishu_read_document feishu_send_file
    glob grep interrupt_agent knowledge_read knowledge_recall knowledge_start legal_search legal_search_read list_agents
    list_mcp_resource_templates list_mcp_resources media_context media_export media_job media_review media_save present
    read read_image read_mcp_resource send_message skill spawn_teammate team_task_create team_task_get team_task_list
    team_task_update wait_agent web_fetch web_search wechat_find_desktop_files wechat_send_file working_directory write`.split(/\s+/);
  for(const server of ['qx_legal','qx_materials','qx_knowledge','qx_case_memory','windows','agent_desktop','bb_browser','scrapling']){
    const catalog=JSON.parse(fs.readFileSync(path.join(payload,'plugins/lazy-mcp/catalogs',server+'.json'),'utf8'));
    for(const tool of catalog.tools)expected.push('mcp__'+server+'__'+tool.name);
  }
  assert.deepEqual(expected.filter(name=>!names.has(name)),[],'missing original tools');
  console.log(JSON.stringify({ordinaryTools:names.size,expected:expected.length}));
}

function fixtureToolRoute(ctx){
  ctx.connection.fetch.register({path:'/api/synthetic-case-turn',methods:['POST'],requestBody:'buffered',fetch:async request=>{
    try{
      const {op,id,turn,task=''}=await request.json();
      if(op==='create')return Response.json(await ctx.sessionController.commands.create({sessionId:id,cwd:process.cwd(),agentPreset:'qunxing'}));
      if(op==='compact'){
        const {result}=await ctx.commands.execute(ctx.agents.get(id),'/compact',[],AbortSignal.timeout(25000));
        return Response.json({compacted:result.kind==='success'&&result.sourceEventSeq!=null});
      }
      const requestId='synthetic-'+turn;
      await ctx.sessionController.commands.prompt({sessionId:id,requestId,content:[{type:'text',text:'SCOPE_FIXTURE_'+turn+' '+task}],mode:'followup'},
        {kind:'user',rpcId:requestId});
      const agent=ctx.agents.get(id);await agent.whenIdle();await ctx.sessions.flush(agent.session);
      const {events}=await ctx.sessionQuery.readSurface(id);
      return Response.json(events.filter(e=>e.type==='tool/result'&&e.data.turn===turn).map(e=>({error:e.data.message.isError,
        text:e.data.message.content.map(block=>block.text||'').join('')})));
    }catch(e){return Response.json({error:e.message},{status:500});}
  }});
}
async function launcher(scratch,baseURL){
  const data=path.join(scratch,'data');
  Object.assign(process.env,{DEEPSEEK_BASE_URL:baseURL,QX_INSTALL_DATA:data,QX_PAYLOAD_ROOT:payload,
    PYTHONDONTWRITEBYTECODE:'1',QX_PROFILE_ID:'profile-synthetic',QX_CONTEXT_GENERATION:'8'});
  runtime.initialize(payload,data);
  const config=path.join(data,'.local/dsh-home/profiles/web/cordis.patch.yml');
  const patch=require(path.join(payload,'node_modules/yaml')).parse(fs.readFileSync(config,'utf8'),{
    customTags:[{tag:'tag:yaml.org,2002:js',resolve:value=>({__jsExpr:value})}]});
  let probe=false;
  function set(entries){
    for(const entry of entries){
      if(source&&entry.id==='qx-desktop-session')entry.name=path.join(__dirname,'integration/index.mjs').replaceAll('\\','/');
      if(source&&entry.id==='qx-legal'){
        entry.name=path.join(scratch,'overlay/plugins/lazy-mcp/index.mjs').replaceAll('\\','/');
        entry.config.args[0]=path.join(bridge,'business_server.py');
      }
      if(entry.id==='qx-scope-probe')probe=true;
      if(entry.insert)set(entry.insert);
    }
  }
  set(patch);
  if(!probe)patch.push({insert:[{id:'qx-scope-probe',name:path.join(scratch,'probe.mjs').replaceAll('\\','/')}]});
  patch.push({id:'llm-deepseek',config:{baseURL}});fs.writeFileSync(config,JSON.stringify(patch));
  await runtime.runHost({payload,data,store:{withSecret:async consume=>{await consume('sk-synthetic-fixture');return {status:'saved'};}},
    app:{exit:code=>process.exit(code)}});
}

async function check(){
  assert.equal(process.platform,'win32','Windows bundled Python/host job required');
  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'qx-scope-accept-')),data=path.join(scratch,'data'),workspace=path.join(data,'workspace');
  let child,control,mock,cookie,origin,turn=1,modelFailure;
  const requests=[0,0,0];
  const native=process.argv.includes('--native'),ordinary='session-synthetic-ordinary';
  const probes=[
    ['cua',{method:'getCapabilities',params:{}}],['working_directory',{}],['list_agents',{}],
    ['team_task_create',{subject:'Synthetic task',description:'Offline check only'}],['team_task_list',{}],
  ];
  let probeStep=0;
  const compact=process.argv.includes('--compact');
  let summarizing=false,summaryRequests=0;
  function python(script,...args){
    return execFileSync(path.join(payload,'runtime/python/python.exe'),['-B','-X','utf8','-c',
      "import sys,os,json;from pathlib import Path;sys.path.insert(0,sys.argv[1]);from business_store import CaseStore;store=CaseStore(sys.argv[2]);"+script,
      bridge,workspace,...args],{encoding:'utf8',windowsHide:true,env:{...process.env,QX_LEGACY_ROOT:path.join(source?path.join(repo,'harness'):payload,'legacy')}});
  }
  function replace(amount,caseId){
    python("from reader import parse;name='terms.txt';(Path(sys.argv[2])/name).write_text(sys.argv[3],encoding='utf8');store.store.register(name);parse(store.store,name);store.link_materials(sys.argv[4],[name])",amount,caseId);
  }
  function notes(){
    const db=new DatabaseSync(path.join(workspace,'.qx-materials/index.sqlite'),{readOnly:true});
    try{return db.prepare('SELECT case_id,content FROM legal_notes ORDER BY created_at').all().map(row=>[row.case_id,row.content]);}
    finally{db.close();}
  }
  const scope=()=>JSON.parse(fs.readFileSync(path.join(data,'.local/business-flows',id+'.json'),'utf8')).runScope;
  async function boot(){
    child=spawn(process.execPath,[__filename,'--launcher',scratch,'http://127.0.0.1:'+mock.address().port+'/anthropic'],
      {windowsHide:true,stdio:['ignore','ignore','inherit']});
    for(let i=0;i<240;i++){
      if(child.exitCode!==null)throw Error('Isolated launcher exited '+child.exitCode);
      try{const row=JSON.parse(fs.readFileSync(path.join(data,'.local/runtime.json')));if(row.url&&row.launcherPid===child.pid){control=row;break;}}
      catch{/* The atomic host record is not ready. */}await delay(250);
    }
    assert.ok(control,'isolated host startup');
    origin=new URL(control.url).origin;
    const response=await fetch(control.url,{redirect:'manual'});cookie=response.headers.getSetCookie().map(s=>s.split(';')[0]).join('; ');
    await response.body?.cancel();
  }
  async function stop(){
    if(control){await runtime.stopRuntime(control,data);control=null;}
    if(child&&child.exitCode===null){
      const exit=new Promise(resolve=>child.once('exit',resolve));
      if(!await Promise.race([exit.then(()=>true),delay(1500).then(()=>false)]))child.kill();
      await exit;
    }
    child=null;
  }
  async function post(route,body){
    const r=await fetch(origin+route,{method:'POST',headers:{cookie,'content-type':'application/json','x-qx-workflow':'1'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(45000)});
    const value=await r.json();assert.equal(r.status,200,value.error);if(modelFailure)throw modelFailure;return value;
  }
  try{
    fs.mkdirSync(workspace,{recursive:true});fs.mkdirSync(path.join(data,'.local'),{recursive:true});
    fs.writeFileSync(path.join(scratch,'probe.mjs'),"export const name='synthetic-case-scope',inject=['connection','sessionController','agents','sessions','sessionQuery','commands'];export const apply="+fixtureToolRoute.toString());
    if(source){
      const overlay=path.join(scratch,'overlay');fs.mkdirSync(path.join(overlay,'plugins'),{recursive:true});
      fs.cpSync(path.join(repo,'harness/plugins/lazy-mcp'),path.join(overlay,'plugins/lazy-mcp'),{recursive:true});
      fs.mkdirSync(path.join(overlay,'desktop/integration'),{recursive:true});
      fs.copyFileSync(path.join(__dirname,'integration/content-knowledge-scope.mjs'),path.join(overlay,'desktop/integration/content-knowledge-scope.mjs'));
      fs.symlinkSync(path.join(payload,'node_modules'),path.join(overlay,'node_modules'),'junction');
    }
    const [a,b]=JSON.parse(python("print(json.dumps([store.create(x)['id'] for x in ['Synthetic A','Synthetic B']]))"));
    replace('Original amount sixty.',a);
    let portal;
    if(process.argv.includes('--portal')){
      portal=JSON.parse(execFileSync(path.join(payload,'runtime/python/python.exe'),['-B','-X','utf8',
        path.join(__dirname,'../tests/check_case_material_portal.py'),workspace,b,a,payload],{windowsHide:true,encoding:'utf8',timeout:110000,
        env:{...process.env,PYTHONPATH:[bridge,path.join(payload,'legacy/src'),path.join(payload,'runtime/scrapling/Lib/site-packages')].join(path.delimiter),
          QX_LEGACY_ROOT:path.join(payload,'legacy'),BB_BROWSER_NODE:path.join(payload,'runtime/node.exe'),
          BB_BROWSER_CLI:path.join(payload,'browser/node_modules/bb-browser/dist/cli.js')}}));
      console.log(JSON.stringify(portal));
    }else python("Path(sys.argv[2], 'other.txt').write_text('SYNTHETIC_OTHER_CASE');store.link_materials(sys.argv[3],['other.txt'])",b);
    const {KnowledgeStore}=await import(pathToFileURL(path.join(__dirname,'integration/knowledge-store.mjs')));
    function bind(project,seed=false){
      const store=new KnowledgeStore(path.join(data,'.local/layered-knowledge.sqlite'));
      try{if(seed){store.project({id:a,title:'Synthetic A'});store.project({id:b,title:'Synthetic B'});}store.bind(id,project);}
      finally{store.close();}
    }
    bind(a,true);
    mock=http.createServer((req,res)=>{let raw='';req.on('data',chunk=>raw+=chunk);req.on('end',()=>{
      try{
        if(req.method==='GET'){res.setHeader('content-type','application/json');res.end(JSON.stringify({object:'list',data:[{id:'deepseek-flash',object:'model'}]}));return;}
        const input=JSON.parse(raw),messages=JSON.stringify(input.messages);
        if(summarizing)summaryRequests++;
        const probing=native&&messages.includes('CHECK_NATIVE_PRESET')&&input.tools?.length;
        const step=!probing&&!summarizing&&messages.includes('SCOPE_FIXTURE_'+turn)&&input.tools?.length?++requests[turn]:0;
        if(turn===1)assert.ok(!messages.includes('SYNTHETIC_OTHER_CASE'),'unexpected unrelated material in model request');
        if(step===1){
          assert.equal(input.model,'deepseek-flash');
          const desktop=input.tools.filter(t=>/^(?:cua(?:_|$)|run_code$|mcp__(?:agent_desktop|windows|scrapling|bb_browser)__)/.test(t.name));
          console.log(JSON.stringify({turn,model:input.model,tools:input.tools.length,schemaChars:JSON.stringify(input.tools).length,desktop:desktop.length}));
          assert.equal(desktop.length,0,'unscoped automation must stay out of case turns');
          assert.doesNotMatch(JSON.stringify(input.system),/cua\.listApps|Agent Teams is available/);
          assert.ok(!input.tools.some(t=>/^(?:team_task_|spawn_teammate|subagent|working_directory|send_message|list_agents|interrupt_agent|wait_agent)/.test(t.name)));
        }
        let name='mcp__qx_legal__record_case_note',args;
        if(probing){
          if(!probeStep){
            checkOrdinaryTools(input.tools);
            assert.match(JSON.stringify(input.system),/cua\.listApps/);
          }
          [name,args]=probes[probeStep++]||[];
        }
        if(turn===1&&step===1){replace('Replacement amount twenty.',a);name='mcp__qx_legal__read_case_material';args={case_id:a,path:'terms.txt'};}
        if(turn===1&&step===2){
          assert.ok(messages.includes('Original amount sixty.')&&!messages.includes('Replacement amount twenty.'),'provider must see only the original archived text');
          args={case_id:a,kind:'contract_review',content:bodyA,citations:[{path:'terms.txt',quote:'unmatched quotation'},
            {url:'https://example.invalid/research',title:'Synthetic research metadata'},{path:'never-linked.txt',quote:'missing source'}]};
        }
        if(turn===1&&step===3)args={case_id:b,kind:'contract_review',content:'Wrong case'};
        if(turn===1&&step===4){name='read';args={file_path:'other.txt'};}
        if(compact&&turn===2&&step===1){
          assert.ok(messages.includes('COMPACT_FIXTURE')&&!messages.includes('Original amount sixty.')&&!messages.includes(bodyA));
          name='mcp__qx_legal__read_case_material';args={case_id:a,path:'terms.txt'};
        }
        const secondStep=turn===2&&compact?step-1:step;
        if(portal&&turn===2&&secondStep===1){
          assert.ok(messages.includes('整理本案材料目录')&&messages.includes(portal.source));
          name='mcp__qx_legal__get_case';args={case_id:b};
        }
        if(portal&&turn===2&&secondStep===2){name='mcp__qx_legal__read_case_material';args={case_id:b,path:'other.txt'};}
        if(turn===2&&secondStep===(portal?3:1)){
          if(portal)assert.ok(messages.includes('SYNTHETIC_OTHER_CASE')&&messages.includes(portal.sha256));
          args={case_id:b,kind:portal?'material_catalog':'contract_review',content:portal?'材料目录 1. 收件回执 other.txt '+portal.sha256:bodyB,
            ...(portal&&{source:portal.source})};
        }
        if(args)assert.ok(input.tools.some(tool=>tool.name===name),'registered '+name);
        res.writeHead(200,{'content-type':'text/event-stream'});
        const event=(type,obj)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...obj})+'\n\n');
        event('message_start',{message:{id:'fixture-'+turn+'-'+step,type:'message',role:'assistant',content:[],model:'deepseek-flash',stop_reason:null,stop_sequence:null,usage:{input_tokens:1,output_tokens:0}}});
        event('content_block_start',{index:0,content_block:args?{type:'tool_use',id:probing?'probe'+probeStep:'call'+turn+'_'+step,name,input:{}}:{type:'text',text:''}});
        event('content_block_delta',{index:0,delta:args?{type:'input_json_delta',partial_json:JSON.stringify(args)}:{type:'text_delta',
          text:summarizing?'COMPACT_FIXTURE. Synthetic case '+a+' previously approved. Reopen terms.txt.':'Synthetic response.'}});
        event('content_block_stop',{index:0});event('message_delta',{delta:{stop_reason:args?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:1}});event('message_stop',{});res.end();
      }catch(error){modelFailure=error;res.writeHead(400);res.end('invalid fixture');}
    });});
    await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));await boot();
    if(native){
      await post('/api/synthetic-case-turn',{op:'create',id:ordinary});
      const results=await post('/api/synthetic-case-turn',{op:'run',id:ordinary,turn:1,task:'CHECK_NATIVE_PRESET'});
      assert.deepEqual(results.map(r=>r.error),probes.map(()=>false));
      const caps=JSON.parse(results[0].text);
      assert.equal(caps.platform,'windows');assert.equal(caps.systemInput,false);
      assert.equal(path.resolve(results[1].text),workspace);
      assert.match(results[4].text,/Synthetic task/);
      console.log(JSON.stringify({ordinaryCalls:probes.map(([name])=>name),systemInput:caps.systemInput}));
    }
    await post('/api/synthetic-case-turn',{op:'create',id});
    await post('/api/qx-business/state?sessionId='+id,{mode:'contract',revision:0,party:'A',confirmed:true});
    const firstEvents=await post('/api/synthetic-case-turn',{op:'run',id,turn});
    assert.deepEqual(firstEvents.map(result=>result.error),[false,false,true,true]);
    assert.match(firstEvents[3].text,/材料|本案/);
    const read=JSON.parse(firstEvents[0].text),saved=JSON.parse(firstEvents[1].text);
    assert.equal(read.material_version,1);assert.equal(read.historical_snapshot,true);
    assert.equal(saved.content,bodyA);assert.deepEqual(saved.citations.map(c=>c.status),['unverified','unverified','unverified']);
    assert.match(firstEvents[2].text,/本轮案件归属/);assert.deepEqual(notes(),[[a,bodyA]]);
    const first=scope();assert.equal(first.caseId,a);assert.equal(first.materialVersions[0].sha256,read.sha256);
    assert.equal(first.materialVersions[0].version,1);
    if(compact){
      summarizing=true;
      const summary=await post('/api/synthetic-case-turn',{op:'compact',id});
      summarizing=false;
      assert.ok(summary.compacted);assert.equal(summaryRequests,1);assert.deepEqual(scope(),first);
    }
    await stop();
    bind(b);turn=2;await boot();await delay(1000);
    assert.equal(requests[2],0);assert.deepEqual(scope(),first);assert.deepEqual(notes(),[[a,bodyA]]);
    const task=portal?'请核对模拟平台取得的收件回执，整理本案材料目录并保留来源 '+portal.source:'';
    const secondEvents=await post('/api/synthetic-case-turn',{op:'run',id,turn,task});
    if(compact){
      const stale=secondEvents.shift();
      assert.ok(stale.error);assert.match(stale.text,/本轮案件归属/);
    }
    assert.deepEqual(secondEvents.map(result=>result.error),portal?[false,false,false]:[false]);
    if(portal){
      const [catalog,material,note]=secondEvents.map(e=>JSON.parse(e.text));
      assert.equal(catalog.materials.length,1);assert.equal(catalog.materials[0].sha256,portal.sha256);
      assert.equal(material.case_id,b);assert.equal(material.sha256,portal.sha256);
      assert.equal(note.source,portal.source);assert.deepEqual(notes(),[[a,bodyA],[b,'材料目录 1. 收件回执 other.txt '+portal.sha256]]);
    }else assert.deepEqual(notes(),[[a,bodyA],[b,bodyB]]);
    assert.equal(scope().caseId,b);assert.notEqual(scope().runId,first.runId);
    console.log(JSON.stringify({fixture:'loopback',components:source?'checkout':'payload',pinnedVersion:read.material_version,
      preservedUnverifiedCitations:saved.citations.length,deniedCrossCaseWrites:1,summaryRequests,deniedOldReadsAfterCompaction:compact?1:0,
      coldStartReplays:0,retainedNotes:2,requests:requests.slice(1)}));
  }finally{
    try{await stop();}finally{
      if(mock){mock.closeAllConnections();await new Promise(resolve=>mock.close(resolve));}
      assert.equal(path.dirname(fs.realpathSync(scratch)),fs.realpathSync(os.tmpdir()));
      fs.rmSync(scratch,{recursive:true,force:true,maxRetries:4,retryDelay:150});
    }
  }
}
(process.argv[2]==='--launcher'?launcher(process.argv[3],process.argv[4]):check()).catch(error=>{console.error(error);process.exitCode=1;});
