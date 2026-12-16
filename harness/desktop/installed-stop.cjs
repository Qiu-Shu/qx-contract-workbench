const {claimPipes}=require('./directory-lease.cjs');
// Kept independent of application dependencies so an upgrade can stop older hosts.
const fs=require('node:fs'),path=require('node:path'),net=require('node:net');
const {createHash}=require('node:crypto');
const execFile=require('node:util').promisify(require('node:child_process').execFile);
const jobIdPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Use the kernel's recorded startup event. Its time and record number stay fixed
// across suspend, launcher restarts and changes to the system clock.
async function readWindowsBoot(){
  if(process.platform!=='win32')return null;
  const command=`
    $ErrorActionPreference='Stop'
    $event=Get-WinEvent -FilterHashtable @{LogName='System';ProviderName='Microsoft-Windows-Kernel-General';Id=12} -MaxEvents 1
    $start=([xml]$event.ToXml()).Event.EventData.Data | Where-Object Name -eq 'StartTime'
    $started=[datetimeoffset]::Parse($start.InnerText).ToUnixTimeMilliseconds()
    $boot=([datetimeoffset](Get-CimInstance Win32_OperatingSystem).LastBootUpTime).ToUnixTimeMilliseconds()
    $systemProcess=$null
    if ($started-$boot -gt 2000 -and $started-$boot -le 10000) {
      $systemProcess=([datetimeoffset](Get-CimInstance Win32_Process -Filter 'ProcessId=4').CreationDate).ToUnixTimeMilliseconds()
    }
    $machine=(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Cryptography' -Name MachineGuid).MachineGuid
    [pscustomobject]@{machine=$machine;record=$event.RecordId;started=$started;systemStart=$boot;systemProcess=$systemProcess} | ConvertTo-Json -Compress`;
  try{
    const {stdout}=await execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,timeout:10000});
    return bootIdentity(JSON.parse(stdout));
  }catch{return null;}
}

function bootIdentity({machine,record,started,systemStart,systemProcess}){
  if(!jobIdPattern.test(machine)||!Number.isSafeInteger(record)||record<=0||!Number.isSafeInteger(started)||
     started<=0||!Number.isSafeInteger(systemStart)||systemStart<=0)return null;
  // CIM's estimate can drift. Check its skew and the independent PID 4 creation
  // time against the kernel event separately, keeping both bounds and ordering.
  const bracketed=Number.isSafeInteger(systemProcess)&&systemStart<=started&&started-systemStart<=10000&&
    started<=systemProcess&&systemProcess-started<=10000;
  if(Math.abs(systemStart-started)>2000&&!bracketed)return null;
  return {machine:createHash('sha256').update(machine.toLowerCase()).digest('hex'),record,started};
}

function earlierWindowsBoot(prior,current){
  return Boolean(current&&prior?.machine===current.machine&&Number.isSafeInteger(prior.record)&&prior.record>0&&
    prior.record!==current.record&&Number.isSafeInteger(prior.started)&&prior.started>0&&prior.started!==current.started&&
    (prior.record<current.record||prior.started<current.started));
}

