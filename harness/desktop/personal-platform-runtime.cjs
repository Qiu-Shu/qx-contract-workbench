const fs=require('node:fs');
const path=require('node:path');

function platformConnection(env){
  const {QX_PLATFORM_MODEL:model,QX_PLATFORM_RELAY_URL:url,QX_PLATFORM_RELAY_TOKEN:token}=env;
  if(!model&&!url&&!token)return null;
  if(!/^[a-zA-Z0-9][\w.-]{0,127}$/.test(model||'') ||
     !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(url||'') ||
     Number(new URL(url).port)<1 || !/^[a-f0-9]{64}$/.test(token||'') || env.DEEPSEEK_API_KEY)
    throw Error('PLATFORM_CONNECTION_INVALID');
  return {model,url,token};
}

function platformArgs(payload,data,model){
  if(!model)return ['web'];
  const patch=path.join(data,'.local','personal-platform.patch.yml');
  const plugin=path.join(payload,'desktop/integration/personal-platform-provider.mjs').replaceAll('\\','/');
  fs.accessSync(plugin,fs.constants.R_OK);
  // The per-start --patch is applied last. Never edit a user's saved profile.
  const rows=[{insert:[{id:'qx-personal-platform',name:plugin}]},
    {id:'agent-default-model',config:{provider:'qx-personal-platform',model}}];
  fs.writeFileSync(patch,JSON.stringify(rows),'utf8');
  return ['--profile','web','--patch',patch];
}
module.exports={platformConnection,platformArgs};
