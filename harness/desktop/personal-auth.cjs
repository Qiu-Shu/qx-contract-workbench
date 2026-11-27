const scheme='cn.tingxu.lawyer';
function cloudOrigin(value) {
  const url=new URL(value);
  if(url.origin!==value || (url.protocol!=='https:' && !(url.protocol==='http:' && url.hostname==='127.0.0.1')))
    throw Error('PERSONAL_ORIGIN_INVALID');
  return url.origin;
}
function callbackToken(value) {
  if(typeof value!=='string'||value.length>8192)return null;
  const match=/^cn\.tingxu\.lawyer:\/\/auth\/callback#token=([A-Za-z0-9_%=-]+)$/.exec(value);
  return match?.[1]||null;
}

function personalAuth({origin,profiles,safeStorage,sessionCipher,createClient,decide,stop,restart,request=fetch,now=Date.now}){
  if(origin)cloudOrigin(origin);
  sessionCipher??=require('./personal-session-storage.cjs').createSessionCipher(safeStorage);
  let pending=null, busy=false;
  async function cookie(){
    if(!profiles.session())return null;
    return sessionCipher.unseal(Buffer.from(profiles.session(),'base64'));
  }
  async function call(route,cookie,method='GET'){
    if(!origin)throw Error('PERSONAL_CLOUD_OFFLINE');
    const headers={cookie,origin};
    if(method==='POST')headers['content-type']='application/json';
    const response=await request(origin+route,{method,headers,body:method==='POST'?'{}':undefined,redirect:'error',signal:AbortSignal.timeout(7000)});
    if(!response.ok){await response.body?.cancel();throw Error('PERSONAL_SESSION_UNAVAILABLE');}
    return response;
  }
  async function identify(key){
    if(!key)throw Error('PERSONAL_SESSION_UNAVAILABLE');
    const result=await (await call('/api/me',key)).json();
    if(result.status!=='authenticated'||!result.user||typeof result.user.displayName!=='string')throw Error('PERSONAL_SESSION_INVALID');
    return {id:result.user.id,displayName:result.user.displayName.slice(0,150)};
  }
  async function view(){
    const current=profiles.active(),local={status:'local',user:null,platformModelEnabled:false};
    if(!current.accountUserId)return local;
    try{
      const user=await identify(await cookie());
      if(user.id!==current.accountUserId)throw Error();
      return {...local,status:'authenticated',user};
    }catch{return {...local,status:'expired',user:{id:current.accountUserId,displayName:''}};}
  }
  async function begin(){
    if(pending && !busy && now()>pending.deadline){pending.client.clearHandoff?.();pending=null;}
    if(!origin||busy||pending)throw Error('PERSONAL_SIGNIN_PENDING_OR_UNAVAILABLE');
    if(!await safeStorage.isAsyncEncryptionAvailable()||!safeStorage.isEncryptionAvailable())throw Error('CREDENTIAL_STORAGE_UNAVAILABLE');
    // Keep a single pending system-browser handoff per active desktop.
    if(pending||busy)throw Error('PERSONAL_SIGNIN_PENDING_OR_UNAVAILABLE');
    const values=new Map();
    const client=createClient(origin,{getItem:name=>values.get(name),setItem:(name,value)=>values.set(name,value)});
    pending={client,deadline:now()+300000};
    try{await client.requestAuth();}catch(error){pending=null;throw error;}
  }
  async function complete(value){
    const token=callbackToken(value);
    if(!token||!pending||busy)return false;
    const tx=pending;
    if(now()>tx.deadline){tx.client.clearHandoff?.();pending=null;return false;}
    busy=true;
    try{
      await tx.client.authenticate({token,fetchOptions:{throw:true}});
      pending=null;
      const key=tx.client.getCookie(), user=await identify(key);
      const choice=await decide(user,profiles.active());
      if(choice==='cancel'){
        await (await call('/api/auth/sign-out',key,'POST')).body?.cancel();
        return false;
      }
      if(!['bind','open'].includes(choice))throw Error('PROFILE_ACTION_INVALID');
      const sealed=await sessionCipher.seal(key);
      await profiles.signIn(user,sealed.toString('base64'),choice==='bind',stop,restart);
      return true;
    }finally{busy=false;}
  }
  async function signOut(){
    if(busy)throw Error('PERSONAL_AUTH_BUSY');
    busy=true;pending?.client.clearHandoff?.();pending=null;
    let revoked=false;
    try{
      await profiles.signOut(async previous=>{
        await stop(previous);
        if(origin)try{
          const key=await cookie();
          if(key){await (await call('/api/auth/sign-out',key,'POST')).body?.cancel();revoked=true;}
        }catch{/* Offline exit clears the local grant; server revocation is unconfirmed. */}
      },()=>restart({revoked}));
      return {revoked};
    }finally{busy=false;}
  }
  return {view,begin,complete,signOut};
}
function installPersonalAccount({app,dialog,profiles,safeStorage,data,stop,restart,recover}) {
  let origin=null;
  try{origin=cloudOrigin(require('./personal-cloud.json').origin);}
  catch(error){if(error.code!=='MODULE_NOT_FOUND')throw error;}
  if(!origin&&!profiles.active().accountUserId)return null;
  const info=(message,detail)=>dialog.showMessageBox({type:'info',message,detail,buttons:['确定'],noLink:true});
  async function decide(user,current){
    if(!current.accountUserId && profiles.canBind(user.id)){
      const result=await dialog.showMessageBox({type:'question',message:'为 '+user.displayName+' 选择工作区',
        detail:'当前本机工作区：'+data+'。关联后只有登录此账号才能从应用重新打开。原件留在本机。也可以单独使用账号工作区。',
        buttons:['使用账号工作区','关联当前工作区','取消'],defaultId:0,cancelId:2,noLink:true});
      return ['open','bind','cancel'][result.response];
    }
    const result=await dialog.showMessageBox({type:'question',message:'打开 '+user.displayName+' 的工作区？',
      detail:'已保存的内容留在原工作区。继续将停止当前任务并重新打开程序。',buttons:['继续','取消'],cancelId:1,noLink:true});
    return result.response===0?'open':'cancel';
  }
  const auth=personalAuth({origin,profiles,safeStorage,sessionCipher:require('./personal-session-storage.cjs').createSessionCipher(safeStorage),stop,decide,restart:async result=>{
    if(result && !result.revoked)await info('已在本机退出','云端会话撤销尚未确认。');
    restart();
  },createClient:(...args)=>require('./personal-auth-sdk.cjs').createClient(...args)});
  if(origin){
    const onLink=async value=>{
      const before=profiles.scope('');
      try{await auth.complete(value);}
      catch{if(profiles.isCurrentScope(before))recover();await info('账号切换未完成','请检查登录是否过期、网络和本地服务状态，再重新打开个人账号。');}
    };
    app.setAsDefaultProtocolClient(scheme);
    app.on('open-url',(event,value)=>{if(callbackToken(value)){event.preventDefault();void onLink(value);}});
    app.on('second-instance',(_event,argv)=>{const link=argv.find(callbackToken);if(link)void onLink(link);});
  }
  let showing=false;
  return {view:auth.view,async show(){
    if(showing)return;
    showing=true;
    const before=profiles.scope('');
    try{
      const view=await auth.view();
      const owned=Boolean(profiles.active().accountUserId);
      const detail=owned?(view.status==='authenticated'?'已登录 '+view.user.displayName:'云端身份需要重新确认。本地工作区仍可使用。'):'当前使用本机工作区。';
      const actions=[...(origin?['登录个人账号']:[]),...(owned?['退出账号']:[]),'关闭'];
      const {response}=await dialog.showMessageBox({type:'info',message:'个人账号',detail,buttons:actions,
        defaultId:actions.length-1,cancelId:actions.length-1,noLink:true});
      if(!profiles.isCurrentScope(before))return;
      if(actions[response]==='登录个人账号')await auth.begin();
      if(actions[response]==='退出账号'){
        const confirm=await dialog.showMessageBox({type:'question',message:'关闭当前账号工作区并退出？',
          detail:'先保存正在编辑的内容。退出会停止当前任务，已保存的资料可在重新登录后打开。',
          buttons:['取消','退出账号'],defaultId:0,cancelId:0,noLink:true});
        if(confirm.response===1)await auth.signOut();
      }
    }catch{
      if(profiles.isCurrentScope(before))recover();
      await info('个人账号操作未完成','请完成系统浏览器中的登录，或重新打开程序后再试。');
    }finally{showing=false;}
  }};
}
module.exports={scheme,cloudOrigin,callbackToken,personalAuth,installPersonalAccount};
