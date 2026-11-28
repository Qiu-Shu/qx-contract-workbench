import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {platformArgs} from '../personal-platform-runtime.cjs';

const harness=fileURLToPath(new URL('../../',import.meta.url));

// Boot the actual web profile with the production overlay in a new home. Only the synthetic relay is configured.
export async function withPlatformHarness({relayUrl,relayToken,model,contractSkill=false,dshHome},consume) {
  if(dshHome!==undefined&&!path.isAbsolute(dshHome))throw Error('Fixture DSH_HOME must be absolute');
  const dir=await fs.mkdtemp(path.join(tmpdir(),'tingxu-platform-'));
  const workspace=path.join(dir,'workspace'),payload=path.join(dir,'payload'),data=path.join(dir,'data');
  const home=dshHome??path.join(dir,'dsh-home');
  const modules=path.join(payload,'node_modules');
  let child,exit;
  try {
    const integration=path.join(payload,'desktop/integration');
    await fs.mkdir(integration,{recursive:true});await fs.mkdir(workspace);await fs.mkdir(path.join(data,'.local'),{recursive:true});
    if(contractSkill){
      const skills=path.join(workspace,'.dsh/skills');
      await fs.mkdir(skills,{recursive:true});
      await fs.cp(path.join(harness,'config/skills/qx-contract-review'),path.join(skills,'qx-contract-review'),{recursive:true});
    }
    for(const name of ['personal-platform-provider.mjs','personal-platform-calls.cjs'])
      await fs.copyFile(path.join(harness,'desktop/integration',name),path.join(integration,name));
    await fs.symlink(await fs.realpath(path.join(harness,'node_modules')),modules,process.platform==='win32'?'junction':'dir');
    const packedNode=path.join(harness,'../.local/qa-payload/runtime/node.exe');
    const executable=process.platform==='win32'&&existsSync(packedNode)?packedNode:process.execPath;
    const args=[path.join(modules,'@deepseek-ai/dsh/lib/bin.js'),...platformArgs(payload,data,model),'--no-open','--host','127.0.0.1','--port','0'];
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(systemroot|windir|comspec|path|pathext|tmp|temp|lang)$/i.test(key)));
    let cookie,origin,output;
    const safeLog=()=>output.replace(/(token|key)=[^\s&]+/gi,'$1=[omitted]').replaceAll(relayToken,'[omitted]');
    async function stop(){
      if(child?.pid&&child.exitCode===null&&!child.signalCode)child.kill();
      if(exit)await exit;
    }
    async function start(){
      output='';
      child=spawn(executable,args,{cwd:workspace,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{
        ...env,HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,APPDATA:dir,DSH_HOME:home,DSH_TELEMETRY_MODE:'OFF',
        DEEPSEEK_BASE_URL:relayUrl+'/unused-byok',QX_PLATFORM_MODEL:model,QX_PLATFORM_RELAY_URL:relayUrl,QX_PLATFORM_RELAY_TOKEN:relayToken
      }});
      exit=once(child,'close');
      const capture=bytes=>{output=(output+bytes).slice(-32000);};
      child.stdout.on('data',capture);child.stderr.on('data',capture);
      let url;
      for(let attempt=0;attempt<300;attempt++) {
        url=/dsh web: (http:\/\/127\.0\.0\.1:\d+\S*)/.exec(output)?.[1];
        if(url)break;
        if(child.exitCode!==null||child.signalCode)throw Error('Harness stopped before ready: '+safeLog());
        await delay(100);
      }
      if(!url)throw Error('Harness startup timeout: '+safeLog());
      origin=new URL(url).origin;
      const auth=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(10000)});
      cookie=auth.headers.getSetCookie().map(item=>item.split(';')[0]).join('; ');
      await auth.body?.cancel();
    }
    await start();
    async function rpc(method,request) {
      const response=await fetch(origin+'/api/'+method,{method:'POST',headers:{cookie,origin,'content-type':'application/json'},
        body:JSON.stringify({type:'client-request',rpcId:randomUUID(),method,payload:{args:{request}}}),signal:AbortSignal.timeout(20000)});
      const result=(await response.json()).result;
      if(!response.ok||!result?.ok)throw Error(method+' failed: '+JSON.stringify(result?.error??response.status)+' '+safeLog());
      return result.value;
    }
    async function submit(text) {
      const sessionId='platform-fixture-'+randomUUID();
      await rpc('session/create',{sessionId,cwd:workspace});
      const requestId=randomUUID(),before=await rpc('session/state',{sessionId});
      await rpc('session/prompt',{sessionId,requestId,mode:'queue',content:[{type:'text',text}]});
      return {sessionId,requestId,cursor:before.cursor};
    }
    async function prompt(text) {
      const {sessionId,requestId,cursor}=await submit(text);
      const end=Date.now()+45000;
      while(Date.now()<end) {
        const result=await rpc('session/wait',{sessionId,afterSeq:cursor,timeoutMs:4000,maxMessages:50});
        if(result.reason==='idle'&&result.state.cursor>cursor){
          const page=await rpc('session/events',{address:{kind:'session',sessionId},maxMessages:100});
          const events=(page.records??page.entries??page.events??[]).map(entry=>entry.event??entry);
          return {sessionId,requestId,events,text:events.filter(e=>e.type==='assistant/message')
            .flatMap(e=>e.data.message.content).filter(block=>block.type==='text').map(block=>block.text).join('')};
        }
        if(result.reason==='input-required')throw Error('Unexpected fixture input');
        await delay(100);
      }
      throw Error('Harness prompt timed out: '+safeLog());
    }
    async function reopenAndReplay({sessionId,requestId},text) {
      await stop();await start();
      const response=await rpc('session/prompt',{sessionId,requestId,mode:'queue',content:[{type:'text',text}]});
      if(!response.accepted)throw Error('Restored Harness declined the recorded prompt');
      const result=await rpc('session/wait',{sessionId,timeoutMs:4000,maxMessages:50});
      if(result.reason!=='idle')throw Error('Restored prompt did not settle');
      const page=await rpc('session/events',{address:{kind:'session',sessionId},maxMessages:100});
      return (page.records??page.entries??page.events??[]).map(entry=>entry.event??entry);
    }
    return await consume({prompt,submit,reopenAndReplay});
  }finally{
    if(child?.pid&&child.exitCode===null&&!child.signalCode)child.kill();
    if(exit)await exit;
    await fs.unlink(modules).catch(error=>{if(error.code!=='ENOENT')throw error;});
    await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  }
}

