const {runtimePaths}=require('./platform-runtime.cjs');
const {app,BrowserWindow,ipcMain,shell,safeStorage,dialog}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const {createModelCredentialStore}=require('./model-credentials.cjs');
const {assertRestoreReviewed,claimLauncher}=require('./installed-stop.cjs');
const {resolveDataLocation}=require('./data-location.cjs');
const {createBackupController}=require('./backup-controller.cjs');
const {createBackupWindow}=require('./backup-window.cjs');
const {validateKey}=require('./setup-service.cjs');
const {readHostState,inspectHost,stopInstalledHost,restartRuntime}=require('./installed-runtime.cjs');
const {createHostMonitor,createEventLog,hostStartupPending}=require('./host-recovery.cjs');

const payload=process.env.QX_PAYLOAD_ROOT||path.join(process.resourcesPath,'workbench');
const installAnchor=process.env.QX_INSTALL_DATA||path.join(app.getPath('appData'),'QunxingHarness');
const {openProfiles}=require('./personal-profiles.cjs');
let profiles;
try{profiles=openProfiles(installAnchor);}
catch{app.whenReady().then(()=>{dialog.showErrorBox('工作区索引未能读取','请保留原资料和个人工作区索引，检查磁盘后重新打开。');app.quit();});}
if(profiles)startDesktop();
function startDesktop(){
const active=profiles.active();
const anchor=active?.root||installAnchor;
let data=anchor,selectionError=null;
try{const selection=resolveDataLocation(anchor);assertRestoreReviewed(selection.data);data=selection.data;}
catch(error){selectionError=error.code||'LOCATION_RECORD_INVALID';}
fs.mkdirSync(path.join(data,'.local'),{recursive:true});
app.setName('庭序 律师 AI');
// Each profile keeps its own Electron key provider, browser data and BYOK.
fs.mkdirSync(path.join(data,'.local','desktop-data'),{recursive:true});
app.setPath('userData',path.join(data,'.local','desktop-data'));
app.setPath('sessionData',path.join(data,'.local','desktop-data'));
global.qxInstalledUserData=true;
process.env.QX_WORKBENCH_ROOT=data;
process.env.QX_INSTALL_DATA=installAnchor;
if(profiles){
  const scope=profiles.scope('');
  process.env.QX_PROFILE_ID=scope.profileId;
  process.env.QX_CONTEXT_GENERATION=String(scope.contextGeneration);
}
process.env.QX_DESKTOP_DATA=path.join(data,'.local','desktop-data');
const store=createModelCredentialStore({dataParent:path.join(data,'.local','desktop-data'),safeStorage});
let setupWindow,starting=false,mainLoaded=false,quitting=false,connection,desktopLease,backupController,backupWindow;
let maintenance=Boolean(selectionError),relaunching=false,replacingSetup=false;
let previousPlatformHostChecked=false;
let closingPlatform=false,platformClosed=false;
const platformSelected=()=>Boolean(profiles.platformModel());
const modelReady=async()=>platformSelected() || (await store.status()).status==='saved';
global.qxIsMaintenance=()=>maintenance;
const log=createEventLog(data,'desktop');
const desktopStartedAt=Date.now();
function startupState(phase,errorCode){
  global.qxStartupState={phase,startedAt:global.qxStartupState?.startedAt||Date.now(),
    errorCode:typeof errorCode==='string'&&/^[A-Z0-9_]{1,64}$/.test(errorCode)?errorCode:undefined};
  log('startup_phase',{phase,elapsedMs:Date.now()-desktopStartedAt,errorCode});
  for(const win of BrowserWindow.getAllWindows())if(!win.isDestroyed())win.webContents.send('qx:startup-state',global.qxStartupState);
}
global.qxDesktopLog=log;
log('desktop_start');
app.on('before-quit',event=>{
  if(backupController?.isBusy()&&!relaunching){event.preventDefault();backupWindow?.show();return;}
  quitting=true;log('desktop_quit',{intentional:true});
  if(platformSelected() && previousPlatformHostChecked && !relaunching && !platformClosed){
    event.preventDefault();
    if(!closingPlatform){
      closingPlatform=true;
      void (async()=>{
        try{await global.qxAccount?.closeRelay();await stopInstalledHost(data,{confirmedTree:true});}
        catch(error){log('platform_shutdown_unconfirmed',{errorCode:error.code});}
        finally{platformClosed=true;app.quit();}
      })();
    }
  }
});
app.on('will-quit',()=>{void global.qxAccount?.closeRelay();void desktopLease?.close();});
process.on('exit',code=>log('desktop_exit',{code}));
process.on('uncaughtExceptionMonitor',error=>log('desktop_exception',{errorName:error.name,errorCode:error.code}));

async function ensureHost(manual=false){
  if(maintenance||selectionError)throw Object.assign(Error('Maintenance active'),{code:'BACKUP_MAINTENANCE_REQUIRED'});
  if(platformSelected()&&!previousPlatformHostChecked){
    // A detached supervisor from a previous desktop holds an expired relay.
    const old=await inspectHost(data);
    if(old.runtime||old.control||old.hostAlive||old.launcherAlive)await stopInstalledHost(data,{confirmedTree:true});
    previousPlatformHostChecked=true;
  }
  let failed=false,spawned=false,retried=false;
  const deadline=Date.now()+120000;
  while(!quitting){
    const host=await inspectHost(data);
    if(maintenance||selectionError)throw Object.assign(Error('Maintenance active'),{code:'BACKUP_MAINTENANCE_REQUIRED'});
    if(host.runtime){process.env.QX_HARNESS_URL=host.runtime.url;return host.runtime;}
    if(Date.now()>=deadline&&!hostStartupPending(host))break;
    if(host.control&&host.state?.phase==='failed'){
      if(!manual)throw Error('后台连续启动失败，请点击重试恢复。');
      if(retried)break;
      await restartRuntime(host.control,data);retried=true;
    }else if(!host.control&&!host.launcherAlive){
      if(host.hostAlive)throw Error('后台仍在运行但暂时无法连接，请稍后重试，避免打断正在处理的任务。');
      if(failed)break;
      if(!spawned){
        startupState('starting');spawned=true;
        const spawnHost=authEnv=>{
          if(maintenance||selectionError)throw Object.assign(Error('Maintenance active'),{code:'BACKUP_MAINTENANCE_REQUIRED'});
          const env={...process.env};
          for(const key of ['DEEPSEEK_API_KEY','QX_PLATFORM_RELAY_URL','QX_PLATFORM_RELAY_TOKEN','QX_PLATFORM_MODEL'])delete env[key];
          const child=spawn(runtimePaths(payload).node,[path.join(payload,'desktop-runner/installed-host.cjs')],{
            detached:true,stdio:'ignore',windowsHide:true,
            env:{...env,...authEnv,QX_PAYLOAD_ROOT:payload,QX_INSTALL_DATA:data}});
          child.unref();child.once('error',error=>{failed=true;log('launcher_spawn_error',{errorName:error.name,errorCode:error.code})});
          child.once('exit',(code,signal)=>{failed=true;log('launcher_observed_exit',{code,signal})});
        };
        if(platformSelected()){
          const authEnv=await global.qxAccount?.modelEnvironment();
          if(!authEnv)throw Error('平台模型未配置，请打开个人账号设置。');
          spawnHost(authEnv);
        }else{
          const result=await store.withSecret(secret=>spawnHost({DEEPSEEK_API_KEY:secret}));
          if(result.status!=='saved')throw Error('系统暂时无法读取加密配置，请重新填写 API Key。');
        }
      }
    }
    startupState('connecting');
    await new Promise(resolve=>setTimeout(resolve,500));
  }
  const error=Error('本机服务未能启动，请查看资料目录中的 .local/host-events.jsonl 后重试。');
  error.code=failed?'HOST_EXITED':readHostState(data)?.phase==='running'?'SERVICE_UNAVAILABLE':'STARTUP_TIMEOUT';throw error;
}
async function restoreConnection(){
  if(starting||quitting||maintenance||selectionError)return false;starting=true;
  try{
    for(let attempt=0;attempt<3&&!quitting;attempt++){
      if(attempt)await new Promise(resolve=>setTimeout(resolve,attempt*1000));
      const runtime=await ensureHost();
      if(await global.qxTryReconnectInPlace?.(runtime)){
        connection.connected(runtime);log('connection_restored_in_place');return true;
      }
    }
  }catch(error){log('connection_restore_error',{errorName:error.name,errorCode:error.code});}
  finally{starting=false;}
  for(const win of BrowserWindow.getAllWindows())if(!win.isDestroyed())win.webContents.send('qx:connection-state',{phase:'auto-reconnect-failed'});
  log('connection_restore_failed');return false;
}
global.qxRestoreConnection=restoreConnection;
async function showMain(){
  if(!mainLoaded){mainLoaded=true;require('./main.cjs');await global.qxMainReady;}
  else await global.qxReloadMain();
}
async function enter(){
  if(maintenance||selectionError)throw Object.assign(Error('Maintenance active'),{code:'BACKUP_MAINTENANCE_REQUIRED'});
  global.qxStartupState=null;startupState('checking');
  global.qxStartUnavailable=true;
  await showMain();
  if(setupWindow&&!setupWindow.isDestroyed()){
    replacingSetup=true;try{setupWindow.close();}finally{replacingSetup=false;}
  }
  log('startup_window_ready',{elapsedMs:Date.now()-desktopStartedAt});
  try{
    const runtime=await ensureHost(true);
    if(quitting)return;
    startupState('opening');await showMain();
    if(global.qxIsRecoveryPage?.())throw Object.assign(Error('Workbench page failed to load'),{code:'PAGE_LOAD_FAILED'});
    connection?.connected(runtime);global.qxStartupState=null;
    log('startup_complete',{elapsedMs:Date.now()-desktopStartedAt});
  }catch(error){startupState('failed',error.code);connection?.reset();throw error;}
}
function showSetup(){
  if(maintenance||selectionError){backupWindow?.show();return;}
  if(setupWindow&&!setupWindow.isDestroyed()){setupWindow.show();setupWindow.focus();return;}
  setupWindow=new BrowserWindow({width:700,height:720,minWidth:460,minHeight:620,title:'API 设置 · 庭序 律师 AI',
    show:process.env.QX_DESKTOP_HIDDEN!=='1',
    autoHideMenuBar:true,backgroundColor:'#f7f8f5',webPreferences:{preload:path.join(__dirname,'setup-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  setupWindow.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  setupWindow.webContents.on('will-navigate',event=>event.preventDefault());
  setupWindow.on('close',event=>{if(backupController?.isBusy()&&!relaunching&&!replacingSetup)event.preventDefault();});
  setupWindow.on('closed',()=>{setupWindow=null;if(!mainLoaded&&!backupWindow?.isOpen())app.quit()});
  void setupWindow.loadFile(path.join(__dirname,'setup.html'));
}
const owns=event=>setupWindow&&!setupWindow.isDestroyed()&&event.sender===setupWindow.webContents&&
  event.senderFrame===setupWindow.webContents.mainFrame&&event.senderFrame.url===pathToFileURL(path.join(__dirname,'setup.html')).href;

if(!app.requestSingleInstanceLock())app.quit();
else{
  connection=createHostMonitor({probe:()=>inspectHost(data),isPaused:()=>starting||quitting||maintenance||!mainLoaded,
    recover:async()=>{
      if(starting||quitting||maintenance)return;starting=true;
      try{await ensureHost()}catch(error){startupState('failed',error.code);throw error}finally{starting=false}
    },log,
    onState:state=>{
      for(const win of BrowserWindow.getAllWindows())if(!win.isDestroyed())win.webContents.send('qx:connection-state',state);
      if(state.phase==='ready'&&!starting&&!quitting&&!maintenance&&global.qxStartupState?.errorCode!=='PAGE_LOAD_FAILED'){
        if(global.qxIsRecoveryPage?.())void global.qxReconnectHost();
        else void restoreConnection();
      }
    },
  });
  global.qxConnection=connection;
  global.qxReconnectHost=async()=>{
    if(starting||quitting||maintenance||selectionError)return {ok:false};starting=true;connection.reset();
    try{await enter();return {ok:true}}catch(error){log('manual_reconnect_failed',{errorName:error.name,errorCode:error.code});return {ok:false}}
    finally{starting=false;void connection.tick()}
  };
  const healthTimer=setInterval(()=>void connection.tick(),3000);healthTimer.unref();
  app.once('will-quit',()=>clearInterval(healthTimer));
  global.qxOpenApiSettings=showSetup;
  global.qxOpenBackup=()=>backupWindow?.show();
  app.on('second-instance',()=>{if(maintenance||backupWindow?.isOpen())backupWindow?.show();else if(setupWindow){setupWindow.show();setupWindow.focus()}});
  ipcMain.handle('qx:setup-keys',event=>{if(owns(event))void shell.openExternal('https://platform.deepseek.com/api_keys')});
  ipcMain.handle('qx:setup-account-ready',event=>owns(event)&&Boolean(global.qxAccount));
  ipcMain.handle('qx:setup-account',event=>{if(owns(event))void global.qxAccount?.show()});
  ipcMain.handle('qx:setup-backup',event=>{if(owns(event))backupWindow?.show();});
  ipcMain.handle('qx:setup-save',async(event,key)=>{
    if(!owns(event)||starting||maintenance||selectionError||backupController?.isBusy())return {ok:false,message:'正在维护或处理其他操作，请稍候。'};
    starting=true;
    try{
      const checked=await validateKey(key);if(!checked.ok)return checked;
      const result=await store.save(key);
      if(result.status!=='saved')return {ok:false,message:'系统未能加密保存密钥，请检查当前账户权限后重试。'};
      await stopInstalledHost(data);
      await enter();return {ok:true};
    }catch{return {ok:false,message:'密钥已保存，但工作台启动未完成。请重新打开；如仍失败，查看资料目录中的 .local/host-events.jsonl。'};}
    finally{starting=false;}
  });
  app.whenReady().then(async()=>{
    try{desktopLease=await claimLauncher(path.join(installAnchor,'.local','desktop-instance'));}
    catch{app.quit();return;}
    if(!openProfiles(installAnchor).isCurrentScope(profiles.scope(''))){app.relaunch();app.quit();return;}
    const setMaintenance=value=>{
      maintenance=value;
      for(const win of BrowserWindow.getAllWindows()){
        if(win.isDestroyed()||win===backupWindow?.getWindow())continue;
        win.setEnabled(!value);if(value)win.hide();else win.show();
      }
    };
    backupController=createBackupController({anchor,data,payload,selectionError,
      credentialStatus:()=>selectionError?Promise.resolve({status:'unavailable'}):store.status(),
      isStarting:()=>starting||quitting,setMaintenance,stop:()=>stopInstalledHost(data),
      resume:async()=>{
        if(selectionError)throw Object.assign(Error('Location unavailable'),{code:'LOCATION_MISSING'});
        starting=true;
        try{if(await modelReady())await enter();else showSetup();}
        finally{starting=false;void connection.tick();}
      },
      pick:kind=>backupWindow.pick(kind),openDrafts:folder=>shell.openPath(folder),
      relaunch:()=>{relaunching=true;app.relaunch();app.quit();},
    });
    backupWindow=createBackupWindow({app,BrowserWindow,ipcMain,dialog,controller:backupController,
      canClose:()=>!backupController.isBusy()||relaunching,
      onClosed:()=>{
        if(quitting)return;
        if(maintenance||(!mainLoaded&&!setupWindow)){app.quit();return;}
        for(const win of BrowserWindow.getAllWindows())if(!win.isDestroyed()){win.setEnabled(true);win.show();}
      },
    });
    if(!selectionError){
      const {installPersonalAccount}=require('./personal-auth.cjs');
      let accountHandoffPaused=false;
      global.qxAccount=installPersonalAccount({app,dialog,profiles,safeStorage,data,
        readCalls:()=>require(path.join(payload,'desktop/integration/personal-platform-calls.cjs')).listPlatformCalls(path.join(data,'.local/dsh-home'),8),
        stop:async()=>{
          if(starting||quitting||maintenance||backupController.isBusy())throw Error('PROFILE_SWITCH_BUSY');
          accountHandoffPaused=true;setMaintenance(true);
          try{await stopInstalledHost(data,{confirmedTree:true});await global.qxAccount?.closeRelay();}
          catch(error){accountHandoffPaused=false;setMaintenance(false);throw error;}
        },
        restart:()=>{relaunching=true;app.relaunch();app.quit();},
        recover:()=>{if(accountHandoffPaused&&!relaunching){accountHandoffPaused=false;setMaintenance(false);}},
      });
    }
    global.qxBackupBusy=()=>backupController.isBusy()&&!relaunching;
    if(selectionError){backupWindow.show();return;}
    // Updating is optional: failure to initialize it must never block the existing workbench.
    if(app.isPackaged){
      try{
        const {createInstallHandoff}=require('./updates.cjs');
        const isMac=process.platform==='darwin';
        const createUpdateController=isMac?require('./mac-updates.cjs').createMacUpdateController:require('./updates.cjs').createUpdateController;
        const config=require('./update-config.json');
        let updater;
        if(!isMac){
          const {StrictNsisUpdater,validateFeed}=require('./update-download.cjs');
          updater=new StrictNsisUpdater(validateFeed(config.feed));
        }
        const handoff=createInstallHandoff({isStarting:()=>starting||maintenance||backupController.isBusy(),setStarting:value=>{starting=value},
          stop:()=>stopInstalledHost(data),restore:enter});
        global.qxUpdates=createUpdateController({updater,version:app.getVersion(),publicKey:config.publicKey,
          onState:state=>{for(const win of BrowserWindow.getAllWindows())if(!win.isDestroyed())win.webContents.send('qx:update-state',state)},
          confirmInstall:async()=>{
            if(maintenance||backupController.isBusy())return false;
            const answer=await dialog.showMessageBox({type:'question',title:'安装更新',message:'现在安装并重启工作台？',
              detail:'请先保存正在编辑的内容，并等待文档处理、模型回答和微信任务结束。安装会关闭工作台及微信后台，完成后重新打开。你的材料和设置会保留。',
              buttons:['稍后再说','安装并重启'],defaultId:0,cancelId:0,noLink:true});return answer.response===1;
          },
          prepareInstall:handoff.prepare,recoverInstall:handoff.recover,
        });
        const checkTimer=setTimeout(()=>void global.qxUpdates.check(),15000);checkTimer.unref();
        const periodic=setInterval(()=>void global.qxUpdates.check(),6*60*60*1000);periodic.unref();
        app.once('will-quit',()=>{clearTimeout(checkTimer);clearInterval(periodic)});
      }catch{global.qxUpdates=null;}
    }
    if(await modelReady()){
      starting=true;
      try{await enter()}catch(error){
        log('initial_connection_failed',{errorName:error.name,errorCode:error.code});
      }finally{starting=false;void connection.tick()}
    }else showSetup();
  }).catch(()=>{dialog.showErrorBox('工作台暂未启动','无法初始化本机配置，请检查用户目录权限。');app.quit()});
}
}
