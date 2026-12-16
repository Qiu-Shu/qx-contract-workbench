const {runtimePaths,nativeCuaSupported}=require('./platform-runtime.cjs');
const fs=require('node:fs');
const path=require('node:path');
const net=require('node:net');
const http=require('node:http');
const {randomBytes,randomUUID}=require('node:crypto');
const {spawn}=require('node:child_process');
const {createSupervisor,createEventLog,observeHarnessOutput}=require('./host-recovery.cjs');
const {createCaseMemoryRuntime}=require('./case-memory-runtime.cjs');
const {readWindowsBoot,earlierWindowsBoot,previousBootJob,interruptedWindowsJob,confirmedJob,assertRestoreReviewed,processAlive,hostProcessAlive,readHostRecord,readHostState,readControl,claimLauncher,inspectLauncher,stopRuntime,stopInstalledHost,restartRuntime}=require('./installed-stop.cjs');
const {migrateInstalledBrand,migrateInstalledMedia,migrateInstalledLazyTools,relocateInstalledPaths,migrateInstalledAgentDesktop,migrateInstalledVerifiedDelivery,migrateInstalledSkillRoots}=require('./installed-migrations.cjs');
const {migrateInstalledKnowledge,migrateInstalledPrivacy,migrateInstalledContentWatch,migrateInstalledFeishu,migrateInstalledContract,migrateInstalledTemplateDrafting,migrateInstalledModelRecovery,migrateInstalledSkillFixes,migrateInstalledSkillQuality,migrateInstalledPublicLawInstruction,migrateInstalledLegalSearch,migrateInstalledCaseMemory}=require('./installed-migrations.cjs');