// A reboot can explain a stale probe or allow its replacement under the workspace
// lease. It cannot supply a clean backup/profile-switch receipt.
function previousBootJob(data,boot,expectedPid){
  if(!boot)return false;
  const local=path.join(data,'.local'),file=path.join(local,'host-job.json');
  try{
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.nlink!==1||stat.size>4096)return false;
    const job=JSON.parse(fs.readFileSync(file,'utf8'));
    if(!jobIdPattern.test(job?.id)||!(job.wrapperPid===null||(Number.isSafeInteger(job.wrapperPid)&&job.wrapperPid>0))||
       (expectedPid!==undefined&&job.wrapperPid!==expectedPid))return false;
    if(Object.hasOwn(job,'boot'))return job.schema===2&&earlierWindowsBoot(job.boot,boot);
    // Legacy records lack a boot identity. NTFS change time also detects a recent
    // copy that preserved the original creation and last-write times.
    const times=[stat.birthtimeMs,stat.mtimeMs,stat.ctimeMs];
    if(Object.keys(job).length!==2||!times.every(t=>Number.isFinite(t)&&t>0&&t<boot.started))return false;
    // A PID can be reused after a reboot. If power failed between the two
    // descriptor writes the PID is null, so check all possible Python wrappers.
    const filter=job.wrapperPid?'ProcessId='+job.wrapperPid:"Name='python.exe'";
    const command=`$ErrorActionPreference='Stop'
      $query=[System.Diagnostics.Eventing.Reader.EventLogQuery]::new('System','LogName',
        "*[System[Provider[@Name='Microsoft-Windows-Kernel-General'] and EventID=1 and EventRecordID > ${boot.record}]]")
      $reader=[System.Diagnostics.Eventing.Reader.EventLogReader]::new($query)
      $oldest=[long]${boot.started}
      try {
        while($change=$reader.ReadEvent()){
          try {
            $fields=([xml]$change.ToXml()).Event.EventData.Data
            foreach($name in 'OldTime','NewTime'){
              $value=($fields | Where-Object Name -eq $name).InnerText
              $oldest=[Math]::Min($oldest,[datetimeoffset]::Parse($value).ToUnixTimeMilliseconds())
            }
          } finally {$change.Dispose()}
        }
      } finally {$reader.Dispose()}
      $p=Get-CimInstance Win32_Process -Filter "${filter}"
      $matches=@($p | Where-Object { $_.Name -eq 'python.exe' -and (!$_.CommandLine -or $_.CommandLine -like '*host-job-${job.id}.json*') })
      if($matches.Count -eq 0){$oldest}`;
    return require('node:child_process').execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],
      {encoding:'utf8',windowsHide:true,timeout:10000,stdio:['ignore','pipe','pipe']}).trim()===String(boot.started);
  }catch{return false;}
}
// Only the launcher holding the workspace lease can replace a lost running job.
// host_job.py owns the sole kill-on-close handle before reporting a ready host.
// This never confirms a shutdown for profile changes, backups or restores.
function interruptedWindowsJob(data,boot,record,state){
  if(process.platform!=='win32'||!boot?.machine||!boot.record||!boot.started||!record||
     state?.phase!=='running'||state.shutdownReceiptRequired!==true||
     record.launcherPid!==state.launcherPid||record.hostPid!==state.hostPid||record.hostPid===record.launcherPid)return false;
  const same=value=>value?.machine===boot.machine&&value?.record===boot.record&&value?.started===boot.started;
  if(!same(record.boot))return false;
  try{
    const local=path.join(data,'.local'),file=path.join(local,'host-job.json'),stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.nlink!==1||stat.size>4096)return false;
    const job=JSON.parse(fs.readFileSync(file,'utf8'));
    if(job?.schema!==2||!jobIdPattern.test(job.id)||!same(job.boot)||job.wrapperPid!==record.hostPid)return false;
    const receipt=path.join(local,'host-job-'+job.id+'.json');
    if(fs.lstatSync(receipt,{throwIfNoEntry:false})||fs.lstatSync(receipt+'.'+job.wrapperPid+'.tmp',{throwIfNoEntry:false}))return false;
    for(const pid of [record.launcherPid,record.hostPid]){
      if(!Number.isSafeInteger(pid)||pid<=0)return false;
      try{process.kill(pid,0);return false;}catch(error){if(error.code!=='ESRCH')return false;}
    }
    return true;
  }catch{return false;}
}
function assertRestoreReviewed(data){
  for(const name of ['backup-manifest.json','.qx-restore-review']){
    try{fs.lstatSync(path.join(data,name));}
    catch(error){if(error.code==='ENOENT')continue;throw error;}
    throw Object.assign(Error('恢复副本尚未完成启用核对，不能直接作为运行目录。'),{code:'BACKUP_RESTORE_REVIEW_REQUIRED'});
  }
  let receipt,stat;
  try{stat=fs.lstatSync(path.join(data,'.local/restore-activation.json'));}
  catch(error){
    if(error.code!=='ENOENT')throw error;
    try{fs.lstatSync(path.join(data,'.local/restore-prepared-manifest.json'));}
    catch(missing){if(missing.code==='ENOENT')return;throw missing;}
    throw Object.assign(Error('恢复副本的启用记录缺失，请重新检查恢复副本。'),{code:'BACKUP_RESTORE_REVIEW_REQUIRED'});
  }
  try{
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>65536)throw Error();
    receipt=JSON.parse(fs.readFileSync(path.join(data,'.local/restore-activation.json'),'utf8'));
    if(receipt?.schema!==1||receipt.phase!=='ready'||typeof receipt.data!=='string'||path.resolve(receipt.data).toLowerCase()!==path.resolve(data).toLowerCase())throw Error();
  }catch{throw Object.assign(Error('恢复副本尚未完成启用核对，不能直接作为运行目录。'),{code:'BACKUP_RESTORE_REVIEW_REQUIRED'});}
}
function processAlive(pid){if(!Number.isInteger(pid)||pid<=0)return false;try{process.kill(pid,0);return true}catch{return false}}
async function hostProcessAlive(record){
  if(!processAlive(record?.hostPid))return false;
  let port=record.port;try{port=port||Number(new URL(record.url).port)}catch{}
  if(process.platform!=='win32'||!Number.isInteger(port)||port<1||port>65535)return true;
  try{
    // Query only the recorded PID; a reused PID must never identify an unrelated process as our host.
    const command=`$p=Get-CimInstance Win32_Process -Filter "ProcessId = ${record.hostPid}" -ErrorAction Stop; if($p){$p | Select-Object ExecutablePath,CommandLine | ConvertTo-Json -Compress}`;
    const {stdout}=await execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,timeout:5000,maxBuffer:65536});
    if(!stdout.trim())return false;
    const info=JSON.parse(stdout);
    if(!info.ExecutablePath||!info.CommandLine)return true;
    const args=Array.from(info.CommandLine.matchAll(/"([^"]*)"|(\S+)/g),match=>match[1]??match[2]);
    if(path.basename(info.ExecutablePath).toLowerCase()==='python.exe')
      return args[1]==='-u' && args[2]?.replaceAll('\\','/').endsWith('/bridge/host_job.py');
    return path.basename(info.ExecutablePath).toLowerCase()==='node.exe'&&
      args[1]?.replaceAll('\\','/').toLowerCase().endsWith('/@deepseek-ai/dsh/lib/bin.js')&&
      JSON.stringify(args.slice(2))===JSON.stringify(['web','--no-open','--host','127.0.0.1','--port',String(port)]);
  }catch{return true;} // Lack of process-query permission cannot authorize an unsafe replacement.
}
function readHostRecord(data){try{return JSON.parse(fs.readFileSync(path.join(data,'.local/runtime.json'),'utf8'))}catch{return null}}
function readHostState(data){try{return JSON.parse(fs.readFileSync(path.join(data,'.local/host-state.json'),'utf8'))}catch{return null}}
function hostPipe(data){
  let canonical=path.resolve(data);try{canonical=fs.realpathSync.native(canonical)}catch{}
  if(process.platform!=='win32')return path.join(require('node:os').tmpdir(),'qx-'+createHash('sha256').update(canonical).digest('hex').slice(0,24)+'.sock');
  return '\\\\.\\pipe\\qx-host-'+createHash('sha256').update(canonical.toLowerCase()).digest('hex').slice(0,24);
}
function hostPipes(data){
  if(process.platform!=='win32')return [hostPipe(data)];
  const legacy='\\\\.\\pipe\\qx-host-'+createHash('sha256').update(data.toLowerCase()).digest('hex').slice(0,24);
  return [...new Set([hostPipe(data),legacy])];
}
function claimLauncher(data){return claimPipes(hostPipes(data),require('node:crypto').randomUUID());}
async function launcherOwnsPipe(data){
  for(const pipe of hostPipes(data))if((await pipeGeneration(pipe)).alive)return true;
  return false;
}
function pipeGeneration(pipe){
  return new Promise(resolve=>{
    const socket=net.createConnection(pipe);let reply='';
    const done=value=>{socket.destroy();resolve(value);};
    socket.setEncoding('utf8');
    socket.on('data',chunk=>{reply+=chunk;if(reply.length>36)done({alive:true});});
    socket.once('end',()=>done({alive:true,generation:reply}));
    socket.once('error',error=>done({alive:!['ENOENT','ECONNREFUSED'].includes(error.code)}));
    socket.setTimeout(1200,()=>done({alive:true}));
  });
}
async function legacyWindowsOwner(pipe,record){
  if(process.platform!=='win32'||!Number.isSafeInteger(record?.launcherPid)||record.launcherPid<=0)return false;
  try{
    const port=Number(controlEndpoint(record).port);
    if(!port)return false;
    // Earlier releases closed the pipe without a reply. The kernel can identify
    // both the pipe server and the process listening on the old control port.
    const command=`
      $ErrorActionPreference='Stop'
      Add-Type -TypeDefinition 'using System; using System.IO.Pipes; using System.Runtime.InteropServices;
      public class QxPipeOwner {
        [DllImport("kernel32.dll")] static extern bool GetNamedPipeServerProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe, out uint pid);
        public static uint Get(string name) {
          using (var p = new NamedPipeClientStream(".",name,PipeDirection.In)) {
            p.Connect(800); uint pid; return GetNamedPipeServerProcessId(p.SafePipeHandle,out pid) ? pid : 0;
          }
        }
      }'
      if([QxPipeOwner]::Get('${pipe.split('\\').pop()}') -ne ${record.launcherPid}){return}
      $tcp=Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -LocalPort ${port}
      if($tcp.OwningProcess -contains ${record.launcherPid}){'owned'}`;
    const {stdout}=await execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,timeout:5000});
    return stdout.trim()==='owned';
  }catch{return false;}
}
async function launcherOwnership(data,record){
  let alive=false;
  for(const pipe of hostPipes(data)){
    const peer=await pipeGeneration(pipe);alive ||= peer.alive;
    if(!record||!peer.alive)continue;
    if(Object.hasOwn(record,'launcherGeneration')){
      if(jobIdPattern.test(record.launcherGeneration)&&peer.generation===record.launcherGeneration)
        return {alive:true,owned:true};
    }else if(peer.generation===''&&await legacyWindowsOwner(pipe,record))return {alive:true,owned:true};
  }
  return {alive,owned:false};
}
function controlEndpoint(runtime){
  const url=new URL(runtime.controlUrl);
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.pathname!=='/stop'||url.username||url.password||url.search||url.hash||typeof runtime.controlToken!=='string'||!runtime.controlToken)throw Error('Invalid control endpoint');
  return url;
}
async function inspectLauncher(data,runtime){
  const owner=await launcherOwnership(data,runtime);
  const control=owner.owned?await inspectControl(data,runtime):null;
  return {...owner,control};
}
async function readControl(data){return (await inspectLauncher(data,readHostRecord(data))).control;}
async function inspectControl(data,runtime){
  try{
    const state=readHostState(data);
    if(state?.phase==='stopped'&&state.launcherPid===runtime.launcherPid&&state.hostPid===null&&runtime.hostPid===null)return null;
    const url=controlEndpoint(runtime);
    if(!processAlive(runtime.launcherPid))return null;
    if(runtime.controlProtocol===1){
      url.pathname='/status';
      const response=await fetch(url,{headers:{Authorization:`Bearer ${runtime.controlToken}`},signal:AbortSignal.timeout(1200),redirect:'error'});
      if(!response.ok){await response.body?.cancel();return null;}
      const status=await response.json();
      if(status.launcherPid!==runtime.launcherPid)return null;
    }
    return runtime;
  }catch{return null}
}
async function restartRuntime(runtime,data){
  if(!(await launcherOwnership(data,runtime)).owned)throw Error('Background control unavailable');
  const url=controlEndpoint(runtime);url.pathname='/restart';
  const response=await fetch(url,{method:'POST',headers:{Authorization:`Bearer ${runtime.controlToken}`},signal:AbortSignal.timeout(5000),redirect:'error'});
  await response.body?.cancel();if(!response.ok)throw Error('Background restart failed');
}
async function stopRuntime(runtime,data){
  if(!(await launcherOwnership(data,runtime)).owned)throw Error('Background control unavailable');
  const url=controlEndpoint(runtime);
  const response=await fetch(url,{method:'POST',headers:{Authorization:`Bearer ${runtime.controlToken}`},signal:AbortSignal.timeout(5000),redirect:'error'});
  await response.body?.cancel();if(!response.ok)throw Error('Background stop failed');
  const deadline=Date.now()+45000;
  while(Date.now()<deadline){
    // The OS lock is released on process exit, and cannot be confused with a reused PID.
    if(!await launcherOwnsPipe(data))return;
    await new Promise(resolve=>setTimeout(resolve,200));
  }
  throw Error('Background stop timed out');
}
// The launcher holds the workspace lease whenever it creates/retires this record.
function confirmedJob(data,retire=false){
  const local=path.join(data,'.local'),file=path.join(local,'host-job.json');
  let descriptor;
  try{descriptor=JSON.parse(fs.readFileSync(file,'utf8'));}
  catch(error){if(error.code==='ENOENT')return true;return false;}
  if(!descriptor || !/^[0-9a-f-]{36}$/.test(descriptor.id)||!Number.isInteger(descriptor.wrapperPid))return false;
  const receipt=path.join(local,'host-job-'+descriptor.id+'.json');
  try{
    const result=JSON.parse(fs.readFileSync(receipt,'utf8'));
    if(result.schema!==1||result.wrapperPid!==descriptor.wrapperPid||result.treeEmpty!==true||!Number.isInteger(result.hostPid))return false;
    if(retire){fs.unlinkSync(file);fs.unlinkSync(receipt);}
    return true;
  }catch{return false;}
}
async function stopInstalledHost(data,{confirmedTree=false}={}){
  const runtime=await readControl(data);
  if(runtime && confirmedTree && !readHostState(data)?.shutdownReceiptRequired)throw Error('请重新打开新版后再切换工作区。');
  if(runtime)await stopRuntime(runtime,data);
  if(await hostProcessAlive(readHostRecord(data))||await launcherOwnsPipe(data))throw Error('Background control unavailable');
  const state=readHostState(data);
  if(confirmedTree && (!confirmedJob(data) || (!state && readHostRecord(data))))throw Error('缺少完整的后台停机回执，未切换工作区。');
  if(confirmedTree && (runtime || state?.shutdownReceiptRequired) &&
    (state?.phase!=='stopped'||state.shutdownConfirmed!==true||(runtime && state.launcherPid!==runtime.launcherPid)))
    throw Error('后台子进程尚未确认全部停止，未切换工作区。');
}
module.exports={bootIdentity,readWindowsBoot,earlierWindowsBoot,previousBootJob,interruptedWindowsJob,confirmedJob,assertRestoreReviewed,processAlive,hostProcessAlive,readHostRecord,readHostState,hostPipe,claimLauncher,launcherOwnsPipe,inspectLauncher,readControl,restartRuntime,stopRuntime,stopInstalledHost};
