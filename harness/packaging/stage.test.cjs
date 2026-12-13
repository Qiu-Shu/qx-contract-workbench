const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {copyMediaRegistry}=require('./stage.cjs');
const {spawnSync}=require('node:child_process');

test('new and refreshed Windows seeds use checkout files for the three owned skills only',async t=>{
  const {copyWorkspaceSeed}=require('./stage.cjs'),{verifySources}=require('./verify-stage.cjs');
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qx-owned-seed-'));
  t.after(()=>{assert.equal(path.dirname(temp),path.resolve(os.tmpdir()));fs.rmSync(temp,{recursive:true,force:true});});
  const source=path.join(temp,'repo'),base=path.join(temp,'base'),candidate=path.join(temp,'win-unpacked');
  const prefix='resources/workbench/',skills='workspace-seed/.dsh/skills/';
  const owned=['design-taste-frontend','humanizer','impeccable'];
  const put=(root,name,data)=>{const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,data);};
  for(const name of owned){
    put(source,skills+name+'/SKILL.md','current '+name);
    put(source,skills+name+'/references/new.md','new');
    put(base,prefix+skills+name+'/SKILL.md','old');
    put(base,prefix+skills+name+'/legacy/retired.md','retired');
  }
  const neighbour=prefix+skills+'impeccable-custom/legacy/retired.md';
  put(base,neighbour,'inherited');
  fs.cpSync(base,candidate,{recursive:true});
  const records=[];
  const payload=path.join(candidate,'resources/workbench');
  copyWorkspaceSeed(source,payload,records);
  assert.equal(records.length,6);
  for(const name of owned){
    assert.equal(fs.readFileSync(path.join(payload,skills+name+'/SKILL.md'),'utf8'),'current '+name);
    assert.equal(fs.existsSync(path.join(payload,skills+name+'/legacy/retired.md')),false);
    assert.equal(fs.readFileSync(path.join(base,prefix+skills+name+'/legacy/retired.md'),'utf8'),'retired');
  }
  assert.equal(fs.readFileSync(path.join(candidate,neighbour),'utf8'),'inherited');
  // The fixture checkout lives outside harness, so express source records relative to its own root.
  const files=records.map(r=>({...r,source:path.relative(source,path.resolve(__dirname,'..',r.source)).split(path.sep).join('/')}));
  fs.writeFileSync(path.join(temp,'source-manifest.json'),JSON.stringify({files,generated:[]}));
  await verifySources(temp,undefined,source);
  put(candidate,prefix+skills+'humanizer/legacy/retired.md','retired');
  await assert.rejects(verifySources(temp,undefined,source),/unexpected files/);
  copyWorkspaceSeed(source,payload,[]);
  await verifySources(temp,undefined,source);
  const fresh=path.join(temp,'fresh');copyWorkspaceSeed(source,fresh,[]);
  assert.ok(fs.existsSync(path.join(fresh,skills+'humanizer/references/new.md')));
  assert.throws(()=>copyWorkspaceSeed(source,source,[]),/checkout/);
  const redirected=path.join(temp,'redirected');fs.mkdirSync(redirected);
  fs.symlinkSync(path.join(source,'workspace-seed'),path.join(redirected,'workspace-seed'),'junction');
  assert.throws(()=>copyWorkspaceSeed(source,redirected,[]),/redirected/);
  assert.equal(fs.readFileSync(path.join(source,skills+'humanizer/SKILL.md'),'utf8'),'current humanizer');
});