const PREPARED_RESTORE=Symbol('prepared restore initialization');
function initialize(payload,data,capability){
  if(capability!==PREPARED_RESTORE)assertRestoreReviewed(data);
  else if(['backup-manifest.json','.qx-restore-review'].some(name=>fs.existsSync(path.join(data,name))))throw Object.assign(Error('BACKUP_RESTORE_REVIEW_REQUIRED'),{code:'BACKUP_RESTORE_REVIEW_REQUIRED'});
  const local=path.join(data,'.local'),profile=path.join(local,'dsh-home/profiles/web');
  const marker=path.join(local,'initialized-payload.json');
  const instructions=path.join(data,'workspace/AGENTS.md'),hadInstructions=fs.existsSync(instructions);
  // Repair an existing stock instruction even when a cached profile already matches the installed payload.
  const lawInstruction=hadInstructions&&migrateInstalledPublicLawInstruction({data,payload});
  let identity=null,previous=null;
  try{previous=JSON.parse(fs.readFileSync(marker,'utf8'))}catch{}
  try{
    const build=JSON.parse(fs.readFileSync(path.join(payload,'config/initialization.json'),'utf8'));
    // Runtime migrations have their own version; an unchanged package fingerprint must not skip a newly added migration.
    if(build.schema===1&&/^[a-f0-9]{64}$/.test(build.id))identity={schema:2,id:build.id,payload:path.resolve(payload),data:path.resolve(data)};
  }catch{/* Older packages have no fingerprint; initialize conservatively. */}
  if(identity){
    try{
      const required=['package.json','cordis.yml','cordis.patch.yml','node_modules'];
      if(previous?.schema===identity.schema&&previous.id===identity.id&&previous.payload===identity.payload&&previous.data===identity.data&&
        required.every(file=>fs.existsSync(path.join(profile,file)))&&fs.existsSync(path.join(data,'workspace/AGENTS.md'))&&
        JSON.stringify(JSON.parse(fs.readFileSync(path.join(profile,'package.json'),'utf8')))===JSON.stringify(JSON.parse(fs.readFileSync(path.join(payload,'config/profile-package.json'),'utf8')))&&
        fs.readFileSync(path.join(profile,'cordis.yml')).equals(fs.readFileSync(path.join(payload,'config/profile-cordis.yml')))&&
        fs.realpathSync(path.join(profile,'node_modules'))===fs.realpathSync(path.join(payload,'node_modules')))return {status:lawInstruction?.changedFiles?.length?'initialized':'unchanged'};
    }catch{/* An incomplete initialization is retried, never marked successful. */}
  }
  fs.mkdirSync(profile,{recursive:true});
  fs.mkdirSync(path.join(data,'workspace'),{recursive:true});
  // Seed only application-owned skills and empty instructions, never user history.
  fs.cpSync(path.join(payload,'workspace-seed'),path.join(data,'workspace'),{recursive:true,force:false,errorOnExist:false});
  const replacements={'@APP@':payload.replaceAll('\\','/'),'@DATA@':data.replaceAll('\\','/')};
  const original=fs.readFileSync(instructions,'utf8');
  if(!hadInstructions&&original.includes('@APP@'))fs.writeFileSync(instructions,original.replaceAll('@APP@',replacements['@APP@']));
  const transform=value=>typeof value==='string'?Object.entries(replacements).reduce((s,[from,to])=>s.replaceAll(from,to),value)
    :Array.isArray(value)?value.map(transform):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,transform(v)])):value;
  const patch=path.join(profile,'cordis.patch.yml');
  const template=JSON.parse(fs.readFileSync(path.join(payload,'config/portable.json'),'utf8'));
  const portableConfig=transform(template);
  relocateInstalledPaths({data,payload,template,previousData:previous?.data});
  if(!fs.existsSync(patch))fs.writeFileSync(patch,JSON.stringify(portableConfig,null,2));
  require('./installed-migrations.cjs').migrateInstalledWorkspace(data,previous?.data,payload);
  migrateInstalledBrand({data,payload,portableConfig});
  const skillRoots=migrateInstalledSkillRoots({data,payload,portableConfig});
  const instructionsOptions={data,payload,portableConfig,seedInstructions:transform(fs.readFileSync(path.join(payload,'workspace-seed/AGENTS.md'),'utf8'))};
  migrateInstalledKnowledge(instructionsOptions);
  migrateInstalledPrivacy({data,payload,portableConfig});
  migrateInstalledContentWatch({data,payload,portableConfig});
  migrateInstalledFeishu({data,payload,portableConfig});
  migrateInstalledAgentDesktop({data,payload,portableConfig});
  migrateInstalledVerifiedDelivery({data,payload,portableConfig});
  migrateInstalledMedia({data,payload,portableConfig});
  migrateInstalledCaseMemory(instructionsOptions);
  migrateInstalledLegalSearch({data,payload,portableConfig});
  migrateInstalledModelRecovery({data,payload,portableConfig});
  migrateInstalledContract({data,payload});
  migrateInstalledTemplateDrafting(instructionsOptions);
  const skillFixes=migrateInstalledSkillFixes({data,payload});
  const skillQuality=migrateInstalledSkillQuality(instructionsOptions);
  const lazyTools=migrateInstalledLazyTools({data,payload,portableConfig});
  const pkg=JSON.parse(fs.readFileSync(path.join(payload,'config/profile-package.json'),'utf8'));
  fs.writeFileSync(path.join(profile,'package.json'),JSON.stringify(pkg,null,2));
  fs.copyFileSync(path.join(payload,'config/profile-cordis.yml'),path.join(profile,'cordis.yml'));
  // One link to bundled dependencies; no installation or network needed at startup.
  const modules=path.join(profile,'node_modules'),target=path.join(payload,'node_modules');
  if(!fs.existsSync(modules))fs.symlinkSync(target,modules,'junction');
  const pending=skillRoots.status==='deferred'||skillFixes.status==='deferred'||
    (skillQuality.status==='deferred'&&fs.existsSync(path.join(payload,'config/skill-quality-upgrades.json')))||
    (lazyTools.status==='deferred'&&JSON.stringify(template).includes('@APP@/plugins/lazy-mcp/'));
  if(identity&&!pending)writeJson(marker,identity);
  return {status:'initialized'};
}
async function initializePreparedRestore(payload,data){
  data=require('./data-location.cjs').normalized(data);
  const lease=await require('./installed-stop.cjs').claimLauncher(data);
  try{
    const {verifyPreparedRestore}=require(path.join(payload,'desktop-runner/restore-activation.cjs'));
    const receipt=await verifyPreparedRestore({root:data,python:runtimePaths(payload).python});
    if(receipt.phase!=='prepared'||path.resolve(receipt.data).toLowerCase()!==data.toLowerCase())throw Object.assign(Error('BACKUP_RESTORE_NOT_PREPARED'),{code:'BACKUP_RESTORE_NOT_PREPARED'});
    initialize(payload,data,PREPARED_RESTORE);
    const initialized=JSON.parse(fs.readFileSync(path.join(data,'.local/initialized-payload.json'),'utf8'));
    if(initialized.schema!==2||path.resolve(initialized.data).toLowerCase()!==data.toLowerCase())throw Object.assign(Error('BACKUP_INITIALIZATION_INCOMPLETE'),{code:'BACKUP_INITIALIZATION_INCOMPLETE'});
    const ready={...receipt,phase:'ready',readyAt:new Date().toISOString()};
    writeJson(path.join(data,'.local/restore-activation.json'),ready);
    return ready;
  }finally{await lease.close();}
}
async function probeRuntime(runtime){
  try{
    const url=new URL(runtime.url);
    if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!Number.isInteger(runtime.hostPid))return null;
    process.kill(runtime.hostPid,0);
    // The main UI can work while optional plugins are disabled or still starting.
    let response=await fetch(url,{signal:AbortSignal.timeout(1200),redirect:'manual'});
    if(response.status===302||response.status===303){
      const location=response.headers.get('location'),cookies=response.headers.getSetCookie().map(value=>value.split(';',1)[0]).join('; ');
      await response.body?.cancel();
      if(!location||!cookies)return null;
      const next=new URL(location,url);
      if(next.origin!==url.origin||next.pathname!=='/'||next.search)return null;
      response=await fetch(next,{headers:{cookie:cookies},signal:AbortSignal.timeout(1200),redirect:'error'});
    }
    const ready=response.ok&&response.headers.get('content-type')?.includes('text/html');
    await response.body?.cancel();return ready?runtime:null;
  }catch{return null}
}
async function readRuntime(data){
  const control=await readControl(data);
  return control?probeRuntime(control):null;
}
let desktopBoot;
async function inspectHost(data){
  const record=readHostRecord(data),state=readHostState(data),owner=await inspectLauncher(data,record);
  const {alive:launcherAlive,control}=owner;
  if(!owner.owned&&process.platform==='win32'&&processAlive(record?.hostPid)){
    const boot=desktopBoot??await readWindowsBoot();
    if(boot)desktopBoot=boot;
    if(record.boot?earlierWindowsBoot(record.boot,boot):previousBootJob(data,boot,record.hostPid))
      return {runtime:null,control:null,state,hostAlive:false,launcherAlive};
  }
  const runtime=control?await probeRuntime(control):null;
  return {runtime,control,state,hostAlive:runtime||control?processAlive(record?.hostPid):await hostProcessAlive(record),launcherAlive};
}
function writeJson(file,value,options){
  const temporary=file+'.tmp';
  fs.writeFileSync(temporary,JSON.stringify(value),options);
  // A Windows reader can briefly block replacement. Keep the previous record intact and publish in order.
  for(let delay=10;;delay*=2){
    try{fs.renameSync(temporary,file);return;}
    catch(error){
      if(process.platform!=='win32'||error.code!=='EPERM'||delay>320)throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,delay);
    }
  }
}
const freePort=(preferred=0)=>new Promise((resolve,reject)=>{
  const requested=Number.isInteger(preferred)&&preferred>0&&preferred<=65535?preferred:0;
  const server=net.createServer();
  server.once('error',error=>{
    if(requested&&['EADDRINUSE','EACCES'].includes(error.code))resolve(freePort());else reject(error);
  });
  server.listen(requested,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port))});
});
async function runHost(options){
  const lease=await claimLauncher(options.data);
  try{return await runOwnedHost(options,lease.generation);}
  catch(error){await lease.close();throw error;}
}
async function runOwnedHost({payload,data,store,app,platform=null},launcherGeneration){
  const events=createEventLog(data,'host'),initializingAt=Date.now();
  events('initialization_start');
  const initialized=initialize(payload,data);
  events('initialization_complete',{elapsedMs:Date.now()-initializingAt,phase:initialized.status});
  const local=path.join(data,'.local'),runtimePath=path.join(local,'runtime.json');
  let supervisor,readyUrl=null;
  // Preserve the browser origin across launcher restarts when its previous port is still free.
  let prior=readHostRecord(data);
  const priorState=readHostState(data);
  const port=await freePort(prior?.port);
  const controlToken=randomBytes(32).toString('hex');
  const control=http.createServer((request,response)=>{
    if(request.headers.authorization!==`Bearer ${controlToken}`){response.writeHead(403).end();return;}
    if(request.method==='GET'&&request.url==='/status'){response.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({launcherPid:process.pid,phase:supervisor?.state().phase||'starting'}));return;}
    if(request.method!=='POST'||!['/stop','/restart'].includes(request.url)){response.writeHead(403).end();return;}
    if(!supervisor){response.writeHead(503).end();return;}
    if(request.url==='/restart'){const started=supervisor.retry();response.writeHead(started?200:409).end();return;}
    response.writeHead(200).end('stopping');supervisor.stop();
  });
  await new Promise((resolve,reject)=>{control.once('error',reject);control.listen(0,'127.0.0.1',resolve)});
  const controlUrl=`http://127.0.0.1:${control.address().port}/stop`;
  const unixCleanups=new Set();
  let groupsConfirmed=true;
  function stopUnixGroup(child){
    if(child.groupCleanup)return child.groupCleanup;
    const group=-child.pid;
    const cleanup=(async()=>{
      try{process.kill(group,'SIGTERM');}catch(error){return error.code==='ESRCH';}
      for(let i=0;i<50;i++){
        try{process.kill(group,0);if(i===25)process.kill(group,'SIGKILL');}
        catch(error){return error.code==='ESRCH';}
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      return false;
    })();
    child.groupCleanup=cleanup;unixCleanups.add(cleanup);
    cleanup.then(ok=>{if(!ok)groupsConfirmed=false;unixCleanups.delete(cleanup);});
    return cleanup;
  }
  const kill=child=>{
    if(!child?.pid){groupsConfirmed=false;return;}
    if(process.platform!=='win32'){void stopUnixGroup(child);return;}
    // The wrapper observes EOF, terminates its kernel job and waits for its descendants.
    child.stdin.end();
  };
  const result=await store.withSecret(async secret=>{
    let boot=await readWindowsBoot(),bootQuery=null,waitingForBoot=false;
    let memoryRuntime;
    try{memoryRuntime=await createCaseMemoryRuntime({data,payload,secret});}catch{events('case_memory_unavailable');}
    supervisor=createSupervisor({log:events,kill,onStopped:()=>{void (async()=>{
      await Promise.all(unixCleanups);
      let confirmed=groupsConfirmed&&confirmedJob(data,true);
      try{await memoryRuntime?.stop();}catch{confirmed=false;events('case_memory_shutdown_unconfirmed');}
      writeJson(path.join(local,'host-state.json'),{phase:'stopped',hostPid:null,launcherPid:process.pid,
        shutdownReceiptRequired:true,shutdownConfirmed:confirmed,time:new Date().toISOString()});
      control.close();app.exit(confirmed?0:1);
    })();},
      onState:state=>{
        // Early in a Windows logon, the System log or WMI may not yet be ready.
        // Recheck during the supervisor's existing retry delay.
        if(state.phase==='recovering'&&waitingForBoot&&!bootQuery){
          bootQuery=readWindowsBoot().then(value=>{
            boot=value;
            if(boot&&waitingForBoot&&supervisor.state().phase==='failed')supervisor.retry();
          }).finally(()=>{bootQuery=null;});
        }
        if(state.phase!=='running')readyUrl=null;
        writeJson(path.join(local,'host-state.json'),{...state,shutdownReceiptRequired:true,launcherPid:process.pid,time:new Date().toISOString()});
        writeJson(runtimePath,{url:readyUrl,hostPid:state.hostPid,launcherPid:process.pid,launcherGeneration,port,controlUrl,controlToken,controlProtocol:1,...(boot?{boot}:{})});
      },start:onReady=>{
      const serviceStartedAt=Date.now();
      const runtime=runtimePaths(payload);
      const windows=process.platform==='win32';
      const profileArgs=require('./personal-platform-runtime.cjs').platformArgs(payload,data,platform?.model);
      const args=[path.join(payload,'node_modules/@deepseek-ai/dsh/lib/bin.js'),...profileArgs,'--no-open','--host','127.0.0.1','--port',String(port)];
      const descriptor=path.join(local,'host-job.json');
      const id=randomUUID(),job=boot?{schema:2,id,boot}:{id};
      if(windows){
        const clean=confirmedJob(data,true);
        waitingForBoot=!clean&&!boot;
        const interrupted=!clean&&interruptedWindowsJob(data,boot,prior,priorState);
        if(!clean&&!interrupted&&!previousBootJob(data,boot))throw Object.assign(Error('Previous runtime shutdown is unconfirmed'),{code:'HOST_JOB_UNCONFIRMED'});
        writeJson(descriptor,{...job,wrapperPid:null},{flush:true});
        prior=null;
        if(!clean)events(interrupted?'interrupted_job_recovered':'previous_boot_job_recovered');
        args.unshift('-u',path.join(payload,'bridge/host_job.py'),path.join(local,'host-job-'+id+'.json'),runtime.node);
      }
      const child=spawn(windows?runtime.python:runtime.node,args,{
        cwd:path.join(data,'workspace'),detached:process.platform!=='win32',windowsHide:true,stdio:[windows?'pipe':'ignore','pipe','pipe'],env:{...process.env,...memoryRuntime?.env,
          DSH_HOME:path.join(local,'dsh-home'),QX_WORKBENCH_ROOT:data,DSH_TELEMETRY_MODE:'OFF',
          QX_NATIVE_CUA_SUPPORTED:nativeCuaSupported()?'1':'0',
          ...(platform?{QX_PLATFORM_RELAY_URL:platform.url,QX_PLATFORM_RELAY_TOKEN:platform.token,QX_PLATFORM_MODEL:platform.model}:{DEEPSEEK_API_KEY:secret}),
          PATH:path.join(payload,'runtime')+path.delimiter+(process.env.PATH||''),
          PYTHONDONTWRITEBYTECODE:'1',PYTHONPATH:path.join(payload,'legacy/src'),QX_LEGACY_ROOT:path.join(payload,'legacy'),
          BB_BROWSER_NODE:runtimePaths(payload).node,BB_BROWSER_CLI:path.join(payload,'browser/node_modules/bb-browser/dist/cli.js'),
        }});
      if(windows){
        if(child.pid)writeJson(descriptor,{...job,wrapperPid:child.pid},{flush:true});
        child.stdin.on('error',()=>{}); // The job may have exited just before the stop request.
      }
      if(!windows)child.once('close',()=>{if(child.pid)void stopUnixGroup(child);});
      observeHarnessOutput(child,port,url=>{
        readyUrl=url;onReady();events('service_listening',{elapsedMs:Date.now()-serviceStartedAt});
      },events);
      return child;
    }});
    supervisor.start();
  });
  if(result.status!=='saved'){
    control.close();events('credential_unavailable');throw Error('Credential unavailable');
  }
  return supervisor;
}
module.exports={initialize,initializePreparedRestore,readRuntime,readControl,readHostState,inspectHost,runHost,stopRuntime,stopInstalledHost,restartRuntime};
