const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, fork, spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { processAlive, stopInstalledHost, readHostState } = require('./installed-stop.cjs');
const { openProfiles } = require('./personal-profiles.cjs');

async function until(test, description) {
  const deadline = Date.now() + 12000;
  do {
    if (test()) return;
    await delay(20);
  } while (Date.now() < deadline);
  throw new Error(description);
}

if (process.argv[2] === 'fixture-launcher') {
  // Replace only the optional model-backed memory service. Exercise the actual
  // installed launcher, supervisor, control endpoint, named pipe and taskkill.
  const {QX_INSTALL_DATA: data, STOP_MODE: mode} = process.env;
  if(mode==='delayed-boot'){
    const stop=require('./installed-stop.cjs'),read=stop.readWindowsBoot;
    let first=true;
    stop.readWindowsBoot=async()=>{if(first){first=false;return null;}return read();};
  }
  require('./case-memory-runtime.cjs').createCaseMemoryRuntime = async () => ({
    env: {},
    async stop() {
      fs.writeFileSync(path.join(data, 'cleaning'), '');
      await until(() => fs.existsSync(path.join(data, 'finish-cleanup')), 'synthetic cleanup timeout');
      if (mode === 'failed') throw new Error('synthetic memory shutdown failure');
      if (mode === 'incomplete') process.exit(31);
    }
  });
  require('./installed-host.cjs');
} else {
  const assert = require('node:assert/strict');
  const test = require('node:test');
  const hostEvents=data=>require('./host-recovery.cjs').diagnosticReport(data,'test').events;
  test('bundled Windows wrapper preserves exit status, stdout and stderr, and refuses an unavailable executable', {skip:process.platform!=='win32'}, async t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'tingxu-job-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const receipt=path.join(root,'synthetic receipt.json');
    const command=process.env.QX_TEST_PYTHON || 'python';
    const wrapper=path.join(__dirname,'../bridge/host_job.py');
    const child=spawn(command,['-u',wrapper,receipt,process.execPath,'-e',
      "console.log('synthetic output');console.error('synthetic error');process.exitCode=7"],{windowsHide:true});
    let out='',err='';
    child.stdout.on('data',bytes=>{out+=bytes;});child.stderr.on('data',bytes=>{err+=bytes;});
    assert.equal((await once(child,'close'))[0],7);
    assert.match(out,/synthetic output/);assert.match(err,/synthetic error/);
    const record=JSON.parse(fs.readFileSync(receipt));
    assert.equal(record.exitCode,7);assert.equal(record.wrapperPid,child.pid);assert.equal(record.treeEmpty,true);
    const missingReceipt=path.join(root,'missing.json');
    const failed=spawn(command,['-u',wrapper,missingReceipt,path.join(root,'missing.exe')],{windowsHide:true,stdio:'ignore'});
    assert.equal((await once(failed,'close'))[0],1);
    assert.equal(fs.existsSync(missingReceipt),false);
  });

  async function fixture(t, mode, prepare) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tingxu-host-stop-'));
    const payload = path.join(root, 'payload'), data = path.join(root, 'original');
    const profile = path.join(data, '.local/dsh-home/profiles/web');
    const bin = path.join(payload, 'node_modules/@deepseek-ai/dsh/lib');
    const id = 'b'.repeat(64);
    for (const dir of [profile, bin, path.join(payload,'config'), path.join(payload,'runtime'), path.join(data,'workspace')]) {
      fs.mkdirSync(dir, {recursive:true});
    }
    const write = (name, value) => fs.writeFileSync(name, value);
    write(path.join(payload,'config/initialization.json'),JSON.stringify({schema:1,id}));
    write(path.join(data,'.local/initialized-payload.json'),JSON.stringify({schema:2,id,payload,data}));
    for (const name of ['package.json','cordis.yml']) {
      write(path.join(payload,'config','profile-'+name),'{}');
      write(path.join(profile,name),'{}');
    }
    write(path.join(profile,'cordis.patch.yml'),'[]');
    write(path.join(data,'workspace/AGENTS.md'),'synthetic');
    fs.symlinkSync(path.join(payload,'node_modules'),path.join(profile,'node_modules'),'junction');
    const executable=path.join(payload,'runtime/node.exe');
    try {fs.linkSync(process.execPath,executable);} catch {fs.copyFileSync(process.execPath,executable);}
    const pythonRoot=execFileSync(process.env.QX_TEST_PYTHON || 'python',['-X','utf8','-c','import sys; print(sys.base_prefix)'],
      {encoding:'utf8',windowsHide:true}).trim();
    fs.symlinkSync(pythonRoot,path.join(payload,'runtime/python'),'junction');
    fs.mkdirSync(path.join(payload,'bridge'));
    fs.copyFileSync(path.join(__dirname,'../bridge/host_job.py'),path.join(payload,'bridge/host_job.py'));
    // Every synthetic workload also watches a private cleanup file. This lets
    // the test clean up a child even when its parent unexpectedly disappeared.
    write(path.join(bin,'worker.cjs'),`
      const fs=require('node:fs'),path=require('node:path');
      const data=process.env.QX_INSTALL_DATA;
      fs.writeFileSync(path.join(data,'worker.pid'),String(process.pid));
      setInterval(()=>{if(fs.existsSync(path.join(data,'finish-fixture')))process.exit(0);},25);
      setTimeout(()=>process.exit(0),30000);
    `);
    write(path.join(bin,'bin.js'),`
      const fs=require('node:fs'),path=require('node:path');
      const data=process.env.QX_INSTALL_DATA;
      const worker=require('node:child_process').spawn(process.execPath,[path.join(__dirname,'worker.cjs')],{stdio:'ignore',windowsHide:true,detached:true});
      fs.writeFileSync(path.join(data,'harness.pid'),String(process.pid));
      setInterval(()=>{
        if(fs.existsSync(path.join(data,'finish-fixture')))process.exit(0);
        if(fs.existsSync(path.join(data,'synthetic-crash-'+process.pid)))process.exit(3);
      },25);
      console.log('dsh web: http://127.0.0.1:'+process.argv.at(-1)+'/?token=synthetic');
    `);
    if(prepare){
      try{await prepare(data);}
      catch(error){fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});throw error;}
    }
    const launcher=fork(__filename,['fixture-launcher'],{windowsHide:true,stdio:['ignore','ignore','ignore','ipc'],
      env:{...process.env,QX_INSTALL_DATA:data,QX_PAYLOAD_ROOT:payload,DEEPSEEK_API_KEY:'synthetic',STOP_MODE:mode}});
    t.after(async () => {
      write(path.join(data,'finish-fixture'),'');
      write(path.join(data,'finish-cleanup'),'');
      if (launcher.exitCode === null) {
        try { await stopInstalledHost(data); } catch { /* A forced fixture exit may have no control channel. */ }
        if (launcher.exitCode === null) launcher.kill();
      }
      for(const name of ['worker.pid','harness.pid']) {
        const file = path.join(data,name);
        if(fs.existsSync(file)) await until(()=>!processAlive(Number(fs.readFileSync(file))), 'synthetic subprocess did not close');
      }
      await until(()=>launcher.exitCode !== null || launcher.signalCode !== null,'fixture launcher did not close');
      fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
    });
    await until(()=>fs.existsSync(path.join(data,'worker.pid')) && processAlive(Number(fs.readFileSync(path.join(data,'worker.pid')))) && readHostState(data)?.phase==='running','fixture failed to start');
    const worker=Number(fs.readFileSync(path.join(data,'worker.pid')));
    const backend=Number(fs.readFileSync(path.join(data,'harness.pid')));
    await openProfiles(data).signIn({id:'a'},'YQ==',true,async()=>{},async()=>{});
    const switchToB = () => openProfiles(data).signIn({id:'b'},'Yg==',false,
      ()=>stopInstalledHost(data,{confirmedTree:true}),async()=>{});
    return {data,worker,backend,switchToB,signal:name=>write(path.join(data,name),'')};
  }

  test('legacy job recovery refuses a recorded clock rollback, a matching live wrapper, or missing evidence',t=>{
    const {previousBootJob}=require('./installed-stop.cjs');
    const data=fs.mkdtempSync(path.join(os.tmpdir(),'tingxu-legacy-job-'));
    t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
    fs.mkdirSync(path.join(data,'.local'));
    fs.writeFileSync(path.join(data,'.local/host-job.json'),JSON.stringify({id:require('node:crypto').randomUUID(),wrapperPid:null}));
    const boot={record:52,started:Date.now()+60000};
    const query=t.mock.method(require('node:child_process'),'execFileSync',()=>String(boot.started));
    assert.equal(previousBootJob(data,boot),true);
    query.mock.mockImplementation(()=>String(boot.started-3600000));
    assert.equal(previousBootJob(data,boot),false);
    query.mock.mockImplementation(()=>'');
    assert.equal(previousBootJob(data,boot),false);
    query.mock.mockImplementation(()=>{throw Error('System log unavailable');});
    assert.equal(previousBootJob(data,boot),false);
    assert.equal(previousBootJob(data,null),false);
  });

  test('boot event outside the clock tolerance needs independent evidence from this startup',()=>{
    const {bootIdentity}=require('./installed-stop.cjs');
    const stamp={machine:'11111111-1111-1111-1111-111111111111',record:17,started:100000,
      systemStart:96560,systemProcess:102893};
    const same=bootIdentity({...stamp,systemStart:100000,systemProcess:null});
    assert.equal(same.started,stamp.started);
    assert.deepEqual(bootIdentity(stamp),same);
    // On the affected machine, CIM's estimate drifted 9.438 s. PID 4 still started 2.819 s after the event.
    assert.deepEqual(bootIdentity({...stamp,systemStart:90562,systemProcess:102819}),same);
    assert.equal(bootIdentity({...stamp,systemStart:89999,systemProcess:102819}),null);
    assert.equal(bootIdentity({...stamp,systemStart:90562,systemProcess:110001}),null);
    for(const change of [{systemStart:104000},{systemProcess:99000},{systemProcess:null},
      {systemStart:1000},{systemProcess:199900},{record:0},{machine:''}])
      assert.equal(bootIdentity({...stamp,...change}),null);
  });

  test('Windows reboot replaces an unfinished job and ignores a reused live PID and HTTP port',
    {skip:process.platform!=='win32',timeout:30000},async t=>{
      const {readWindowsBoot,previousBootJob,confirmedJob,claimLauncher}=require('./installed-stop.cjs');
      const {inspectHost}=require('./installed-runtime.cjs');
      const boot=await readWindowsBoot();
      assert.ok(boot);assert.deepEqual(await readWindowsBoot(),boot);
      const old={...boot,started:boot.started-86400000,record:boot.record-1};
      const id=require('node:crypto').randomUUID();
      const f=await fixture(t,'delayed-boot',async data=>{
        const local=path.join(data,'.local'),file=path.join(local,'host-job.json');
        const save=(stamp,pid=process.pid)=>fs.writeFileSync(file,JSON.stringify({schema:2,id,boot:stamp,wrapperPid:pid}));
        save(boot);assert.equal(previousBootJob(data,boot),false);
        save({...old,machine:'0'.repeat(64)});assert.equal(previousBootJob(data,boot),false);
        save({...old,record:boot.record});assert.equal(previousBootJob(data,boot),false);
        save(old);assert.equal(previousBootJob(data,boot),true);assert.equal(previousBootJob(data,null),false);
        assert.equal(previousBootJob(data,boot,process.pid+1),false);
        assert.equal(confirmedJob(data),false);
        await assert.rejects(stopInstalledHost(data,{confirmedTree:true}),/未切换/);
        let hits=0;
        const server=require('node:http').createServer((_q,res)=>{hits++;res.writeHead(200,{'content-type':'text/html'}).end('unrelated app');});
        await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
        try{
          fs.writeFileSync(path.join(local,'runtime.json'),JSON.stringify({hostPid:process.pid,url:'http://127.0.0.1:'+server.address().port+'/'}));
          assert.equal((await inspectHost(data)).runtime,null);assert.equal(hits,0);
          const lease=await claimLauncher(data);
          try{assert.equal((await inspectHost(data)).launcherAlive,true);}
          finally{await lease.close();}
        }finally{await new Promise(resolve=>server.close(resolve));}
        // A cut between announcing the job and recording its wrapper PID.
        save(old,null);
      });
      const job=JSON.parse(fs.readFileSync(path.join(f.data,'.local/host-job.json')));
      assert.notEqual(job.id,id);assert.deepEqual(job.boot,boot);
      assert.ok(readHostState(f.data).attempt>0,'the next automatic attempt must reread boot evidence');
      f.signal('finish-cleanup');
      await f.switchToB();
      assert.equal(processAlive(f.worker),false);assert.equal(processAlive(f.backend),false);
    });

  test('only a lost running Windows job can be replaced on the same boot, never used as a shutdown receipt',
    {skip:process.platform!=='win32',timeout:30000},async t=>{
      const {readWindowsBoot,confirmedJob,interruptedWindowsJob}=require('./installed-stop.cjs');
      const boot=await readWindowsBoot(),id=require('node:crypto').randomUUID();
      assert.ok(boot);
      const f=await fixture(t,'confirmed',async data=>{
        const local=path.join(data,'.local'),descriptor=path.join(local,'host-job.json');
        const receipt=path.join(local,'host-job-'+id+'.json');
        const priorLauncher=spawn(process.execPath,['-e',''],{windowsHide:true});
        const launcherPid=priorLauncher.pid;
        await once(priorLauncher,'exit');
        const wrapper=spawn(process.env.QX_TEST_PYTHON||'python',['-u',path.join(__dirname,'../bridge/host_job.py'),
          receipt,process.execPath,'-e',"console.log(process.pid);setInterval(()=>{},1000)"],{windowsHide:true});
        const exited=once(wrapper,'exit'),hostPid=wrapper.pid;
        const record={hostPid,launcherPid,boot},state={hostPid,launcherPid,phase:'running',shutdownReceiptRequired:true};
        const job={schema:2,id,boot,wrapperPid:hostPid};
        fs.writeFileSync(descriptor,JSON.stringify(job));
        fs.writeFileSync(path.join(local,'runtime.json'),JSON.stringify(record));
        fs.writeFileSync(path.join(local,'host-state.json'),JSON.stringify(state));
        let child;
        try{
          const [stdout]=await once(wrapper.stdout,'data');child=Number(stdout.toString().trim());
          assert.ok(processAlive(child));
          assert.equal(interruptedWindowsJob(data,boot,record,state),false,'wrapper still alive');
        }finally{wrapper.kill();await exited;}
        await until(()=>!processAlive(child),'kernel job still running');
        assert.equal(confirmedJob(data),false);
        assert.equal(interruptedWindowsJob(data,boot,record,state),true);
        for(const [stamp,prior,phase] of [[null,record,state],[{...boot,record:boot.record+1},record,state],
          [boot,{...record,hostPid:process.pid},state],[boot,record,{...state,phase:'stopping'}],
          [boot,{...record,launcherPid:process.pid},{...state,launcherPid:process.pid}]]){
          assert.equal(interruptedWindowsJob(data,stamp,prior,phase),false);
        }
        fs.writeFileSync(receipt,'{}');
        assert.equal(interruptedWindowsJob(data,boot,record,state),false);
        fs.unlinkSync(receipt);
        await assert.rejects(stopInstalledHost(data,{confirmedTree:true}),/未切换/);
      });
      assert.notEqual(JSON.parse(fs.readFileSync(path.join(f.data,'.local/host-job.json'))).id,id);
      assert.ok(hostEvents(f.data).some(e=>e.event==='interrupted_job_recovered'));
      f.signal('finish-cleanup');
      await f.switchToB();
      assert.equal(processAlive(f.worker),false);
    });

  test('Windows supervisor replaces a failed child tree once and stops the replacement before switching profiles',
    {skip:process.platform!=='win32',timeout:30000},async t=>{
      const f=await fixture(t,'confirmed');
      const before=readHostState(f.data),pid=name=>Number(fs.readFileSync(path.join(f.data,name+'.pid')));
      const original=path.join(f.data,'workspace','synthetic.txt');
      fs.writeFileSync(original,'合成原件，保留在原工作区。');
      // Only crash the first generation, even if this observer misses the transient recovery state.
      f.signal('synthetic-crash-'+f.backend);
      await until(()=>hostEvents(f.data).some(e=>e.event==='recovery_scheduled'),'supervisor did not observe the crash');
      assert.equal(processAlive(f.worker),false);
      assert.equal(processAlive(f.backend),false);
      await until(()=>readHostState(f.data)?.phase==='running' && processAlive(pid('worker')) && processAlive(pid('harness')) &&
        hostEvents(f.data).filter(e=>e.event==='child_ready').length>=2,
        'replacement child tree did not reach running');
      const after=readHostState(f.data),worker=pid('worker'),backend=pid('harness');
      assert.equal(after.launcherPid,before.launcherPid);
      assert.equal(after.attempt,before.attempt+1);
      const events=hostEvents(f.data).filter(e=>e.pid===before.launcherPid);
      assert.deepEqual(events.filter(e=>e.event==='child_ready').map(e=>e.childPid),[before.hostPid,after.hostPid]);
      assert.deepEqual(events.filter(e=>e.event==='child_exit').map(e=>[e.childPid,e.code]),[[before.hostPid,3]]);
      assert.deepEqual(events.filter(e=>e.event==='recovery_scheduled').map(e=>e.attempt),[before.attempt+1]);
      assert.equal(openProfiles(f.data).active().accountUserId,'a');
      f.signal('finish-cleanup');
      await f.switchToB();
      assert.equal(processAlive(worker),false);
      assert.equal(processAlive(backend),false);
      assert.equal(openProfiles(f.data).active().accountUserId,'b');
      assert.equal(fs.readFileSync(original,'utf8'),'合成原件，保留在原工作区。');
    });

  for (const mode of ['confirmed','failed','incomplete','crashed-child','crashed-wrapper','missing-state']) {
    test('Windows profile switch after native runtime shutdown: '+mode,
      {skip:process.platform!=='win32', timeout:30000}, async t => {
      const f=await fixture(t,mode);
      if (mode === 'crashed-child') {
        // A real concurrent Windows reader temporarily prevents replacing the previous complete record.
        const state=path.join(f.data,'.local/host-state.json'),reader=fs.openSync(state,'r');
        try{
          f.signal('synthetic-crash-'+f.backend);
          await until(()=>fs.existsSync(state+'.tmp')&&fs.statSync(state+'.tmp').size>0,'recovery state was not staged');
          assert.equal(readHostState(f.data).phase,'running');
          assert.equal(JSON.parse(fs.readFileSync(state+'.tmp')).phase,'recovering');
        }finally{fs.closeSync(reader);}
        await until(()=>hostEvents(f.data).some(e=>e.event==='recovery_scheduled'),'supervisor did not see child exit');
      }
      if (mode === 'crashed-wrapper') {
        const descriptor=JSON.parse(fs.readFileSync(path.join(f.data,'.local/host-job.json')));
        assert.equal(descriptor.wrapperPid,readHostState(f.data).hostPid);
        process.kill(descriptor.wrapperPid);
        await until(()=>!processAlive(f.worker) && !processAlive(f.backend),'kernel did not close the terminated wrapper job');
      }
      const switching=f.switchToB();
      const result=switching.then(()=>true,()=>false);
      await until(()=>fs.existsSync(path.join(f.data,'cleaning')),'memory cleanup did not begin');
      assert.equal(openProfiles(f.data).active().accountUserId,'a');
      if (mode !== 'crashed-child') {
        assert.equal(processAlive(f.backend),false);
        assert.equal(processAlive(f.worker),false);
      }
      f.signal('finish-cleanup');
      const allowed=await result;
      if (mode === 'crashed-child') {
        // Independently stopping the orphan OR refusing the switch is acceptable.
        assert.ok(!allowed || !processAlive(f.worker),'A still has a live worker after switching to B');
      } else {
        assert.equal(allowed,mode==='confirmed' || mode==='missing-state');
      }
      assert.equal(openProfiles(f.data).active().accountUserId,allowed?'b':'a');
      if (mode === 'missing-state') {
        fs.writeFileSync(path.join(f.data,'.local/host-state.json'),'{');
        await assert.rejects(stopInstalledHost(f.data,{confirmedTree:true}),/未切换/);
      }
    });
  }
}
