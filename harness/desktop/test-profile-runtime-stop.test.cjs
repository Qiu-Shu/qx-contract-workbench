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

  async function fixture(t, mode) {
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
        if(fs.existsSync(path.join(data,'synthetic-crash')))process.exit(3);
      },25);
      console.log('dsh web: http://127.0.0.1:'+process.argv.at(-1)+'/?token=synthetic');
    `);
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

  for (const mode of ['confirmed','failed','incomplete','crashed-child','crashed-wrapper','missing-state']) {
    test('Windows profile switch after native runtime shutdown: '+mode,
      {skip:process.platform!=='win32', timeout:30000}, async t => {
      const f=await fixture(t,mode);
      if (mode === 'crashed-child') {
        f.signal('synthetic-crash');
        await until(()=>readHostState(f.data)?.phase==='recovering','supervisor did not see child exit');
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
