import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,rename,writeFile} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {setTimeout as pause} from 'node:timers/promises';
import {apply} from './index.mjs';

const python=process.env.QX_TEST_PYTHON;
test('isolated Harness bridge workflow: original Host, upload, citations, backup and merge', {skip:!python}, async()=>{
  const workspaces=[];const disposers=[];
  async function service(){
    const workspace=await mkdtemp(join(tmpdir(),'qx-kb-routes-'));workspaces.push(workspace);
    const routes=new Map();
    apply({connection:{fetch:{register:r=>routes.set(r.path,r)}},effect:f=>disposers.push(f())},{workspace,python});
    return async(path,options={})=>{
      const request=new Request('http://dsh.internal/api/qx-knowledge/'+path,{...options,
        headers:{host:'127.0.0.1:3080','x-qx-knowledge':'1',
          ...(options.method==='POST'?{origin:'http://127.0.0.1:3080'}:{}),...options.headers}});
      const route=routes.get(new URL(request.url).pathname);
      assert.ok(route);assert.ok(route.methods.includes(request.method));
      return route.fetch(request);
    };
  }
  async function body(response){const data=await response.json();assert.ok(response.ok,JSON.stringify(data));return data;}
  try{
    const request=await service();
    assert.equal((await request('backup',{method:'POST',headers:{'x-qx-knowledge':''}})).status,403);
    assert.equal((await request('backup',{method:'POST',headers:{origin:'https://attacker.invalid'}})).status,403);
    assert.equal((await request('backup',{method:'POST',headers:{origin:'http://127.0.0.1:3081'}})).status,403);
    assert.equal((await request('backup',{method:'POST',headers:{origin:'http://dsh.internal'}})).status,403);
    assert.equal((await request('upload',{method:'POST',headers:{'x-qx-filename':'..%2Fbad.txt'},body:'x'})).status,400);
    const uploaded=await body(await request('upload',{method:'POST',headers:{origin:'http://127.0.0.1:3080','x-qx-filename':encodeURIComponent('范本.txt')},body:'x'.repeat(3998)+'劳动合同解除'}));
    let ready=false;
    for(let attempt=0;attempt<150;attempt++){
      const catalog=await body(await request('documents'));
      if(catalog.documents[0]?.state==='error')assert.fail(catalog.documents[0].error);
      if(catalog.documents[0]?.state==='ready'&&!catalog.documents[0]?.busy){ready=true;break;}
      await pause(200);
    }
    assert.ok(ready,'isolated text indexing completes');
    const found=await body(await request('search?q='+encodeURIComponent('劳动合同')));
    assert.equal(found.matches.length,1);assert.equal(found.matches[0].citations.length,2);
    for(const ref of found.matches[0].citations)await body(await request('citation?reference='+encodeURIComponent(ref.citation)));
    const backup=await body(await request('backup',{method:'POST'}));
    const downloaded=await request(backup.download.split('/api/qx-knowledge/')[1]);
    assert.equal(downloaded.headers.get('content-type'),'application/zip');
    const archive=await downloaded.arrayBuffer();assert.ok(archive.byteLength>0);
    const second=await service();
    const stale=encodeURIComponent(JSON.stringify(['prior-session','other-project',3]));
    const staleRestore=await second('restore',{method:'POST',headers:{'x-qx-upload-scope':stale},body:archive});
    assert.equal(staleRestore.status,409);
    assert.equal((await body(await second('documents'))).documents.length,0);
    const restored=await body(await second('restore',{method:'POST',body:archive}));
    assert.equal(restored.imported,1);
    assert.equal((await body(await second('restore',{method:'POST',body:archive}))).skipped,1);
    assert.equal((await body(await second('search?q='+encodeURIComponent('劳动合同')))).matches[0].citation,found.matches[0].citation);
    assert.equal((await second('restore',{method:'POST',body:'not a zip'})).status,400);
    await body(await second('archive?id='+uploaded.id,{method:'POST'}));
    assert.equal((await body(await second('search?q='+encodeURIComponent('劳动合同')))).matches.length,0);
    await body(await second('archive?id='+uploaded.id+'&restore=1',{method:'POST'}));
    const source=await second('source?id='+uploaded.id);assert.equal(source.headers.get('x-content-type-options'),'nosniff');
    assert.equal((await source.text()).slice(-6),'劳动合同解除');
  }finally{
    for(const dispose of disposers)dispose();
    await pause(300);
    for(const workspace of workspaces)await rm(workspace,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
});

test('private KB history revalidates the saved answer, original, current project and scoped download', {skip:!python}, async()=>{
  const workspace=await mkdtemp(join(tmpdir(),'qx-kb-history-')),routes=new Map(),disposers=[],events=[];
  function caseRecord(source,...args){
    const bridge=fileURLToPath(new URL('../../bridge/',import.meta.url));
    const prep=spawnSync(python,['-c',"import sys;sys.path.insert(0,sys.argv[1]);from business_store import CaseStore;store=CaseStore(sys.argv[2]);"+source,bridge,workspace,...args],{encoding:'utf8'});
    assert.equal(prep.status,0,prep.stderr);return prep.stdout.trim();
  }
  let project=caseRecord("print(store.create('Synthetic Case')['id'])"),revision=1,audit;
  const listeners=new Map(),compacted=[];
  const host={connection:{fetch:{register:r=>routes.set(r.path,r)}},effect:f=>disposers.push(f()),
    on:(name,f)=>listeners.set(name,f),
    serial:async (event,data)=>event==='qx/knowledge/resolve-session'?{project,revision}:
      event==='qx/knowledge/save-answer-check'?(audit=data):event==='qx/knowledge/load-answer-check'?undefined:
      event==='qx/knowledge/current-turn-audit'?{binding:{project,revision}}:true,
    sessionQuery:{readSurface:async()=>({events}),listEvents:async()=>compacted,
      readEvent:async({seq})=>({target:compacted.find(e=>e.seq===seq)})}};
  apply(host,{workspace,python});
  async function call(path,method='GET',body,headers={}){
    const u=new URL('http://local/api/qx-knowledge/'+path);
    return routes.get(u.pathname).fetch(new Request(u,{method,headers:{'x-qx-knowledge':'1','x-qx-session':'demo',...headers},body}));
  }
  try{
    const original='合成条款：收到后登记。';
    const scope=(await (await call('documents')).json()).uploadScope;
    const staleBody=new ReadableStream({pull(controller){
      revision++;
      controller.enqueue(new TextEncoder().encode('过期上传'));
      controller.close();
    }});
    const transfer=routes.get('/api/qx-knowledge/upload');
    const changed=await transfer.fetch(new Request('http://local/api/qx-knowledge/upload',{method:'POST',duplex:'half',
      headers:{'x-qx-knowledge':'1','x-qx-session':'demo','x-qx-upload-scope':scope,'x-qx-filename':'changed.txt'},body:staleBody}));
    assert.equal(changed.status,409);
    assert.equal((await (await call('documents')).json()).documents.length,0);
    const uploaded=await (await call('upload','POST',original,{'x-qx-filename':'test.txt'})).json();
    let data;
    for(let i=0;i<150;i++){
      const status=await (await call('documents')).json();
      if(status.documents[0]?.state==='error')assert.fail(status.documents[0].error);
      if(status.documents[0]?.state==='ready'&&!status.documents[0]?.busy){
        data=await (await call('read?id='+uploaded.id)).json();break;
      }
      await pause(150);
    }
    assert.ok(data?.chunks.length);
    const c=data.chunks[0],ref=c.citation;
    // A real live session owns the raw call but its surface only contains the user and the result.
    const dsh=createRequire(realpathSync(new URL('../../node_modules/@deepseek-ai/dsh/package.json',import.meta.url)));
    const base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'));
    const moduleOf=n=>import(pathToFileURL(base.resolve('@deepseek-ai/'+n)));
    const {Context}=await moduleOf('cordis'),native=new Context(),oldQuery=host.sessionQuery;
    try{
      for(const name of ['dsh-session-projection','dsh-session-store','dsh-session-data-persisted','dsh-session-query']){
        const plugin=await moduleOf(name);await native.plugin(plugin.default||plugin);
      }
      host.sessionQuery=native.sessionQuery;
      const active=native.sessions.prepare(await native.sessionData.create('demo-live',{cwd:workspace}),{mode:'create'});
      const detach=native.sessions.enter(active);
      native.sessions.announce(active);
      native.effect(()=>detach);
      active.append('turn/start',{turn:1});
      active.append('user/message',{id:'user-1',role:'user',source:{kind:'user'},content:[{type:'text',text:'合成查询'}]},{surfaceOp:'append'});
      const call=active.append('tool/call',{turn:1,step:1,name:'mcp__qx_knowledge__read_knowledge',arguments:JSON.stringify({document_id:uploaded.id}),callId:'r'});
      active.append('tool/result',{turn:1,step:1,message:{id:'result-1',role:'tool',toolCallId:'r',source:{kind:'tool',callId:'r'},
        content:[{type:'text',text:JSON.stringify(data)}]}},{surfaceOp:'append',sourceEventSeqs:[call.seq]});
      const recheck=()=>listeners.get('qx/knowledge/recheck-read')({sessionId:active.id,scope:{project,revision},receipt:c.receipt});
      const finalAccess=async()=>listeners.get('qx/knowledge/check-final-access')({sessionId:active.id,
        scope:{project,revision},messages:(await active.deriveMessages())});
      assert.deepEqual((await host.sessionQuery.readSurface(active.id)).events.map(e=>e.type),['user/message','tool/result']);
      assert.equal(await finalAccess(),true,'the native surface can retain a result without the raw call');
      const verified=await recheck();assert.equal(verified.reference,ref);assert.equal(verified.text,original);assert.equal(verified.location,c.location);
      const origin=join(workspace,'knowledge','documents',uploaded.id,'test.txt'),intact=origin+'.pristine-fixture';
      await rename(origin,intact);await writeFile(origin,'changed');try{await assert.rejects(recheck);}finally{await rm(origin);await rename(intact,origin);}
      const owner=project;project='other-case';revision++;
      try{await assert.rejects(recheck);}finally{project=owner;revision++;}
      const acl=grant=>caseRecord("import sqlite3;db=sqlite3.connect(sys.argv[2]+'/knowledge/.qx-materials/index.sqlite');db.execute(sys.argv[3],sys.argv[4:]);db.commit()",
        grant?'INSERT INTO kb_access(document_id,project) VALUES (?,?)':'DELETE FROM kb_access WHERE document_id=? AND project=?',uploaded.id,project);
      acl(false);try{await assert.rejects(recheck);assert.equal(await finalAccess(),false);}finally{acl(true);}
      assert.equal(await finalAccess(),true);
      await callArchive(true);try{await assert.rejects(recheck);}finally{await callArchive(false);}
      async function callArchive(archived){
        const u='http://local/api/qx-knowledge/archive?id='+uploaded.id+(archived?'':'&restore=1');
        const res=await routes.get('/api/qx-knowledge/archive').fetch(new Request(u,{method:'POST',
          headers:{'x-qx-knowledge':'1','x-qx-session':'demo','origin':'http://local'}}));assert.ok(res.ok);
      }
      assert.equal((await recheck()).text,original);
      active.append('turn/end',{turn:1,reason:{kind:'completed'}});active.append('turn/start',{turn:2});
      await assert.rejects(recheck);
    }finally{host.sessionQuery=oldQuery;await native.fiber.dispose();}
    events.push({seq:1,type:'tool/call',data:{turn:1,name:'mcp__qx_knowledge__read_knowledge',arguments:JSON.stringify({document_id:uploaded.id}),callId:'r'}},
      {seq:2,type:'tool/result',data:{turn:1,message:{role:'tool',toolCallId:'r',content:[{type:'text',text:JSON.stringify(data)}]}}},
      {seq:3,type:'assistant/message',data:{turn:1,message:{role:'assistant',content:[{type:'text',text:'“收到后登记。” '+ref}]}}});
    const retained=[{role:'assistant',content:[{type:'tool-call',id:'r',name:'mcp__qx_knowledge__read_knowledge'}]},events[1].data.message];
    const admit=()=>listeners.get('agent/pre-step')({agent:{session:{id:'demo',deriveMessages:()=>retained}}},()=>({kind:'enter'}));
    assert.equal((await admit()).kind,'enter');
    const content=events[2].data.message.content[0].text;
    const note=caseRecord("print(store.add_note(sys.argv[3],'fact',sys.argv[4])['id'])",project,content);
    const proof=()=>listeners.get('qx/knowledge/export-proof')({session:'demo',args:{case_id:project,note_ids:[note]}});
    const exportProof=await proof();
    assert.match(exportProof.notes[note],/^[a-f0-9]{64}$/);
    assert.equal(exportProof.labels[note][ref],'test.txt · 片段 '+(c.ordinal+1));
    const clientNote=caseRecord("print(store.add_note(sys.argv[3],'client_reply',sys.argv[4])['id'])",project,content);
    const clientProof=await listeners.get('qx/knowledge/export-proof')({session:'demo',args:{case_id:project,note_ids:[clientNote],audience:'client'}});
    assert.equal(clientProof.labels[clientNote][ref],'资料引用 · 片段 '+(c.ordinal+1));
    const history='answer-evidence?sessionId=demo&messageSeq=3&reference='+encodeURIComponent(ref);
    const check=()=>call('answer-check?sessionId=demo&messageSeq=3').then(r=>r.json());
    assert.equal((await check()).matched.length,1);
    events[2].data.message.content[0].text='仅根据检索摘要作合成判断。';
    assert.equal((await check()).missing[0].code,'citation_missing');
    await assert.rejects(proof,/逐字引句/);
    listeners.get('session/event')({id:'demo'},events[0]);
    await listeners.get('agent/turn-stopping')({agent:{session:{id:'demo'}},turn:1});
    assert.equal(audit.missing[0].code,'citation_missing');
    assert.equal(audit.messageSeq,3);
    events[2].data.message.content[0].text='“未收到即登记。” '+ref;
    assert.equal((await check()).missing.length,1);
    events[2].data.message.content[0].text='“收到后登记。” '+ref;
    await call('archive?id='+uploaded.id,'POST');
    assert.equal((await (await call(history)).json()).text,c.text);
    assert.ok(!(await call('citation?reference='+encodeURIComponent(ref))).ok);
    const backup=await (await call('backup','POST')).json();
    assert.equal(backup.documents,1);
    project='B';revision++;
    assert.equal((await admit()).kind,'reject');
    compacted.push(...retained.map((message,i)=>({seq:i,type:i?'tool/result':'assistant/message',data:{message}})));
    const compactSession={id:'demo',deriveMessages:()=>[{role:'user',id:'checkpoint',source:{kind:'compact-checkpoint'}}]};
    const guard=()=>listeners.get('agent/pre-step')({agent:{session:compactSession}},()=>({kind:'enter'}));
    assert.equal((await guard()).kind,'reject');
    assert.equal((await guard()).kind,'reject','cached compacted document IDs still require a fresh scope check');
    assert.equal(await listeners.get('qx/knowledge/check-final-access')({sessionId:'demo',
      scope:{project,revision},messages:compactSession.deriveMessages()}),false,'a compacted answer retains the original document scope');
    assert.equal((await check()).missing.length,1);
    assert.ok(!(await call(history)).ok);
    assert.equal((await call(backup.download.split('/api/qx-knowledge/')[1])).status,404);
    assert.ok(!(await call('source?id='+uploaded.id)).ok);
    assert.equal((await (await call('documents?archived=1')).json()).total,0);
  }finally{
    for(const dispose of disposers)dispose();
    await pause(300);
    await rm(workspace,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
});
