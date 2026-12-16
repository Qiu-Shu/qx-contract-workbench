const path=require('node:path');
const fs=require('node:fs');
const {execFileSync}=require('node:child_process');
const {load,packageDir,sevenZip}=require('./toolchain.cjs');
if(!process.argv[2])throw Error('Use build.cjs <stage-directory> [output-directory]; run stage.cjs first');
const stage=path.resolve(process.argv[2]);
const output=path.resolve(process.argv[3]||path.join(stage,'dist'));
const shim=path.join(stage,'build-tools');fs.mkdirSync(shim,{recursive:true});
process.env.PATH=shim+path.delimiter+path.dirname(process.execPath)+path.delimiter+process.env.PATH;
process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL??='1';
const packageInfo=JSON.parse(fs.readFileSync(path.join(stage,'app/package.json'),'utf8'));
const existingArchive=path.join(output,`${packageInfo.name}-${packageInfo.version}-x64.nsis.7z`);
if(fs.existsSync(existingArchive))throw Error('A previous archive cache exists. Use a new output directory to avoid packaging stale or interrupted files.');
const {build}=load('electron-builder');
const {prepareIncrementalPackage,prepareSharedPatch,inventory}=require('./incremental-package.cjs');
const {customizeInstaller}=require('./installer-customize.cjs');
const {ensureHdiffTools}=require('./hdiffpatch-tools.cjs');
const baseDir=path.join(stage,'base');
const baseVersion=require('./bootstrap.lock.json').version;
if(!/^\d+\.\d+\.\d+$/.test(baseVersion||''))throw Error('Invalid pinned bootstrap version');
const prepackaged=path.join(stage,'win-unpacked');
let appOutDir=prepackaged;
const installerInclude=path.join(shim,'nsis','qx-installer-include.nsh');
const thirdParty=path.join(__dirname,'vendor/hdiffpatch');
async function main(){
const {publisher,verifyPublisher,signApplication}=require('./windows-publisher.cjs');
const certificate=publisher();
const {sourceRevision,writeEvidence}=require('./release-evidence.cjs');
const source=sourceRevision();
if(process.env.QX_RELEASE_CHANNEL==='production'&&!source.clean)throw Error('Production requires a clean identifiable source commit');
const verifiedBase=await require('./verify-stage.cjs').verifyBase(stage);
const verifiedUpgrades=await require('./verify-stage.cjs').verifyUpgradeBases(stage);
await require('./verify-runtime-manifest.cjs').verifyRuntimeManifest(require('./runtime-manifest.json'),{os:process.platform,arch:process.arch},prepackaged);
require('./stage-updater.cjs').verifyPackagedUpdater(path.join(prepackaged,'resources/app.asar'));
const SEVEN_ZIP=await sevenZip();
const sevenZipLicense=path.resolve(SEVEN_ZIP,'../../LICENSE.txt');
if(prepackaged){
  fs.cpSync(thirdParty,path.join(prepackaged,'resources/licenses/hdiffpatch'),{recursive:true});
  fs.copyFileSync(sevenZipLicense,path.join(prepackaged,'resources/7zip-LICENSE.txt'));
}
fs.writeFileSync(path.join(stage,'app/package-lock.json'),JSON.stringify({name:packageInfo.name,version:packageInfo.version,lockfileVersion:3,packages:{'':{name:packageInfo.name,version:packageInfo.version}}}));
    // Differential NSIS packages use non-solid 7z archives for reusable blocks.
    const bundled=path.join(appOutDir,'resources/workbench');
    for(const relative of ['bridge/case_memory.py','bridge/case_memory_server.py','plugins/case-memory/index.mjs','desktop-runner/case-memory-runtime.cjs','config/case-memory-requirements.lock','plugins/content-watch/index.mjs','scripts/prepare-content-watch.mjs','sources/xiaohongshu-mcp-Apache-2.0.txt']){
      if(!fs.existsSync(path.join(bundled,relative)))throw Error('Required case memory file missing from package: '+relative);
    }
    for(const relative of ['node_modules/@deepseek-ai/dsh/lib/bin.js','node_modules/@deepseek-ai/libreoffice-kit-win32-x64/bin/dsoffice.exe','node_modules/@deepseek-ai/libreoffice-kit-win32-x64/prebuilds.json','node_modules/@qunxing/desktop-session/attachment-preview.mjs','node_modules/@qunxing/desktop-session/client.js','browser/node_modules/bb-browser/dist/cli.js','runtime/python/python.exe','desktop-runner/installed-host.cjs','workspace-seed/AGENTS.md','config/templates/catalog.json','config/templates/contracts/catalog.json','config/templates/practice/catalog.json','config/contract-0.2.0-defaults.json','plugins/privacy/client.js']){
      if(!fs.existsSync(path.join(bundled,relative)))throw Error('Required runtime file missing from package: '+relative);
    }
    const version=execFileSync(path.join(bundled,'runtime/node.exe'),[path.join(bundled,'node_modules/@deepseek-ai/dsh/lib/bin.js'),'--version'],{cwd:bundled,windowsHide:true,timeout:30000,encoding:'utf8'}).trim();
    if(version!==require('../package.json').dependencies['@deepseek-ai/dsh'])throw Error('Bundled Harness failed its startup check');
    execFileSync(path.join(bundled,'runtime/node.exe'),[path.resolve(__dirname,'../scripts/check_office_preview.mjs'),bundled],{windowsHide:true,timeout:30000,stdio:'pipe'});
    console.log('Packaged Node and Harness startup verified.');
    const verifiedCandidate=await require('./verify-stage.cjs').verifySources(stage,verifiedBase);
    // A prepackaged tree skips electron-builder's normal application signing hook.
    // Sign before hashing the archive and generating deltas so that both ship the same executable.
    if(certificate){
      const executable=path.join(appOutDir,'QunxingWorkbench.exe');
      signApplication(executable,certificate);
      verifiedCandidate.set('QunxingWorkbench.exe',{sha256:await require('./incremental-package.cjs').hash(executable),size:fs.statSync(executable).size});
    }
    const finalInputs=JSON.stringify([...verifiedCandidate]);

await build({publish:'never',projectDir:path.join(stage,'app'),prepackaged,
  // This hook runs after the final archive inputs are prepared, before NSIS reads
  // its include. The patch must describe those final inputs, including builder files.
  effectiveOptionComputed:async()=>{
    if(!appOutDir)throw Error('Final application tree missing');
    if(JSON.stringify([...await inventory(appOutDir)])!==finalInputs)throw Error('Candidate changed while archiving; use a fresh stage/output and do not run tests inside the candidate during packaging');
    const toolsDir=await ensureHdiffTools(SEVEN_ZIP);
    const upgrades=require('./bootstrap.lock.json').upgradeBases||[];
    const exclude=new Set(upgrades.flatMap(base=>base.deployedBaseline?Object.keys(require('./'+base.deployedBaseline.file)):[]));
    // 0.2.29 already contains the RC2 dependency tree. It needs a small independent patch.
    const previous=upgrades.filter(base=>base.version!=='0.2.29');
    const shared=await prepareSharedPatch({oldDir:baseDir,newDir:appOutDir,bases:[verifiedBase,...previous.map(base=>verifiedUpgrades.get(base.version))],
      verifiedNew:verifiedCandidate,exclude,toolsDir,output:path.join(output,'common')});
    if(shared)console.log('Shared upgrade changes: '+shared.changes.size+' files, '+shared.bytes+' bytes.');
    const incremental=await prepareIncrementalPackage({shared,oldDir:baseDir,newDir:appOutDir,fromVersion:baseVersion,toVersion:packageInfo.version,output:path.join(output,'incremental'),toolsDir,verifiedOld:verifiedBase,verifiedNew:verifiedCandidate});
    const additionalIncrementals=[];
    for(const base of upgrades){
      const original=verifiedUpgrades.get(base.version);
      const options={shared:previous.includes(base)?shared:null,oldDir:path.join(stage,'upgrade-bases',base.version),newDir:appOutDir,
        fromVersion:base.version,toVersion:packageInfo.version,toolsDir,verifiedNew:verifiedCandidate,retiredBaseline:verifiedBase};
      additionalIncrementals.push(await prepareIncrementalPackage({...options,verifiedOld:original,
        output:path.join(output,'from-'+base.version,'incremental')}));
      if(base.deployedBaseline){
        const deployedFiles=require('./'+base.deployedBaseline.file);
        const deployed=new Map(original);
        for(const [name,info] of Object.entries(deployedFiles))deployed.set(name,{...info,omitPatchInput:true});
        const alternative=await prepareIncrementalPackage({...options,verifiedOld:deployed,
          output:path.join(output,'from-'+base.version+'-'+base.deployedBaseline.id,'incremental')});
        additionalIncrementals.push({...alternative,deployedFiles});
      }
    }
    await customizeInstaller({output:path.dirname(installerInclude),templates:path.join(packageDir('app-builder-lib'),'templates/nsis'),incremental,additionalIncrementals,sevenZip:SEVEN_ZIP,sevenZipLicense});
    console.log('Changes-only installation package: '+JSON.stringify(incremental.stats));return false;
  },config:{
  appId:'cn.qunxing.harness.workbench',productName:packageInfo.productName,asar:true,compression:'normal',
  electronVersion:'44.8.0',
  directories:{output},files:['*.cjs','*.html','*.css','*.js','package.json','update-config.json'],
  publish:require('../desktop/update-config.json').feed,
  forceCodeSigning:Boolean(certificate),
  win:{executableName:'QunxingWorkbench',target:[{target:'nsis',arch:['x64']}],
    ...(certificate?{signtoolOptions:{certificateSha1:certificate,signingHashAlgorithms:['sha256']}}:{signAndEditExecutable:false}),
    artifactName:'Qunxing-Workbench-${version}-Setup.${ext}'},
  nsis:{oneClick:false,allowToChangeInstallationDirectory:true,allowElevation:false,perMachine:false,deleteAppDataOnUninstall:false,runAfterFinish:true,createDesktopShortcut:true,createStartMenuShortcut:true,include:installerInclude,differentialPackage:true,useZip:false},
  npmRebuild:false,
}}).then(async paths=>{
  const updateSigned=Boolean(process.env.QX_UPDATE_SIGNING_KEY);
  fs.renameSync(path.join(output,'latest.yml'),path.join(output,'latest.unsigned.yml'));
  if(certificate&&!updateSigned)verifyPublisher(path.join(output,`Qunxing-Workbench-${packageInfo.version}-Setup.exe`),certificate);
  if(updateSigned){
    await require('./update-release.cjs').signManifest(output,fs.readFileSync(path.join(__dirname,'update-notes.txt'),'utf8'));
    fs.unlinkSync(path.join(output,'latest.unsigned.yml'));
  }
  else console.log('Internal build: update manifest is unsigned.');
  await writeEvidence({stage,output,version:packageInfo.version,source,inventoryJSON:finalInputs,publisher:certificate,
    updateSigned});
  console.log(JSON.stringify(paths));
});
}
main().catch(error=>{console.error(error);process.exitCode=1});
