const fs=require('node:fs');
const path=require('node:path');
const HOST_STARTUP_TIMEOUT_MS=120000;

function hostStartupPending(host,now=Date.now()){
  const state=host.state,started=Date.parse(state?.time);
  // Only a responding supervisor may extend UI waiting, within its current attempt's deadline.
  return Boolean(host.control&&state?.launcherPid===host.control.launcherPid&&
    ['starting','recovering'].includes(state.phase)&&Number.isFinite(started)&&
    started<=now&&now-started<HOST_STARTUP_TIMEOUT_MS+5000);
}

function createEventLog(data,scope,{maxBytes=1024*1024}={}){
  const directory=path.join(data,'.local'),file=path.join(directory,`${scope}-events.jsonl`);
  return (event,fields={})=>{
    if(!reportEvents.has(event))return;
    // Never serialize an Error, request, environment, URL or conversation content.
    const record={time:new Date().toISOString(),pid:process.pid,event};
    for(const key of ['childPid','launcherPid','code','attempt','delayMs','exitCode','elapsedMs'])
      if(Number.isSafeInteger(fields[key])||fields[key]===null)record[key]=fields[key];
    if(signals.has(fields.signal))record.signal=fields.signal;
    if(exitReasons.has(fields.reason))record.reason=fields.reason;
    if(phases.has(fields.phase))record.phase=fields.phase;
    if(errorCodes.has(fields.errorCode))record.errorCode=fields.errorCode;
    if(errorNames.has(fields.errorName))record.errorName=fields.errorName;
    if(typeof fields.intentional==='boolean')record.intentional=fields.intentional;
    try{
      fs.mkdirSync(directory,{recursive:true});
      if(fs.existsSync(file)&&fs.statSync(file).size>=maxBytes){
        fs.rmSync(file+'.1',{force:true});fs.renameSync(file,file+'.1');
      }
      fs.appendFileSync(file,JSON.stringify(record)+'\n');
    }catch{/* A log write failure must not take down the workbench. */}
  };
}

// Child output can contain a prompt, a file path or an upstream credential. Only the
// exact local readiness message is needed; never persist either stream as text.
function observeHarnessOutput(child,port,onReady,log){
  const prefix='dsh web: http://127.0.0.1:'+port+'/?token=';
  let pending='',discard=false,reported=false;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',text=>{
    for(const [index,part] of text.split('\n').entries()){
      if(index){
        const line=pending.trimEnd();
        if(!discard&&line.startsWith(prefix)&&/^\S+$/.test(line.slice(prefix.length)))onReady(line.slice(9));
        pending='';discard=false;
      }
      if(!discard){
        if(pending.length+part.length>8192){pending='';discard=true;}
        else pending+=part;
      }
    }
  });
  child.stderr.on('data',()=>{
    if(!reported){reported=true;log('child_stderr');}
  });
}

const reportEvents=new Set((
  'child_error child_exit child_ready child_start child_start_error child_stderr connection_state '+
  'launcher_recovery_error launcher_recovery recovery_exhausted recovery_scheduled startup_timeout stop_requested '+
  'launcher_exception launcher_exit launcher_signal launcher_start launcher_lock_failed launcher_start_failed '+
  'case_memory_shutdown_unconfirmed case_memory_unavailable credential_unavailable initialization_complete '+
  'initialization_start service_listening connection_restore_error connection_restore_failed connection_restored_in_place '+
  'desktop_exception desktop_exit desktop_quit desktop_start initial_connection_failed launcher_observed_exit '+
  'launcher_spawn_error manual_reconnect_failed startup_complete startup_phase startup_window_ready page_load_failed '+
  'page_script_error page_state preload_failed renderer_exit window_responsive window_unresponsive').split(' '));
const errorNames=new Set(['Error','TypeError','SyntaxError','ReferenceError','RangeError','URIError','AbortError','TimeoutError']);
const signals=new Set(['SIGTERM','SIGINT','SIGKILL','SIGABRT','SIGSEGV']);
const exitReasons=new Set(['clean-exit','abnormal-exit','killed','crashed','oom','launch-failed','integrity-failure']);
const errorCodes=new Set(['ENOENT','EACCES','EPERM','EADDRINUSE','ECONNREFUSED','ECONNRESET','ETIMEDOUT','ENOSPC',
  'HOST_EXITED','SERVICE_UNAVAILABLE','STARTUP_TIMEOUT','PAGE_LOAD_FAILED','BACKUP_MAINTENANCE_REQUIRED']);
const phases=new Set(['checking','connecting','starting','opening','failed','initialized','unchanged','connected','ready',
  'recovering','disconnected','stopping','stopped','running','idle']);

function diagnosticReport(data,appVersion){
  const events=[];
  for(const scope of ['desktop','host']){
    const file=path.join(data,'.local',scope+'-events.jsonl');
    let stat;
    try{stat=fs.lstatSync(file);}catch(error){if(error.code==='ENOENT')continue;throw error;}
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>2*1024*1024)continue;
    for(const line of fs.readFileSync(file,'utf8').trimEnd().split('\n').slice(-150)){
      let row;
      try{row=JSON.parse(line);}catch{continue;}
      if(!reportEvents.has(row?.event)||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(row.time))continue;
      const event={scope,time:row.time,event:row.event};
      for(const key of ['code','exitCode','attempt','delayMs','elapsedMs','pid','childPid','launcherPid'])
        if(Number.isSafeInteger(row[key]))event[key]=row[key];
      if(errorNames.has(row.errorName))event.errorName=row.errorName;
      if(phases.has(row.phase))event.phase=row.phase;
      if(errorCodes.has(row.errorCode))event.errorCode=row.errorCode;
      if(exitReasons.has(row.reason))event.reason=row.reason;
      if(signals.has(row.signal))event.signal=row.signal;
      events.push(event);
    }
  }
  return {schema:1,appVersion,platform:process.platform,arch:process.arch,electron:process.versions.electron,
    node:process.versions.node,events:events.sort((a,b)=>a.time.localeCompare(b.time))};
}