test('source verification reopens a rebuilt ASAR at the same path and rejects different bytes',async t=>{
  const {load}=require('./toolchain.cjs'),asar=load('@electron/asar');
  const {hash}=require('./incremental-package.cjs'),{verifySources}=require('./verify-stage.cjs');
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qx-rebuilt-asar-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const root=path.join(temp,'win-unpacked/resources'),input=path.join(temp,'input'),archive=path.join(root,'app.asar');
  fs.mkdirSync(root,{recursive:true});fs.mkdirSync(input);
  fs.writeFileSync(path.join(input,'module.cjs'),'old');await asar.createPackage(input,archive);
  assert.equal(asar.extractFile(archive,'module.cjs').toString(),'old');
  const source='desktop/installed-migrations.cjs',actual=path.resolve(__dirname,'..',source);
  fs.writeFileSync(path.join(input,'a.txt'),'a new earlier member changes offsets');
  fs.copyFileSync(actual,path.join(input,'module.cjs'));
  const rebuilt=path.join(temp,'rebuilt.asar');await asar.createPackage(input,rebuilt);fs.copyFileSync(rebuilt,archive);
  const manifest={files:[{source,target:'app.asar/module.cjs',sha256:await hash(actual)}],
    generated:[{target:'resources/app.asar',sha256:await hash(archive)}]};
  fs.writeFileSync(path.join(temp,'source-manifest.json'),JSON.stringify(manifest));
  assert.equal((await verifySources(temp,new Map())).size,1);
  fs.writeFileSync(path.join(input,'module.cjs'),'unexpected');
  await asar.createPackage(input,rebuilt);fs.copyFileSync(rebuilt,archive);
  await assert.rejects(verifySources(temp,new Map()),/Candidate differs from source/);
});

test('release bridge omits Python development fixtures and retains its packaged smoke checks',t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qx-bridge-release-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const source=path.join(temp,'inputs'),output=path.join(temp,'overlay');
  fs.mkdirSync(source);fs.mkdirSync(output);
  for(const name of ['server.py','test_docx_delivery.py','check_image_objects_mcp.py','check_business_mcp.py','check_document_mcp.py'])
    fs.writeFileSync(path.join(source,name),'fixture');
  require('./stage.cjs').overlay(source,output,[]);
  assert.deepEqual(fs.readdirSync(output).sort(),['check_business_mcp.py','check_document_mcp.py','server.py']);
});

test('installed desktop-session delegates to the canonical application graph',async t=>{
  const {pathToFileURL}=require('node:url');
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qx-desktop-package-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const source=path.join(temp,'source'),out=path.join(temp,'workbench'),records=[];
  fs.mkdirSync(path.join(source,'desktop/integration'),{recursive:true});
  fs.mkdirSync(path.join(out,'plugins/knowledge'),{recursive:true});
  fs.writeFileSync(path.join(out,'plugins/knowledge/history.mjs'),'export const handler=()=>true;');
  fs.writeFileSync(path.join(source,'desktop/integration/index.mjs'),"export {handler as apply} from '../../plugins/knowledge/history.mjs';");
  fs.writeFileSync(path.join(source,'desktop/integration/client.js'),'// renderer asset');
  require('./stage.cjs').copyDesktopIntegration(source,out,records);
  const canonical=await import(pathToFileURL(path.join(out,'desktop/integration/index.mjs')));
  const pkg=path.join(out,'node_modules/@qunxing/desktop-session');
  const packaged=await import(pathToFileURL(path.join(pkg,'index.mjs')));
  assert.equal(packaged.apply,canonical.apply);
  assert.ok(fs.existsSync(path.join(pkg,'client.js')));
  assert.equal(records.length,new Set(records.map(item=>item.target)).size);
});

test('packaged contract catalog and Word assets match the product templates',t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qx-contract-assets-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const records=[];
  require('./stage.cjs').copyContractTemplates(path.resolve(__dirname,'..'),temp,records);
  const folder=path.join(temp,'config/templates/contracts');
  const {templates}=JSON.parse(fs.readFileSync(path.join(folder,'catalog.json')));
  assert.equal(templates.length,8);
  const practice=path.join(temp,'config/templates/practice');
  const forms=JSON.parse(fs.readFileSync(path.join(practice,'catalog.json'))).templates;
  assert(forms.some(t=>t.id==='practice-representative'));
  assert.deepEqual(new Set(fs.readdirSync(practice)),new Set(['catalog.json',...forms.map(t=>t.asset)]));
  for(const row of forms)assert(records.some(f=>f.target.endsWith('/'+row.asset)&&f.sha256===row.source.sha256));
  assert.deepEqual(new Set(fs.readdirSync(folder)),new Set(['catalog.json',...templates.map(t=>t.asset)]));
  for(const row of templates)assert(records.some(f=>f.target.endsWith('/'+row.asset)&&f.sha256===row.source.sha256));
});

