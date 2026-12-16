const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');

test('an upgrade base can already carry the pinned destination Node',async t=>{
  const {customizeInstaller}=require('./installer-customize.cjs');
  const {packageDir}=require('./toolchain.cjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qx-newer-node-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const oldest='a'.repeat(64),current='b'.repeat(64),marker='c'.repeat(64);
  async function fixture(version,node){
    const planFile=path.join(root,version+'.json');
    await fs.writeFile(planFile,JSON.stringify({fromVersion:version,toVersion:'0.2.23',
      baseMarker:{sha256:oldest},targetMarker:{sha256:marker},bootstrapNode:{oldSha256:node,newSha256:current}}));
    return {planFile,patchFile:path.join(root,version+'.hdiff'),hpatchz:path.join(root,'hpatchz.exe')};
  }
  const options={output:root,templates:path.join(packageDir('app-builder-lib'),'templates/nsis'),
    incremental:await fixture('0.2.14',oldest),additionalIncrementals:[await fixture('0.2.22',current)],
    sevenZip:path.join(root,'7za.exe'),sevenZipLicense:path.join(root,'LICENSE.txt')};
  const include=await fs.readFile(await customizeInstaller(options),'utf8');
  assert.ok(include.includes('StrCpy $qxPatchFrom "0.2.22"'));
  const intermediate='d702daa815eabbff763c7d3808e235cf031cf2ca70211b56847bc72f51e240e5';
  options.additionalIncrementals=[await fixture('0.2.22',intermediate)];
  assert.ok((await fs.readFile(await customizeInstaller(options),'utf8')).includes(intermediate));
  options.additionalIncrementals=[await fixture('0.2.22','d'.repeat(64))];
  await assert.rejects(customizeInstaller(options),/Incompatible upgrade baseline/);
});

test('0.2.29 repair plans retire only module directories absent from the installed and target inventories',async t=>{
  const {prepareIncrementalPackage}=require('./incremental-package.cjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qx-dir-repair-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const oldDir=path.join(root,'old'),newDir=path.join(root,'new');
  const prefix='resources/workbench/node_modules/@deepseek-ai/dsh-api-gateway/node_modules/';
  for(const [dir,dependency] of [[oldDir,'old'],[newDir,'restored']]){
    await fs.mkdir(path.join(dir,prefix,dependency),{recursive:true});
    await fs.writeFile(path.join(dir,prefix,dependency,'index.js'),dependency);
    await fs.writeFile(path.join(dir,'resources/app.asar'),dependency);
  }
  const retiredBaseline=new Map(['ws/lib/ws.js','ws/index.js','old/index.js','restored/index.js'].map(file=>[prefix+file,{}]));
  retiredBaseline.set('resources/workbench/workspace/private/file',{});
  const toolsDir=await require('./hdiffpatch-tools.cjs').ensureHdiffTools();
  for(const fromVersion of ['0.2.28','0.2.29']){
    const delta=await prepareIncrementalPackage({oldDir,newDir,fromVersion,toVersion:'0.2.30',
      retiredBaseline,toolsDir,output:path.join(root,fromVersion)});
    const plan=JSON.parse(await fs.readFile(delta.planFile,'utf8'));
    assert.deepEqual(plan.retiredModuleDirs,fromVersion==='0.2.29'?[prefix+'ws',prefix+'ws/lib']:undefined);
  }
});

test('a change after baseline verification cannot enter the differential payload',async t=>{
  const {inventory,prepareIncrementalPackage}=require('./incremental-package.cjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qx-verified-delta-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const oldDir=path.join(root,'old'),newDir=path.join(root,'new');
  for(const [directory,value] of [[oldDir,'older'],[newDir,'candidate']]){
    await fs.mkdir(path.join(directory,'resources'),{recursive:true});
    await fs.writeFile(path.join(directory,'resources/app.asar'),value);
  }
  const verifiedOld=await inventory(oldDir),verifiedNew=await inventory(newDir);
  await fs.writeFile(path.join(oldDir,'resources/app.asar'),'stale source');
  const toolsDir=await require('./hdiffpatch-tools.cjs').ensureHdiffTools();
  await assert.rejects(prepareIncrementalPackage({oldDir,newDir,verifiedOld,verifiedNew,
    fromVersion:'0.2.20',toVersion:'0.2.21',output:path.join(root,'patch'),toolsDir}),/changed after verification/);
});

test('builds a changes-only directory patch and leaves both release trees untouched',async()=>{
  const {prepareIncrementalPackage}=require('./incremental-package.cjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qx-incremental-package-'));
  const oldDir=path.join(root,'旧版'),newDir=path.join(root,'新版');
  await fs.mkdir(path.join(oldDir,'resources'),{recursive:true});
  await fs.mkdir(path.join(newDir,'resources'),{recursive:true});
  await fs.writeFile(path.join(oldDir,'resources/app.asar'),'old application');
  await fs.writeFile(path.join(newDir,'resources/app.asar'),'new application');
  await fs.writeFile(path.join(oldDir,'删除.txt'),'deleted');
  await fs.writeFile(path.join(newDir,'新增.txt'),'added');
  const files=Array.from({length:17},(_,i)=>'resources/entry-'+i+'.js');
  for(const name of files)await fs.writeFile(path.join(newDir,name),name.repeat(50));
  for(const dir of [oldDir,newDir])await fs.writeFile(path.join(dir,'不变.txt'),'retained');
  const before=await fs.stat(path.join(oldDir,'不变.txt'));
  const toolsDir=await require('./hdiffpatch-tools.cjs').ensureHdiffTools();
  const output=path.join(root,'package');
  const result=await prepareIncrementalPackage({oldDir,newDir,fromVersion:'0.2.6',toVersion:'0.2.7',output,toolsDir});
  const plan=JSON.parse(await fs.readFile(result.planFile,'utf8'));
  assert.deepEqual(plan.changes.map(v=>v.path).sort(),['resources/app.asar','删除.txt','新增.txt',...files].sort());
  assert.equal(plan.stats.unchangedFiles,1);
  assert.equal((await fs.stat(path.join(oldDir,'不变.txt'))).mtimeMs,before.mtimeMs);
  assert.equal(await fs.readFile(path.join(oldDir,'resources/app.asar'),'utf8'),'old application');
  await assert.rejects(fs.access(path.join(output,'old-changes','不变.txt')));
  await assert.rejects(fs.access(path.join(output,'new-changes','不变.txt')));
  assert.ok((await fs.stat(result.patchFile)).size>0);
});
test('a known deployed program upgrades by hash and recovers its exact original bytes',async t=>{
  const crypto=require('node:crypto');
  const {prepareIncrementalPackage,inventory}=require('./incremental-package.cjs');
  const {applyUpdate,recoverUpdate,finalizeUpdate}=require('./incremental-install.cjs');
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'qx-field-update-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const original=path.join(root,'original'),updated=path.join(root,'updated'),app=path.join(root,'installed');
  for(const [dir,version] of [[original,'022'],[updated,'024']]){
    await fs.mkdir(path.join(dir,'resources'),{recursive:true});
    await fs.writeFile(path.join(dir,'QunxingWorkbench.exe'),'test app');
    await fs.writeFile(path.join(dir,'resources/app.asar'),version);
    await fs.writeFile(path.join(dir,'program.js'),version);
  }
  const historical=Buffer.from('previously deployed program');
  const verifiedOld=await inventory(original);
  verifiedOld.set('program.js',{sha256:crypto.createHash('sha256').update(historical).digest('hex'),size:historical.length,omitPatchInput:true});
  const delta=await prepareIncrementalPackage({oldDir:original,newDir:updated,fromVersion:'0.2.22',toVersion:'0.2.24',verifiedOld,
    output:path.join(root,'delta'),toolsDir:await require('./hdiffpatch-tools.cjs').ensureHdiffTools()});
  await fs.cp(original,app,{recursive:true});
  const args={...delta,installDir:app};
  await assert.rejects(applyUpdate(args),{code:'UPDATE_BASE_MISMATCH'});
  await fs.writeFile(path.join(app,'program.js'),historical);
  await applyUpdate(args);
  assert.equal(await fs.readFile(path.join(app,'program.js'),'utf8'),'024');
  recoverUpdate({installDir:app});
  assert.deepEqual(await fs.readFile(path.join(app,'program.js')),historical);
  await applyUpdate(args);
  finalizeUpdate({installDir:app});
  assert.equal(await fs.readFile(path.join(app,'resources/app.asar'),'utf8'),'024');
});
test('upgrade paths share the manifest and identical Node deltas, validate each component and roll back',async t=>{
  const {inventory,prepareIncrementalPackage,prepareSharedPatch}=require('./incremental-package.cjs');
  const {applyUpdate,recoverUpdate,finalizeUpdate}=require('./incremental-install.cjs');
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'qx-shared-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const [oldDir,other,newDir]=['old','other','target'].map(name=>path.join(root,name));
  for(const dir of [oldDir,other,newDir]){
    await fs.mkdir(path.join(dir,'resources'),{recursive:true});
    await fs.mkdir(path.join(dir,'resources/workbench/runtime'),{recursive:true});
    await fs.writeFile(path.join(dir,'resources/workbench/runtime/node.exe'),dir===newDir?'node new':'node old');
    await fs.writeFile(path.join(dir,'QunxingWorkbench.exe'),'test app');
    await fs.writeFile(path.join(dir,'resources/app.asar'),path.basename(dir));
    await fs.writeFile(path.join(dir,'resources/工具.txt'),dir===newDir?'new':'old');
    await fs.writeFile(path.join(dir,'resources',dir===newDir?'新增.txt':'旧.txt'),'shared');
    await fs.writeFile(path.join(dir,'specific.txt'),dir===other?'other':'unchanged');
  }
  const toolsDir=await require('./hdiffpatch-tools.cjs').ensureHdiffTools();
  const bases=await Promise.all([oldDir,other].map(inventory)),verifiedNew=await inventory(newDir);
  const shared=await prepareSharedPatch({oldDir,newDir,bases,verifiedNew,toolsDir,output:path.join(root,'common'),
    exclude:new Set(['resources/workbench/runtime/node.exe'])});
  assert.equal(shared.changes.size,3);
  const deltas=[];
  for(const [index,source] of [oldDir,other].entries()){
    const delta=await prepareIncrementalPackage({oldDir:source,newDir,shared,toolsDir,output:path.join(root,'delta'+index),
      fromVersion:'0.2.'+(22+index),toVersion:'0.2.29',verifiedOld:bases[index],verifiedNew});
    const before=await inventory(source),args={...delta,installDir:source};
    deltas.push(delta);
    const raw=JSON.parse(await fs.readFile(delta.planFile,'utf8'));
    assert.ok(raw.commonPlanSha256&&raw.nodePatchSha256);
    assert.equal(raw.changes.length+shared.changes.size,raw.stats.changedFiles);
    for(const [name,code] of [['common.json','UPDATE_PLAN'],['node.hdiff','UPDATE_PATCH_HASH']]){
      const file=path.join(path.dirname(delta.planFile),name),original=await fs.readFile(file);
      await fs.writeFile(file,'[]');
      await assert.rejects(applyUpdate(args),{code});
      await fs.writeFile(file,original);
      assert.deepEqual(await inventory(source),before);
    }
    const common=path.join(path.dirname(delta.patchFile),'common.hdiff'),bytes=await fs.readFile(common);
    await fs.writeFile(common,'corrupt');
    await assert.rejects(applyUpdate(args),{code:'UPDATE_PATCH_HASH'});
    await fs.writeFile(common,bytes);assert.deepEqual(await inventory(source),before);
    await applyUpdate(args);
    recoverUpdate({installDir:source});
    assert.deepEqual(await inventory(source),before);
    await applyUpdate(args);finalizeUpdate({installDir:source});
    assert.deepEqual(await inventory(source),verifiedNew);
  }
  assert.ok(deltas[0].nodeFile);
  assert.equal(deltas[0].nodeFile,deltas[1].nodeFile);
  const {customizeInstaller}=require('./installer-customize.cjs');
  const include=await customizeInstaller({output:path.join(root,'nsis'),templates:path.join(require('./toolchain.cjs').packageDir('app-builder-lib'),'templates/nsis'),
    incremental:deltas[0],additionalIncrementals:deltas.slice(1),sevenZip:toolsDir,sevenZipLicense:toolsDir});
  const text=await fs.readFile(include,'utf8');
  for(const file of ['node.hdiff','common.hdiff','common.json'])assert.equal(text.split('File "/oname=$PLUGINSDIR\\'+file+'"').length,2);
});
