const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {inventory,hash}=require('./incremental-package.cjs');
const {load}=require('./toolchain.cjs');
const {ownedSeedDirs}=require('./stage.cjs');
const {omitWindowsFile}=require('./stage-harness.cjs');
const lock=require('./bootstrap.lock.json');
async function verifyBase(stage){
  const files=[...await inventory(path.join(stage,'base'))].sort(([a],[b])=>a<b?-1:a>b?1:0);
  if(createHash('sha256').update(JSON.stringify(files)).digest('hex')!==lock.treeSha256)throw Error('Stage base differs from the pinned official installer');
  return new Map(files);
}
async function verifyUpgradeBases(stage){
  const inventories=new Map();
  for(const item of lock.upgradeBases||[]){
    if(!/^\d+\.\d+\.\d+$/.test(item.version))throw Error('Invalid upgrade baseline');
    const files=[...await inventory(path.join(stage,'upgrade-bases',item.version))].sort(([a],[b])=>a<b?-1:a>b?1:0);
    if(createHash('sha256').update(JSON.stringify(files)).digest('hex')!==item.treeSha256)throw Error('Upgrade base differs from the pinned official installer: '+item.version);
    inventories.set(item.version,new Map(files));
  }
  return inventories;
}
function child(root,relative){
  const result=path.resolve(root,relative);
  if(!result.startsWith(path.resolve(root)+path.sep))throw Error('Invalid source manifest path');
  return result;
}
async function verifySources(stage,verifiedBase,sourceRoot=path.resolve(__dirname,'..')){
  const manifest=JSON.parse(fs.readFileSync(path.join(stage,'source-manifest.json'),'utf8'));
  const candidate=path.join(stage,'win-unpacked'),asar=load('@electron/asar');
  const packed=path.join(candidate,'resources/app.asar');
  // A refreshed overlay can replace the file after a previous check read its header.
  if(manifest.files.some(item=>item.target.startsWith('app.asar/')))asar.uncache(packed);
  for(const item of manifest.harness?.inputs||[]){
    if(await hash(child(sourceRoot,item.source))!==item.sha256)throw Error('Source changed after staging: '+item.source);
  }
  for(const item of manifest.files){
    if(await hash(child(sourceRoot,item.source))!==item.sha256)throw Error('Source changed after staging: '+item.source);
    const actual=item.target.startsWith('app.asar/')?createHash('sha256').update(asar.extractFile(packed,item.target.slice(9))).digest('hex'):await hash(child(candidate,item.target));
    if(actual!==item.sha256)throw Error('Candidate differs from source: '+item.target);
  }
  for(const item of manifest.generated)if(await hash(child(candidate,item.target))!==item.sha256)throw Error('Generated candidate changed: '+item.target);
  // A staging directory is a release input, never a writable test installation.
  // Detect extra bytecode, logs, credentials and any modified inherited dependency.
  const base=verifiedBase||await inventory(path.join(stage,'base'));
  const expected=new Map([...base].map(([name,info])=>[name,info.sha256]));
  const workbench='resources/workbench/',owned=ownedSeedDirs.map(dir=>workbench+dir+'/');
  if(manifest.harness){
    const prefix=workbench+'node_modules/';
    for(const name of expected.keys())if(name.startsWith(prefix))expected.delete(name);
    for(const {target,sha256} of manifest.harness.files){
      if(!target.startsWith(prefix)||omitWindowsFile(target))throw Error('Invalid Harness dependency path');
      expected.set(target,sha256);
    }
  }
  for(const name of expected.keys()){
    if(omitWindowsFile(name))expected.delete(name);
    if(owned.some(prefix=>name.startsWith(prefix))&&!fs.existsSync(path.join(sourceRoot,name.slice(workbench.length))))expected.delete(name);
  }
  for(const item of [...manifest.files,...manifest.generated])if(!item.target.startsWith('app.asar/'))expected.set(item.target,item.sha256);
  const actual=await inventory(candidate);
  if(actual.size!==expected.size)throw Error('Candidate contains missing or unexpected files; create a clean stage before packaging');
  for(const [name,info] of actual)if(expected.get(name)!==info.sha256)throw Error('Candidate dependency or generated file changed: '+name);
  return actual;
}
module.exports={verifyBase,verifyUpgradeBases,verifySources};