test('staging replaces both prebuilt Chinese brand strings and matches the development UI patches',t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qx-brand-stage-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const base=path.join(temp,'base'),payload=path.join(temp,'payload');
  const productName=require('./app-template.json').productName;
  const labels=[['dsh-client-ui-conversation','"hero.headline": "'],['dsh-client-ui-settings-models','welcomeTitle: "欢迎使用']];
  for(const [name,prefix] of labels){
    const relative=`node_modules/@deepseek-ai/${name}/lib/client.js`;
    for(const dir of [base,payload])fs.mkdirSync(path.dirname(path.join(dir,relative)),{recursive:true});
    fs.writeFileSync(path.join(base,relative),prefix+'AI师兄法律助手平台"');
  }
  const {stageBrandHeadings}=require('./stage.cjs');
  const generated=stageBrandHeadings(base,payload,productName);
  assert.deepEqual(stageBrandHeadings(base,payload,productName),generated);
  for(const [index,[name,prefix]] of labels.entries()){
    const relative=`node_modules/@deepseek-ai/${name}/lib/client.js`;
    const updated=fs.readFileSync(path.join(payload,relative),'utf8');
    assert.equal(updated,prefix+'庭序 律师 AI"');
    const patch=fs.readFileSync(path.join(__dirname,'../patches',`@deepseek-ai__${name}@0.2.2-alpha.2.patch`),'utf8');
    assert.ok(patch.split('\n').some(line=>line.startsWith('+')&&line.includes(updated)));
    assert.equal(generated[index].target,'resources/workbench/'+relative);
    assert.equal(generated[index].sha256,require('node:crypto').createHash('sha256').update(updated).digest('hex'));
  }
});

test('runner overlay includes new backup entry points without shipping development tests',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qx-runner-overlay-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.resolve(__dirname,'..'),payload=path.join(root,'payload'),manifest=[];
  require('./stage.cjs').copyDesktopRunners(source,payload,manifest);
  require('./stage.cjs').copyBackupConfiguration(source,payload,manifest);
  const runner=path.join(payload,'desktop-runner');
  for(const name of ['backup-preparation.cjs','local-backup.cjs','directory-lease.cjs','installed-stop.cjs','installed-runtime.cjs',
    'restore-activation.cjs','restore-pending.cjs','data-location.cjs','personal-profiles.cjs','platform-runtime.cjs','personal-platform-runtime.cjs']){
    assert.deepEqual(fs.readFileSync(path.join(runner,name)),fs.readFileSync(path.join(source,'desktop',name)));
    assert.equal(manifest.filter(item=>item.target==='resources/workbench/desktop-runner/'+name).length,1);
  }
  assert.equal(typeof require(path.join(runner,'backup-preparation.cjs')).inspectScope,'function');
  assert.equal(typeof require(path.join(runner,'local-backup.cjs')).createLocalBackup,'function');
  assert.equal(fs.readdirSync(runner).some(name=>name.includes('.test.')||name.startsWith('check-')),false);
});

