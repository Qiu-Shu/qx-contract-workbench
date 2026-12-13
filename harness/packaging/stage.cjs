// Immutable published bootstrap supplies third-party runtimes/dependencies only.
// Every first-party application overlay is sourced from this checkout.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {pipeline}=require('node:stream/promises');
const {execFileSync}=require('node:child_process');
const {load,sevenZip}=require('./toolchain.cjs');
const lock=require('./bootstrap.lock.json');
const runtime=require('./runtime-manifest.json');
const {verifyRuntimeManifest,verifyPatchInputs}=require('./verify-runtime-manifest.cjs');
const upstreamInputs=runtime.components.filter(c=>c.source==='upstream-artifact').flatMap(c=>[
  {file:c.file,url:c.url,cache:c.cache,sha256:c.sha256},
  {file:c.license,...c.licenseArtifact},
]);
const root=path.resolve(__dirname,'..');
const digest=file=>new Promise((resolve,reject)=>{const hash=crypto.createHash('sha256');fs.createReadStream(file).on('data',chunk=>hash.update(chunk)).on('error',reject).on('end',()=>resolve(hash.digest('hex')));});
async function download(url,file,sha){
  if(!fs.existsSync(file)){
    if(!url)throw Error('Place the pinned local installer in QX_RELEASE_CACHE: '+path.basename(file));
    const temp=fs.mkdtempSync(path.join(path.dirname(file),'.download-')),partial=path.join(temp,'artifact');
    try{
      let response;
      try{response=await fetch(url,{signal:AbortSignal.timeout(900000)})}
      catch(error){
        if(process.platform!=='win32'||!['UND_ERR_CONNECT_TIMEOUT','ENETUNREACH','EHOSTUNREACH'].includes(error.cause?.code))throw error;
        // Windows' configured network route can reach release storage when a direct Node socket cannot.
        execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
          "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; Invoke-WebRequest -UseBasicParsing -Uri $env:QX_BUILD_INPUT_URL -OutFile $env:QX_BUILD_INPUT_FILE -TimeoutSec 900"],
          {env:{...process.env,QX_BUILD_INPUT_URL:url,QX_BUILD_INPUT_FILE:partial},windowsHide:true,timeout:910000,stdio:'pipe'});
      }
      if(response){
        if(!response.ok)throw Error('Download failed: '+response.status);
        await pipeline(response.body,fs.createWriteStream(partial,{flags:'wx'}));
      }
      if(await digest(partial)!==sha)throw Error('Download checksum mismatch: '+path.basename(file));
      if(!fs.existsSync(file))fs.renameSync(partial,file);
    }finally{fs.rmSync(temp,{recursive:true,force:true})}
  }
  if(await digest(file)!==sha)throw Error('Bootstrap checksum mismatch: '+path.basename(file));
}
function excluded(name){
  if(['node_modules','.git','.local','__pycache__','tests'].includes(name)||/\.(test\.(?:mjs|cjs|js)|pyc|pyo|log)$/.test(name)||/^test_.+\.py$/.test(name))return true;
  // The Mac release verifier runs the document smoke check, which imports the business MCP client.
  return /^check_.+_mcp\.py$/.test(name)&&!['check_document_mcp.py','check_business_mcp.py'].includes(name);
}
function overlay(source,target,manifest,relative='',omitAtRoot=''){
  for(const entry of fs.readdirSync(source,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
    if(excluded(entry.name)||entry.name===omitAtRoot)continue;
    if(entry.isSymbolicLink())throw Error('Source links are not distributable');
    const from=path.join(source,entry.name),to=path.join(target,entry.name),name=relative?relative+'/'+entry.name:entry.name;
    if(entry.isDirectory()){fs.mkdirSync(to,{recursive:true});overlay(from,to,manifest,name);}
    else if(entry.isFile()){fs.copyFileSync(from,to);manifest.push({source:path.relative(root,from).split(path.sep).join('/'),target:name,sha256:crypto.createHash('sha256').update(fs.readFileSync(from)).digest('hex')});}
  }
}
const ownedSeedDirs=['design-taste-frontend','humanizer','impeccable'].map(name=>'workspace-seed/.dsh/skills/'+name);
function copyWorkspaceSeed(sourceRoot,payload,manifest){
  // The Windows candidate inherits a previous release. Replace these checkout-owned skill trees in staging.
  for(const dir of ownedSeedDirs)fs.accessSync(path.join(sourceRoot,dir,'SKILL.md'));
  fs.mkdirSync(payload,{recursive:true});
  const staging=fs.realpathSync(payload);
  if(!path.relative(staging,fs.realpathSync(sourceRoot)))throw Error('Cannot stage a seed over the checkout');
  for(const rel of ['workspace-seed','workspace-seed/.dsh','workspace-seed/.dsh/skills',...ownedSeedDirs]){
    const dir=path.join(staging,rel);
    if(fs.existsSync(dir)&&path.relative(dir,fs.realpathSync(dir)))throw Error('Cannot replace a redirected staging directory: '+rel);
  }
  for(const dir of ownedSeedDirs)fs.rmSync(path.join(staging,dir),{recursive:true,force:true});
  const target=path.join(staging,'workspace-seed');
  fs.mkdirSync(target,{recursive:true});
  overlay(path.join(sourceRoot,'workspace-seed'),target,manifest,'resources/workbench/workspace-seed');
}
function copySource(from,to,target,manifest){
  fs.copyFileSync(from,to);
  manifest.push({source:path.relative(root,from).split(path.sep).join('/'),target,sha256:crypto.createHash('sha256').update(fs.readFileSync(from)).digest('hex')});
}
function copyDesktopIntegration(sourceRoot,payload,manifest,prefix='resources/workbench'){
  const from=path.join(sourceRoot,'desktop/integration');
  for(const name of ['desktop/integration','node_modules/@qunxing/desktop-session']){
    const folder=path.join(payload,name);
    fs.mkdirSync(folder,{recursive:true});
    const packaged=name.startsWith('node_modules/');
    overlay(from,folder,manifest,prefix+'/'+name,packaged?'index.mjs':'');
    if(packaged)copySource(path.join(__dirname,'desktop-session-entry.mjs'),path.join(folder,'index.mjs'),prefix+'/'+name+'/index.mjs',manifest);
  }
}
function copyBackupConfiguration(sourceRoot,payload,manifest){
  fs.mkdirSync(path.join(payload,'config'),{recursive:true});
  for(const name of ['backup-settings.json','postgres-backup-runtime.json'])
    copySource(path.join(sourceRoot,'config',name),path.join(payload,'config',name),'resources/workbench/config/'+name,manifest);
}
function copyWordTemplates(sourceRoot,payload,manifest,collection){
  const folder='config/templates/'+collection,source=path.join(sourceRoot,folder),target=path.join(payload,folder);
  const catalog=JSON.parse(fs.readFileSync(path.join(source,'catalog.json'),'utf8'));
  fs.mkdirSync(target,{recursive:true});
  for(const {id,asset,source:origin} of catalog.templates){
    const expectedId=(collection==='contracts'?'contract-':'')+asset.slice(0,-5);
    if(!/^[a-z0-9-]+\.docx$/.test(asset)||id!==expectedId)
      throw Error('Invalid built-in contract template asset: '+id);
    copySource(path.join(source,asset),path.join(target,asset),'resources/workbench/'+folder+'/'+asset,manifest);
    if(manifest.at(-1).sha256!==origin.sha256)throw Error('Contract template digest mismatch: '+id);
  }
  copySource(path.join(source,'catalog.json'),path.join(target,'catalog.json'),'resources/workbench/'+folder+'/catalog.json',manifest);
}
function copyContractTemplates(sourceRoot,payload,manifest){
  copyWordTemplates(sourceRoot,payload,manifest,'contracts');
  copyWordTemplates(sourceRoot,payload,manifest,'practice');
}
function copyDesktopRunners(sourceRoot,payload,manifest){
  const runner=path.join(payload,'desktop-runner');
  fs.mkdirSync(runner,{recursive:true});
  for(const name of ['case-memory-runtime.cjs','host-recovery.cjs','installed-host.cjs','installed-migrations.cjs',
    'installed-runtime.cjs','installed-stop.cjs','directory-lease.cjs','stop-installed.cjs','backup-preparation.cjs','local-backup.cjs',
    'restore-activation.cjs','restore-pending.cjs','data-location.cjs','personal-profiles.cjs','platform-runtime.cjs','personal-platform-runtime.cjs'])
    copySource(path.join(sourceRoot,'desktop',name),path.join(runner,name),'resources/workbench/desktop-runner/'+name,manifest);
}
function copyDesktopApp(sourceRoot,app,manifest){
  fs.mkdirSync(app,{recursive:true});
  const desktop=path.join(sourceRoot,'desktop');
  const names=new Set(fs.readdirSync(app,{withFileTypes:true})
    .filter(entry=>entry.isFile()&&fs.existsSync(path.join(desktop,entry.name))).map(entry=>entry.name));
  // The immutable bootstrap predates these files; enumerating that app alone would omit them.
  for(const name of ['directory-lease.cjs','backup.html','backup.css','backup.js','backup-preload.cjs','backup-controller.cjs',
    'backup-window.cjs','backup-runtime.cjs','data-location.cjs','personal-profiles.cjs','personal-auth.cjs','personal-session-storage.cjs','platform-runtime.cjs','personal-platform-relay.cjs'])names.add(name);
  for(const name of names){
    const source=path.join(desktop,name),stat=fs.lstatSync(source);
    if(stat.isSymbolicLink()||!stat.isFile())throw Error('Desktop app source must be a regular file: '+name);
    copySource(source,path.join(app,name),'app.asar/'+name,manifest);
  }
}
function copyMediaRegistry(source,payload,manifest){
  const registry=JSON.parse(fs.readFileSync(source,'utf8')),ids=new Set();
  if(registry.version!==1||!Array.isArray(registry.sources)||!registry.sources.length)throw Error('Invalid media source registry');
  for(const item of registry.sources){
    let url;try{url=new URL(item.url);}catch{throw Error('Invalid media source registry URL');}
    if(typeof item.id!=='string'||!item.id||ids.has(item.id)||typeof item.title!=='string'||!item.title||
      url.protocol!=='https:'||url.username||url.password||!Array.isArray(item.allowed_hosts)||!item.allowed_hosts.includes(url.hostname)||
      !['news','law'].includes(item.source_kind)||!Number.isInteger(item.refresh_minutes)||item.refresh_minutes<=0)throw Error('Invalid media source registry');
    ids.add(item.id);
  }
  fs.mkdirSync(path.join(payload,'sources'),{recursive:true});
  copySource(source,path.join(payload,'sources/media-source-registry.json'),'resources/workbench/sources/media-source-registry.json',manifest);
}
function copySkillLabels(source,payload,manifest){
  const catalog=JSON.parse(fs.readFileSync(source,'utf8'));
  if(catalog.version!==1||!catalog.labels||Array.isArray(catalog.labels)||typeof catalog.labels!=='object'||
    !Object.entries(catalog.labels).every(([id,label])=>/^[a-z0-9-]+$/.test(id)&&typeof label==='string'&&label.trim()))throw Error('Invalid Skill label catalog');
  const relative='node_modules/@deepseek-ai/dsh-client-ui-skill/lib/client.js',file=path.join(payload,relative);
  const original=fs.readFileSync(file,'utf8'),matches=[...original.matchAll(/const qxSkillLabels = (\{[\s\S]*?\});/g)];
  if(matches.length!==1)throw Error('Skill label mapping differs from the pinned UI');
  const labels={...JSON.parse(matches[0][1]),...catalog.labels};
  const updated=original.replace(matches[0][0],()=>'const qxSkillLabels = '+JSON.stringify(labels,null,2)+';');
  fs.mkdirSync(path.join(payload,'config'),{recursive:true});
  copySource(source,path.join(payload,'config/skill-labels.zh-CN.json'),'resources/workbench/config/skill-labels.zh-CN.json',manifest);
  fs.writeFileSync(file,updated);
  return {target:'resources/workbench/'+relative,sha256:crypto.createHash('sha256').update(updated).digest('hex')};
}
function copyContentWatchAssets(payload,manifest){
  for(const relative of ['desktop/directory-lease.cjs','scripts/prepare-content-watch.mjs','sources/xiaohongshu-mcp-Apache-2.0.txt','sources/restic-BSD-2-Clause.txt']){
    const target=path.join(payload,relative);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    copySource(path.join(root,relative),target,'resources/workbench/'+relative,manifest);
  }
}
function stageBrandHeadings(base,payload,productName){
  // Both prebuilt UI bundles in the pinned bootstrap already contain the former Chinese name.
  const previous='AI师兄法律助手平台';
  return ['dsh-client-ui-conversation','dsh-client-ui-settings-models'].map(name=>{
    const relative=`node_modules/@deepseek-ai/${name}/lib/client.js`;
    const original=fs.readFileSync(path.join(base,relative),'utf8');
    if(original.split(previous).length!==2)throw Error('Unexpected pinned brand heading in '+relative);
    const updated=original.replace(previous,productName);
    fs.writeFileSync(path.join(payload,relative),updated);
    return {target:'resources/workbench/'+relative,sha256:crypto.createHash('sha256').update(updated).digest('hex')};
  });
}
async function main(){
  await verifyRuntimeManifest(runtime,{os:process.platform,arch:process.arch});
  if(!process.argv[2])throw Error('Usage: node stage.cjs <new-stage-directory> [verified-0.2.14-installer]');
  const stage=path.resolve(process.argv[2]);
  if(process.argv[3]==='--refresh'){await refresh(stage);return;}
  if(fs.existsSync(stage))throw Error('Use a new stage directory; existing files are never deleted');
  fs.mkdirSync(stage,{recursive:true});
  const cache=path.resolve(process.env.QX_RELEASE_CACHE||path.join(stage,'downloads'));fs.mkdirSync(cache,{recursive:true});
  const installer=process.argv[3]?path.resolve(process.argv[3]):path.join(cache,path.basename(new URL(lock.url).pathname));
  await download(lock.url,installer,lock.sha256);
  const archiveTool=path.join(cache,path.basename(new URL(lock.sevenZip.url).pathname));await download(lock.sevenZip.url,archiveTool,lock.sevenZip.sha256);
  const tools=path.join(stage,'extractor');
  execFileSync(await sevenZip(),['x',archiveTool,'-o'+tools,'-y','7z.exe','7z.dll'],{windowsHide:true,stdio:'pipe'});
  const seven=path.join(tools,'7z.exe'),container=path.join(stage,'container'),base=path.join(stage,'base');
  execFileSync(seven,['x',installer,'-o'+container,'-y','$PLUGINSDIR/app-64.7z'],{windowsHide:true,stdio:'pipe'});
  execFileSync(seven,['x',path.join(container,'$PLUGINSDIR/app-64.7z'),'-o'+base,'-y','-bso0','-bsp0'],{windowsHide:true,stdio:'pipe'});
  const upstream=new Set(upstreamInputs.map(c=>path.join(base,c.file)));
  const candidate=path.join(stage,'win-unpacked');fs.cpSync(base,candidate,{recursive:true,filter:source=>!upstream.has(source)});
  await refresh(stage);
}
async function refresh(stage){
  const base=path.join(stage,'base'),candidate=path.join(stage,'win-unpacked');
  if(!fs.existsSync(path.join(base,'resources/app.asar'))||!fs.existsSync(path.join(candidate,'resources/workbench/runtime')))throw Error('Not a release stage');
  await require('./verify-stage.cjs').verifyBase(stage);
  for(const item of lock.upgradeBases||[]){
    if(!/^\d+\.\d+\.\d+$/.test(item.version))throw Error('Invalid upgrade baseline');
    const destination=path.join(stage,'upgrade-bases',item.version);
    if(!fs.existsSync(destination)){
      const cache=path.resolve(process.env.QX_RELEASE_CACHE||path.join(stage,'downloads'));fs.mkdirSync(cache,{recursive:true});
      const installer=path.join(cache,item.localArtifact||path.basename(new URL(item.url).pathname));
      await download(item.url,installer,item.sha256);
      const seven=path.join(stage,'extractor/7z.exe'),container=path.join(stage,'upgrade-containers',item.version);
      execFileSync(seven,['x',installer,'-o'+container,'-y','$PLUGINSDIR/app-64.7z'],{windowsHide:true,stdio:'pipe'});
      execFileSync(seven,['x',path.join(container,'$PLUGINSDIR/app-64.7z'),'-o'+destination,'-y','-bso0','-bsp0'],{windowsHide:true,stdio:'pipe'});
    }
  }
  await require('./verify-stage.cjs').verifyUpgradeBases(stage);
  await stageApplication(stage);
}
// The application overlay is independent of the historical upgrade images. The
// installer build still verifies every base and every staged byte before packaging.
async function stageApplication(stage){
  const base=path.join(stage,'base'),candidate=path.join(stage,'win-unpacked');
  const payload=path.join(candidate,'resources/workbench'),asar=load('@electron/asar');
  const cache=path.resolve(process.env.QX_RELEASE_CACHE||path.join(stage,'downloads'));fs.mkdirSync(cache,{recursive:true});
  const upstream=[];
  // A previous signed build may have replaced the Electron executable in this staging tree.
  fs.copyFileSync(path.join(base,'QunxingWorkbench.exe'),path.join(candidate,'QunxingWorkbench.exe'));
  for(const component of upstreamInputs){
    const file=path.join(cache,component.cache);
    await download(component.url,file,component.sha256);
    const destination=path.join(candidate,component.file);
    if(!fs.existsSync(destination)||await digest(destination)!==component.sha256)fs.copyFileSync(file,destination);
    upstream.push({target:component.file,sha256:component.sha256});
  }
  await verifyRuntimeManifest(runtime,{os:process.platform,arch:process.arch},candidate);
  // Each refresh starts with a clean ASAR tree. A prior cloud build may contain optional auth assets.
  const app=fs.mkdtempSync(path.join(stage,'app-input-'));
  try {
    asar.extractAll(path.join(base,'resources/app.asar'),app);
    await require('./stage-updater.cjs').stageUpdater(app,cache,download);
    const manifest=[];
    for(const folder of ['bridge','plugins','legacy'])overlay(path.join(root,folder),path.join(payload,folder),manifest,'resources/workbench/'+folder);
    copyWorkspaceSeed(root,payload,manifest);
    copyMediaRegistry(path.join(root,'sources/media-source-registry.json'),payload,manifest);
    overlay(path.join(__dirname,'payload-config'),path.join(payload,'config'),manifest,'resources/workbench/config');
    copyContractTemplates(root,payload,manifest);
    copyBackupConfiguration(root,payload,manifest);
    // The conversation override is based on the branded bundle produced from the pinned bootstrap.
    const brandHeadings=stageBrandHeadings(path.join(base,'resources/workbench'),payload,require('./app-template.json').productName);
    const branded=new Set(brandHeadings.map(record=>record.target));
    const patchedTargets=new Set();
    for(const patch of runtime.patches){
      const relative=patch.package+'/'+patch.path;
      const target='resources/workbench/node_modules/'+relative;
      const modules=branded.has(target)?path.join(payload,'node_modules'):path.join(base,'resources/workbench/node_modules');
      verifyPatchInputs([patch],modules);
      copySource(path.join(__dirname,'runtime-overrides',relative),path.join(payload,'node_modules',relative),target,manifest);
      patchedTargets.add(target);
    }
    const skillLabels=copySkillLabels(path.join(root,'config/skill-labels.zh-CN.json'),payload,manifest);
    const toolLabels=require('../scripts/tool-labels.cjs').stageToolLabels(root,payload,manifest);
    for(const name of ['component-install.py','python-tool.py'])copySource(path.join(__dirname,name),path.join(payload,name),'resources/workbench/'+name,manifest);
    copyContentWatchAssets(payload,manifest);
    copyDesktopRunners(root,payload,manifest);
    copyDesktopApp(root,app,manifest);
    await require('../desktop/stage-personal-auth.cjs').stagePersonalAuth(app,manifest,{origin:process.env.QX_PERSONAL_API_ORIGIN});
    copySource(path.join(__dirname,'app-template.json'),path.join(app,'package.json'),'app.asar/package.json',manifest);
    copyDesktopIntegration(root,payload,manifest);
    // The initialization identifier is generated from source, never hashed into itself.
    const previousId=manifest.findIndex(item=>item.target==='resources/workbench/config/initialization.json');
    if(previousId>=0)manifest.splice(previousId,1);
    const fingerprint=crypto.createHash('sha256').update(JSON.stringify(manifest)).update(fs.readFileSync(path.join(app,'package.json'))).digest('hex');
    fs.writeFileSync(path.join(payload,'config/initialization.json'),JSON.stringify({schema:1,id:fingerprint})+'\n');
    await asar.createPackage(app,path.join(candidate,'resources/app.asar'));
    require('./stage-updater.cjs').verifyPackagedUpdater(path.join(candidate,'resources/app.asar'));
    fs.mkdirSync(path.join(stage,'app'),{recursive:true});
    fs.copyFileSync(path.join(app,'package.json'),path.join(stage,'app/package.json'));
    const generated=[
      ...upstream,
      skillLabels,
      ...brandHeadings.filter(record=>!patchedTargets.has(record.target)),
      toolLabels,
      {target:'resources/workbench/config/initialization.json',sha256:await digest(path.join(payload,'config/initialization.json'))},
      {target:'resources/app.asar',sha256:await digest(path.join(candidate,'resources/app.asar'))},
    ];
    fs.writeFileSync(path.join(stage,'source-manifest.json'),JSON.stringify({version:require('./app-template.json').version,bootstrap:lock,runtime,updater:require('./updater-artifacts.json'),files:manifest,generated},null,2)+'\n');
    console.log(JSON.stringify({stage,base,candidate,sourceFiles:manifest.length}));
  } finally {
    fs.rmSync(app,{recursive:true,force:true});
  }

}
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1});
module.exports={overlay,ownedSeedDirs,copyWorkspaceSeed,digest,download,stageApplication,copyMediaRegistry,copySkillLabels,copyBackupConfiguration,copyContractTemplates,copyDesktopIntegration,copyDesktopRunners,copyDesktopApp,copyContentWatchAssets,stageBrandHeadings};
