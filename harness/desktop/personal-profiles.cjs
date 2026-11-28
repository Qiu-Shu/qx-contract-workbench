const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, createHash} = require('node:crypto');
const {normalized} = require('./data-location.cjs');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function validUser(id) { return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id); }
function validCipher(value) { return typeof value === 'string' && /^[a-zA-Z0-9+/=]{4,65536}$/.test(value); }
function validModel(value) { return typeof value==='string' && /^[a-zA-Z0-9][\w.-]{0,127}$/.test(value); }

function openProfiles(anchor) {
  anchor = normalized(anchor);
  const file = normalized(path.join(anchor,'.local','personal-profiles.json'));
  const legacy = createHash('sha256').update(process.platform==='win32'?anchor.toLowerCase():anchor).digest('hex').slice(0,32);
  let state = {schema:1, generation:0, active:legacy, profiles:[{id:legacy,user:null}], session:null};
  let stat;
  try {stat=fs.lstatSync(file);} catch(error) {if(error.code!=='ENOENT')throw error;}
  if(stat) {
    if(!stat.isFile() || stat.nlink!==1 || stat.size>256*1024)throw Error('PROFILE_INDEX_INVALID');
    state=JSON.parse(fs.readFileSync(file,'utf8'));
    const ids=new Set(), owners=new Set();
    if(state?.schema!==1 || !Number.isSafeInteger(state.generation) || state.generation<0 ||
      !Array.isArray(state.profiles) || !state.profiles.every(p=>{
        if(!p || (p.id!==legacy && !uuid.test(p.id)) || ids.has(p.id) ||
          (p.user!==null && (!validUser(p.user)||owners.has(p.user))) ||
          (p.platformModel!=null && (!p.user || !validModel(p.platformModel))))return false;
        ids.add(p.id);owners.add(p.user);return true;
      }) || !ids.has(legacy) || !ids.has(state.active))throw Error('PROFILE_INDEX_INVALID');
    const owner=state.profiles.find(p=>p.id===state.active).user;
    if(owner ? !validCipher(state.session) : state.session!==null)throw Error('PROFILE_INDEX_INVALID');
  }
  let changing=false;
  function active() {
    const row=state.profiles.find(p=>p.id===state.active);
    return {profileId:row.id,accountUserId:row.user,root:row.id===legacy?anchor:normalized(path.join(anchor+'.profiles',row.id))};
  }
  function checkOwner(id) {
    if(changing || id!==state.active)throw Error('PROFILE_ACCESS_DENIED');
    return active();
  }
  async function change(select,stop,restart) {
    if(changing)throw Error('PROFILE_SWITCH_BUSY');
    changing=true;
    let committed=false;
    try {
      const previous=active(), next=structuredClone(state);
      select(next);
      await stop(previous);
      next.generation++;
      fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
      normalized(file);
      const tmp=file+'.'+randomUUID()+'.tmp';
      try {
        fs.writeFileSync(tmp,JSON.stringify(next),{mode:0o600,flag:'wx',flush:true});
        fs.renameSync(tmp,file);
      } finally {fs.rmSync(tmp,{force:true});}
      state=next;committed=true;
      await restart();
    } finally {
      // On a relaunch failure the selected identity is already durable. The old
      // runtime must stay closed; reopening the app reads the new selection.
      if(!committed)changing=false;
    }
  }
  function select(next,user,bind,session) {
    let row=next.profiles.find(p=>p.user===user);
    const current=next.profiles.find(p=>p.id===next.active);
    if(!row && user && bind && current.user===null){current.user=user;row=current;}
    if(!row){row={id:randomUUID(),user};next.profiles.push(row);}
    next.active=row.id;next.session=session;
  }
  return {
    active, checkOwner, canBind:userId=>!active().accountUserId && !state.profiles.some(p=>p.user===userId),
    session:()=>state.session,
    scope:sessionId=>({profileId:state.active,contextGeneration:state.generation,sessionId}),
    isCurrentScope:scope=>!changing && scope?.profileId===state.active && scope.contextGeneration===state.generation,
    platformModel:()=>state.profiles.find(row=>row.id===state.active).platformModel??null,
    setPlatformModel(model,stop,restart){
      if(!active().accountUserId || (model!==null&&!validModel(model)))throw Error('PROFILE_MODEL_INVALID');
      return change(next=>{next.profiles.find(row=>row.id===next.active).platformModel=model;},stop,restart);
    },
    signIn(user,cipher,bind,stop,restart){
      if(!validUser(user?.id)||!validCipher(cipher))throw Error('PROFILE_IDENTITY_INVALID');
      return change(next=>select(next,user.id,bind,cipher),stop,restart);
    },
    signOut:(stop,restart)=>change(next=>select(next,null,false,null),stop,restart),
  };
}
module.exports={openProfiles};