test('desktop overlay adds maintenance files absent from the old app and records each source once',t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qx-maintenance-app-overlay-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const source=path.join(temp,'source'),desktop=path.join(source,'desktop'),app=path.join(temp,'app'),manifest=[];
  fs.mkdirSync(desktop,{recursive:true});fs.mkdirSync(app);
  const added=['directory-lease.cjs','backup.html','backup.css','backup.js','backup-preload.cjs','backup-controller.cjs','backup-window.cjs','backup-runtime.cjs','data-location.cjs','personal-profiles.cjs','personal-auth.cjs','personal-session-storage.cjs','platform-runtime.cjs','personal-platform-relay.cjs'];
  for(const name of ['main.cjs',...added])fs.writeFileSync(path.join(desktop,name),'synthetic current '+name);
  fs.writeFileSync(path.join(desktop,'backup-ui.test.cjs'),'must not ship');
  fs.writeFileSync(path.join(desktop,'check-synthetic.cjs'),'must not ship');
  fs.writeFileSync(path.join(app,'main.cjs'),'old bootstrap');
  fs.writeFileSync(path.join(app,'backup.js'),'old maintenance version');
  fs.writeFileSync(path.join(app,'third-party.txt'),'preserved dependency');
  require('./stage.cjs').copyDesktopApp(source,app,manifest);
  for(const name of ['main.cjs',...added]){
    assert.deepEqual(fs.readFileSync(path.join(app,name)),fs.readFileSync(path.join(desktop,name)));
    assert.equal(manifest.filter(item=>item.target==='app.asar/'+name).length,1);
  }
  assert.equal(manifest.length,added.length+1);
  assert.equal(fs.readFileSync(path.join(app,'third-party.txt'),'utf8'),'preserved dependency');
  assert.equal(fs.existsSync(path.join(app,'backup-ui.test.cjs')),false);
  assert.equal(fs.existsSync(path.join(app,'check-synthetic.cjs')),false);
  fs.unlinkSync(path.join(desktop,'backup-controller.cjs'));
  assert.throws(()=>require('./stage.cjs').copyDesktopApp(source,app,[]),/ENOENT/);
});

test('source overlay supplies the snapshot worker configurations without building an installer',{skip:process.platform!=='win32'||!process.env.QX_TEST_PYTHON},t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qx-backup-overlay-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.resolve(__dirname,'..'),payload=path.join(root,'payload'),manifest=[];
  require('./stage.cjs').copyBackupConfiguration(source,payload,manifest);
  for(const name of ['backup-settings.json','postgres-backup-runtime.json'])
    assert.deepEqual(fs.readFileSync(path.join(payload,'config',name)),fs.readFileSync(path.join(source,'config',name)));
  assert.equal(manifest.length,2);
  fs.mkdirSync(path.join(payload,'bridge'));fs.copyFileSync(path.join(source,'bridge/backup_snapshot.py'),path.join(payload,'bridge/backup_snapshot.py'));
  const target=path.join(root,'private');
  const result=spawnSync(process.env.QX_TEST_PYTHON,['-B',path.join(payload,'bridge/backup_snapshot.py')],{encoding:'utf8',windowsHide:true,input:JSON.stringify({action:'private-directory',path:target})});
  assert.equal(result.status,0,result.stderr);
  assert.equal(fs.realpathSync.native(JSON.parse(result.stdout).path),fs.realpathSync.native(target));
  assert.ok(fs.statSync(target).isDirectory());
});

test('registry validation rejects invalid configuration before replacing the payload',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qx-media-registry-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'registry.json'),payload=path.join(root,'payload');
  fs.mkdirSync(path.join(payload,'sources'),{recursive:true});
  const target=path.join(payload,'sources/media-source-registry.json');
  fs.writeFileSync(target,'previous valid payload');
  const valid={version:1,sources:[{id:'synthetic',title:'Synthetic source',url:'https://example.org/',allowed_hosts:['example.org'],source_kind:'news',refresh_minutes:30}]};
  for(const alter of [v=>v.version=2,v=>v.sources=[],v=>v.sources.push({...v.sources[0]}),v=>v.sources[0].allowed_hosts=[],v=>v.sources[0].refresh_minutes=-1]){
    const value=structuredClone(valid);alter(value);fs.writeFileSync(source,JSON.stringify(value));
    assert.throws(()=>copyMediaRegistry(source,payload,[]),/Invalid media source registry/);
    assert.equal(fs.readFileSync(target,'utf8'),'previous valid payload');
  }
});