function createSupervisor({start,kill=child=>child.kill(),onState=()=>{},onStopped=()=>{},log=()=>{},
  delays=[1000,3000,10000],stableMs=300000,startupMs=HOST_STARTUP_TIMEOUT_MS}){
  let child=null,timer=null,startup=null,attempt=0,stopping=false,readyAt=0,phase='idle',generation=0;
  const state=next=>{phase=next;onState({phase,attempt,hostPid:child?.pid||null});};
  function stopped(){state('stopped');onStopped();}
  function failed(code,signal){
    generation++;
    clearTimeout(startup);startup=null;
    log('child_exit',{childPid:child?.pid||null,code,signal,intentional:stopping});child=null;
    if(stopping){stopped();return;}
    if(readyAt&&Date.now()-readyAt>=stableMs)attempt=0;
    readyAt=0;
    if(attempt>=delays.length){state('failed');log('recovery_exhausted',{attempt});return;}
    const delayMs=delays[attempt++];state('recovering');log('recovery_scheduled',{attempt,delayMs});
    timer=setTimeout(()=>{timer=null;launch();},delayMs);
  }
  function launch(){
    if(stopping||child||timer)return;
    const current=++generation;let ready=false,creating=true,timedOut=false;
    const onReady=()=>{
      if(stopping||current!==generation||timedOut||ready)return;
      ready=true;
      if(creating)return;
      clearTimeout(startup);startup=null;readyAt=Date.now();state('running');log('child_ready',{childPid:child?.pid});
    };
    state('starting');
    try{
      child=start(onReady);creating=false;
      log('child_start',{childPid:child.pid,attempt});
      state('starting');
      child.once('error',error=>log('child_error',{errorCode:error.code,errorName:error.name}));
      child.once('close',failed);
      if(ready){ready=false;onReady();}
      else{
        startup=setTimeout(()=>{timedOut=true;log('startup_timeout',{childPid:child?.pid});if(child)kill(child);},startupMs);
        startup.unref?.();
      }
    }catch(error){log('child_start_error',{errorCode:error.code,errorName:error.name});failed(null,null);}
  }
  return {
    start:launch,
    retry(){if(child||timer||stopping)return false;attempt=0;launch();return true;},
    stop(){
      if(stopping)return;stopping=true;clearTimeout(timer);timer=null;clearTimeout(startup);startup=null;
      log('stop_requested',{intentional:true});
      if(child){state('stopping');kill(child);}else stopped();
    },
    state:()=>({phase,attempt}),
  };
}

function createHostMonitor({probe,recover,isPaused=()=>false,onState=()=>{},log=()=>{},maxAttempts=3,stableMs=300000}){
  let state={phase:'connected',attempt:0},busy=false,attempt=0,healthySince=0,connectedIdentity=null,observedIdentity=null,misses=0;
  const identity=runtime=>runtime?JSON.stringify([runtime.url,runtime.hostPid,runtime.launcherPid]):null;
  const set=phase=>{
    if(state.phase===phase&&state.attempt===attempt)return;
    state={phase,attempt};log('connection_state',state);onState({...state});
  };
  return {
    state:()=>({...state}),
    connected(runtime){misses=0;connectedIdentity=identity(runtime)||observedIdentity;healthySince=Date.now();set('connected');},
    reset(){attempt=0;healthySince=0;misses=0;set('recovering');},
    async tick(){
      if(busy||isPaused())return;busy=true;
      try{
        const host=await probe();if(isPaused())return;
        if(host.runtime){
          misses=0;
          observedIdentity=identity(host.runtime);
          if(!connectedIdentity&&state.phase==='connected')connectedIdentity=observedIdentity;
          if(!healthySince)healthySince=Date.now();
          if(Date.now()-healthySince>=stableMs)attempt=0;
          set(connectedIdentity===observedIdentity?'connected':'ready');
          return;
        }
        healthySince=0;
        if(['stopping','stopped'].includes(host.state?.phase)){set('stopped');return;}
        if(host.control||host.hostAlive||host.launcherAlive){
          // A live process may briefly miss an HTTP probe; let its native stream recover in place.
          if(host.state?.phase==='running'&&state.phase==='connected'&&++misses<3)return;
          set(host.state?.phase==='failed'?'failed':['starting','recovering'].includes(host.state?.phase)?'recovering':'disconnected');return;
        }
        if(attempt>=maxAttempts){set('failed');return;}
        attempt++;set('recovering');log('launcher_recovery',{attempt});
        await recover();
      }catch(error){log('launcher_recovery_error',{attempt,errorName:error.name,errorCode:error.code});set(attempt>=maxAttempts?'failed':'disconnected');}
      finally{busy=false;}
    },
  };
}
module.exports={observeHarnessOutput,diagnosticReport,createSupervisor,createHostMonitor,createEventLog,hostStartupPending};
