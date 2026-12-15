// Run explicitly with a dedicated test Electron shell. Only the generated,
// offline fixture can receive a session grant. No screenshots leave the sandbox.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawn,spawnSync}=require('node:child_process'),{createRequire}=require('node:module'),{pathToFileURL}=require('node:url');
const {setTimeout:sleep}=require('node:timers/promises');
async function exercise(scratch){
  assert.equal(process.platform,'win32');
  const electron=fs.realpathSync(process.env.QX_TEST_ELECTRON);
  const shell=path.dirname(electron);
  assert.ok(fs.existsSync(path.join(shell,'resources/default_app.asar'))&&!fs.existsSync(path.join(shell,'resources/app.asar')),'Use only an isolated Electron test runtime');
  assert.equal(path.dirname(scratch),fs.realpathSync(os.tmpdir()));
  assert.match(path.basename(scratch),/^qx-native-cua-[a-zA-Z0-9]{6}$/);
  assert.equal(fs.realpathSync(scratch),scratch);
  assert.equal(fs.readdirSync(scratch).length,0);
  const root=path.resolve(process.env.QX_QA_PAYLOAD);
  const loader=createRequire(path.join(root,'package.json'));
  const mod=name=>import(pathToFileURL(loader.resolve('@deepseek-ai/'+name)));
  const helperPath=path.join(scratch,'dsh-cua-windows.exe');
  fs.cpSync(path.join(root,'node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64'),scratch,{recursive:true});
  process.env.DSH_HOME=path.join(scratch,'home');
  process.env.DSH_TELEMETRY_MODE='OFF';
  const {Context}=await mod('cordis'),ctx=new Context();
  let child,owner;
  const outcome={modelRequests:0,systemInput:false};
  try{
    for(const name of ['dsh-session-projection','dsh-session-store','dsh-session-data-persisted','dsh-system-prompt','dsh-tools',
       'dsh-tool-registry-native','dsh-llm','dsh-agent','dsh-fs-local','dsh-working-directory','dsh-agent-loop',
       'dsh-computer-use','dsh-subprocess-local','dsh-attachment-local','dsh-user-questions']){
      const m=await mod(name);
      const cfg=name==='dsh-working-directory'?{defaultDirectory:scratch}:name==='dsh-attachment-local'?{dshHome:process.env.DSH_HOME}:{};
      await ctx.plugin(m.default||m,cfg);
    }
    const {LlmAdapter}=await mod('dsh-llm');
    class Offline extends LlmAdapter{
      async resolveModel(provider,model){return {provider,id:model,name:model,inputModalities:['text','image']}}
      stream(){throw Error('This test must not call any model')}
    }
    ctx.llm.registerAdapter(['local-cua-test'],new Offline());
    let allow=false,approvals=0,expectedPid;
    ctx.on('user-questions/request',async request=>{
      assert.equal(request.questions.length,1);
      const question=request.questions[0];
      assert.equal(question.id,'cua-app-access');
      assert.ok(child&&child.pid===expectedPid&&child.exitCode===null);
      approvals++;
      return {answers:[{id:question.id,selected:[allow?'Allow for this session':'Deny']}]};
    });
    assert.ok(!ctx.tools.get('cua'));
    const plugin=ctx.plugin(await mod('dsh-cua-windows'),{helperPath,agentPreset:false,blockSystemInput:true,timeoutMs:18000,connectTimeoutMs:20000,graceMs:2000});
    await plugin.await();
    assert.ok(ctx.tools.get('cua'),'Native provider must register its raw tool');
    owner=await ctx.agents.create({sessionId:'cua-offline',agentOptions:{provider:'local-cua-test',model:'vision'}});
    let seq=0;
    const dispatch=async(operation,signal=new AbortController().signal)=>{
      const batch=await ctx.tools.execute({agent:owner.agent,signal,calls:[{type:'tool-call',id:'test-'+(++seq),name:'cua',arguments:JSON.stringify(operation)}]});
      const result=batch.results[0]?.result;
      if(!result||result.isError)throw Error(operation.method+' '+String(result?.content?.[0]?.text||'no result').slice(0,360));
      const image=result.content.find(b=>b.type==='image');
      if(!image)return result.value;
      const ref=image.attachment,file=ctx.attachments.imageHostPath(ref);
      assert.ok(file&&path.resolve(file).startsWith(scratch+path.sep));
      const meta=await loader('sharp')(file).metadata();
      assert.equal(ref.width,meta.width);assert.equal(ref.height,meta.height);
      return {attachmentId:ref.attachmentId,path:file,width:ref.width,height:ref.height};
    };
    const {createCuaApi}=await mod('dsh-cua/api');
    const api=createCuaApi(dispatch),caps=await api.getCapabilities();
    assert.equal(caps.platform,'windows');assert.equal(caps.systemInput,false);
    console.log('Native helper ready',caps.platform,caps.systemInput);
    const token=path.basename(scratch);
    const html='<!doctype html><meta charset="utf-8"><title>'+token+'</title><body style="margin:32px;background:#fff;font:20px sans-serif"><h2>虚构案件 071</h2><input id="case" aria-label="合成编号" style="width:370px;height:46px"><button id="accept" style="display:block;margin-top:20px;width:174px;height:55px" onclick="document.title=document.querySelector(\'#case\').value===\'ZX71\'?\'Received '+token+'\':\'Check '+token+'\'">确认测试</button></body>';
    fs.writeFileSync(path.join(scratch,'fixture.html'),html);
    fs.writeFileSync(path.join(scratch,'app.cjs'),`
const {app,BrowserWindow}=require('electron'),fs=require('fs'),p=require('path');
app.disableHardwareAcceleration();let w;
app.whenReady().then(async()=>{
 w=new BrowserWindow({show:false,frame:false,width:620,height:390,resizable:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
 w.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(d,cb)=>cb({cancel:true}));
 w.webContents.on('page-title-updated',(_,title)=>{if(title.startsWith('Received ')||title.startsWith('Check '))fs.writeFileSync(p.join(__dirname,'result'),title)});
 await w.loadFile(p.join(__dirname,'fixture.html'));
 const points=await w.webContents.executeJavaScript("['case','accept'].map(id=>{const r=document.getElementById(id).getBoundingClientRect();return [(r.x+r.width/2)/innerWidth,(r.y+r.height/2)/innerHeight]})");
 w.showInactive();fs.writeFileSync(p.join(__dirname,'points.json'),JSON.stringify(points));
 setTimeout(()=>app.quit(),55000)
});`);
    child=spawn(electron,['--user-data-dir='+path.join(scratch,'profile'),'--disable-background-networking','--disable-sync',path.join(scratch,'app.cjs')],{cwd:scratch,windowsHide:true,stdio:'ignore'});
    expectedPid=child.pid;
    const pointsFile=path.join(scratch,'points.json');
    for(let i=0;i<150&&!fs.existsSync(pointsFile)&&child.exitCode===null;i++)await sleep(100);
    assert.ok(fs.existsSync(pointsFile),'Fixture did not become ready');
    await sleep(650);
    await assert.rejects(api.getApp(electron),/denied|DENIED|rejected|declined|拒绝/i);
    assert.equal(approvals,1);outcome.denyConfirmed=true;
    allow=true;
    const app=await api.getApp(electron);
    assert.equal(approvals,2);
    const matches=(await app.getWindows()).filter(w=>w.isOnScreen&&w.title===token);
    assert.equal(matches.length,1,'Only the owned fixture window may be tested');
    const win=await app.getWindow(matches[0].windowId);
    const ax=await win.getAccessibilityTree();
    assert.ok(typeof ax==='string'&&ax.length>0);outcome.accessibility=true;
    const image=await win.getScreenshot();
    outcome.size=[image.width,image.height];
    const [field,confirm]=JSON.parse(fs.readFileSync(pointsFile,'utf8')).map(([x,y])=>[Math.round(x*image.width),Math.round(y*image.height)]);
    console.log('Denied, then granted fixture session; captured one fixture window',outcome.size);await sleep(3800);await win.click(field);await sleep(2400);await win.typeText('ZX71');await sleep(650);await win.click(confirm);await sleep(850);
    assert.equal(fs.readFileSync(path.join(scratch,'result'),'utf8'),'Received '+token);
    outcome.windowClickAndType=true;
    const controller=new AbortController();controller.abort();
    await assert.rejects(dispatch({method:'getCapabilities',params:{}},controller.signal));
    outcome.cancelledBeforeDispatch=true;
    await owner.dispose();owner=undefined;await plugin.dispose();
    assert.ok(!ctx.tools.get('cua'));outcome.revokedOnUnload=true;
    console.log(JSON.stringify(outcome));
  }finally{
    if(child&&child.exitCode===null){child.kill();await sleep(350)}
    if(owner)await owner.dispose();await ctx.fiber.dispose();
  }
}

// The helper keeps native libraries open until the worker exits.
function main(){
  assert.equal(process.platform,'win32');
  const temp=fs.realpathSync(os.tmpdir());
  const scratch=fs.mkdtempSync(path.join(temp,'qx-native-cua-'));
  try{
    const probe=spawnSync(process.execPath,[__filename,'--fixture',scratch],{
      cwd:scratch,windowsHide:true,stdio:'inherit',timeout:100000,
    });
    if(probe.error)throw probe.error;
    assert.equal(probe.status,0,'Native CUA fixture failed');
  }finally{
    assert.equal(fs.realpathSync(scratch),scratch);
    assert.equal(path.dirname(scratch),temp);
    fs.rmSync(scratch,{recursive:true,maxRetries:6,retryDelay:350});
  }
}
if(require.main===module){
  if(process.argv[2]==='--fixture')exercise(process.argv[3]).catch(error=>{
    console.error(error.stack?.slice(0,870)||error.message);
    process.exitCode=1;
  });
  else main();
}
