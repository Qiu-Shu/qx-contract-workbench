const {claimPipes}=require('./directory-lease.cjs');
// Kept independent of application dependencies so an upgrade can stop older hosts.
const fs=require('node:fs'),path=require('node:path'),net=require('node:net');
const {createHash}=require('node:crypto');
const execFile=require('node:util').promisify(require('node:child_process').execFile);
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
      return args[1]==='-u' && args[2]?.replaceAll('\\\\','/').endsWith('/bridge/host_job.py');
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
function claimLauncher(data){return claimPipes(hostPipes(data));}
function pipeOwned(pipe){
  return new Promise(resolve=>{
    const socket=net.createConnection(pipe);
    const done=value=>{socket.destroy();resolve(value)};
    socket.once('connect',()=>done(true));
    socket.once('error',error=>done(!['ENOENT','ECONNREFUSED'].includes(error.code)));
    socket.setTimeout(1200,()=>done(true));
  });
}
async function launcherOwnsPipe(data){
  for(const pipe of hostPipes(data))if(await pipeOwned(pipe))return true;
  return false;
}
function controlEndpoint(runtime){
  const url=new URL(runtime.controlUrl);
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.pathname!=='/stop'||url.username||url.password||url.search||url.hash||typeof runtime.controlToken!=='string'||!runtime.controlToken)throw Error('Invalid control endpoint');
  return url;
}
async function readControl(data){
  const runtime=readHostRecord(data);
  try{
    const state=readHostState(data);
    if(state?.phase==='stopped'&&state.launcherPid===runtime.launcherPid&&state.hostPid===null&&runtime.hostPid===null)return null;
    const url=controlEndpoint(runtime);
    if(!processAlive(runtime.launcherPid)||!await launcherOwnsPipe(data))return null;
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
async function restartRuntime(runtime){
  const url=controlEndpoint(runtime);url.pathname='/restart';
  const response=await fetch(url,{method:'POST',headers:{Authorization:`Bearer ${runtime.controlToken}`},signal:AbortSignal.timeout(5000),redirect:'error'});
  await response.body?.cancel();if(!response.ok)throw Error('Background restart failed');
}
async function stopRuntime(runtime,data){
  const url=controlEndpoint(runtime);
  const response=await fetch(url,{method:'POST',headers:{Authorization:`Bearer ${runtime.controlToken}`},signal:AbortSignal.timeout(5000),redirect:'error'});
  await response.body?.cancel();if(!response.ok)throw Error('Background stop failed');
  const deadline=Date.now()+45000;
  while(Date.now()<deadline){
    // The OS lock is released on process exit, and cannot be confused with a reused PID.
    if(data?!await launcherOwnsPipe(data):!processAlive(runtime.launcherPid))return;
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
module.exports={confirmedJob,assertRestoreReviewed,processAlive,hostProcessAlive,readHostRecord,readHostState,hostPipe,claimLauncher,launcherOwnsPipe,readControl,restartRuntime,stopRuntime,stopInstalledHost};
