const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {initialize,readRuntime,stopInstalledHost}=require('./installed-runtime.cjs');
test('native computer use defaults on only for supported desktop builds',()=>{
  const {nativeCuaSupported}=require('./platform-runtime.cjs');
  assert.equal(nativeCuaSupported('win32','x64','10.0.22000'),true);
  assert.equal(nativeCuaSupported('win32','x64','10.0.19045'),false);
  assert.equal(nativeCuaSupported('win32','arm64','10.0.26100'),false);
  assert.equal(nativeCuaSupported('win32','x64','unknown'),false);
  assert.equal(nativeCuaSupported('darwin','arm64','23.0.0'),true);
  assert.equal(nativeCuaSupported('darwin','arm64','22.6.0'),false);
  assert.equal(nativeCuaSupported('linux','x64','6.8.0'),false);
});
test('initialize Chinese/spaced path without overwriting user configuration or materials',()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qx 安装 '));
  const payload=path.join(temp,'程序'),data=path.join(temp,'资料');
  fs.mkdirSync(path.join(payload,'config'),{recursive:true});fs.mkdirSync(path.join(payload,'node_modules'));
  fs.mkdirSync(path.join(payload,'workspace-seed/.dsh/skills'),{recursive:true});
  fs.writeFileSync(path.join(payload,'workspace-seed/AGENTS.md'),'seed\n\n## 本机律所知识库\n合成迁移规则。\nContract: new\n');
  const contractFiles=['.dsh/skills/qx-contract-review/SKILL.md','.dsh/skills/qx-contract-review/references/method.md'];
  for(const file of contractFiles){const target=path.join(payload,'workspace-seed',file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,'new default')}
  fs.writeFileSync(path.join(payload,'config/contract-0.2.0-defaults.json'),JSON.stringify({files:Object.fromEntries(contractFiles.map(file=>[file,'0'.repeat(64)])),instructionPrefix:'Contract:',oldInstruction:'Contract: old'}));
  fs.writeFileSync(path.join(payload,'config/portable.json'),JSON.stringify([{path:'@APP@/bridge',workspace:'@DATA@/workspace',insert:[
    {id:'qx-knowledge-ui',name:'@APP@/plugins/knowledge/index.mjs'},
    {id:'qx-knowledge',name:'@deepseek-ai/dsh-mcp-client'},
    {id:'qx-upload-privacy',name:'@APP@/plugins/privacy/index.mjs'},
  ]},{id:'llm-deepseek',config:{retryPolicy:{mode:'normal',maxRetries:5,retryableCodes:['MALFORMED_RESPONSE','STREAM_CLOSED']}}}]));
  fs.writeFileSync(path.join(payload,'config/profile-package.json'),'{}');fs.writeFileSync(path.join(payload,'config/profile-cordis.yml'),'[]');
  try{
    initialize(payload,data);
    const patch=path.join(data,'.local/dsh-home/profiles/web/cordis.patch.yml');
    assert.match(fs.readFileSync(patch,'utf8'),/资料\/workspace/);assert.doesNotMatch(fs.readFileSync(patch,'utf8'),/@APP@|@DATA@/);
    const userSettings='[{"id":"custom-user-settings","config":{"preserve":true}}]';
    fs.writeFileSync(patch,userSettings);fs.writeFileSync(path.join(data,'workspace/AGENTS.md'),'user @APP@ instructions');
    fs.writeFileSync(path.join(data,'workspace/客户.txt'),'synthetic');
    initialize(payload,data);
    assert.equal(fs.readFileSync(patch,'utf8'),userSettings);
    assert.equal(fs.readFileSync(path.join(data,'workspace/AGENTS.md'),'utf8'),'user @APP@ instructions');
    assert.equal(fs.readFileSync(path.join(data,'workspace/客户.txt'),'utf8'),'synthetic');
  }finally{fs.rmSync(temp,{recursive:true,force:true})}
});
test('a cached installation replaces only the shipped internet-first law instruction once',t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qx-public-law-upgrade-'));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const payload=path.join(temp,'payload'),data=path.join(temp,'data'),profile=path.join(data,'.local/dsh-home/profiles/web');
  const seed=fs.readFileSync(path.join(__dirname,'../workspace-seed/AGENTS.md'),'utf8');
  const current=seed.split(/\r?\n/).find(line=>line.startsWith('- 法条、司法解释优先用本机法库'));
  assert.ok(current);
  const previous='- 法条、司法解释、案例等法律资料优先用 `legal_search`（法律资料检索），自动主备切换并本机存档'+current.slice(current.indexOf('；用 `legal_search_read`'));
  const modified=previous+' 律师自定。',sample=['~~~',previous,'~~~'].join('\r\n');
  const installed=path.join(data,'workspace/AGENTS.md'),text=['# 我的工作区',modified,previous,sample,'保留结尾。',''].join('\r\n');
  for(const dir of ['config','workspace-seed','node_modules'])fs.mkdirSync(path.join(payload,dir),{recursive:true});
  fs.mkdirSync(profile,{recursive:true});fs.mkdirSync(path.dirname(installed),{recursive:true});
  fs.symlinkSync(path.join(payload,'node_modules'),path.join(profile,'node_modules'),'junction');
  for(const [key,value] of Object.entries({'package.json':'{}','cordis.yml':'[]','cordis.patch.yml':'[]'}))fs.writeFileSync(path.join(profile,key),value);
  fs.writeFileSync(path.join(payload,'config/profile-package.json'),'{}');fs.writeFileSync(path.join(payload,'config/profile-cordis.yml'),'[]');
  fs.writeFileSync(path.join(payload,'config/initialization.json'),JSON.stringify({schema:1,id:'a'.repeat(64)}));
  fs.writeFileSync(path.join(data,'.local/initialized-payload.json'),JSON.stringify({schema:2,id:'a'.repeat(64),data,payload}));
  fs.writeFileSync(path.join(payload,'workspace-seed/AGENTS.md'),seed);fs.writeFileSync(installed,text);
  initialize(payload,data);
  assert.equal(fs.readFileSync(installed,'utf8'),['# 我的工作区',modified,current,sample,'保留结尾。',''].join('\r\n'));
  const marker=JSON.parse(fs.readFileSync(path.join(data,'.local/migrations/public-law-instruction-v1.json'),'utf8'));
  assert.equal(fs.readFileSync(path.join(marker.backupDirectory,'AGENTS.md'),'utf8'),text);
  fs.writeFileSync(installed,modified);
  assert.equal(initialize(payload,data).status,'unchanged');assert.equal(fs.readFileSync(installed,'utf8'),modified);
});

test('missing runtime does not count as running',async()=>assert.equal(await readRuntime(path.join(os.tmpdir(),'qx-missing-runtime')),null));

test('workspace upgrade retains old session cwd, explicit workspaces and a single recoverable registry',t=>{
  const {migrateInstalledWorkspace}=require('./installed-migrations.cjs');
  const data=fs.mkdtempSync(path.join(os.tmpdir(),'qx-workspace-'));t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
  const home=path.join(data,'.local/dsh-home'),registry=path.join(home,'storages/workspace.json'),patch=path.join(home,'profiles/web/cordis.patch.yml');
  fs.mkdirSync(path.dirname(registry),{recursive:true});fs.mkdirSync(path.dirname(patch),{recursive:true});
  const chosen=path.join(data,'律师指定的资料路径');
  fs.writeFileSync(patch,JSON.stringify([{id:'qx-desktop-session',config:{workspace:chosen}}]));
  const old={path:path.join(data,'Documents/deepseek-harness/default-workspace'),title:'default-workspace',sessionIds:['old'],createdAt:'2026-01-01',updatedAt:'2026-01-02'};
  const explicit={...old,path:path.join(data,'自选工作区'),title:'我的工作区',sessionIds:['custom']};
  const record={unit:{name:'workspace',version:2},global:{initialized:true,workspaceIds:['user','native'],defaultWorkspaceId:'native',archivedSessionIds:[],pinnedSessionIds:['old']},tables:{workspaces:{native:old,user:explicit}}};
  function reset(value){const text=JSON.stringify(value);fs.writeFileSync(registry,text);return text;}
  const original=reset(record);migrateInstalledWorkspace(data);
  const nextText=fs.readFileSync(registry,'utf8'),next=JSON.parse(nextText),id=next.global.defaultWorkspaceId;
  assert.deepEqual(next.tables.workspaces.user,explicit);assert.deepEqual(next.tables.workspaces.native,old);
  assert.deepEqual(next.global.workspaceIds,['user',id,'native']);assert.deepEqual(next.global.pinnedSessionIds,['old']);
  assert.equal(next.tables.workspaces[id].path,fs.realpathSync(chosen));
  const backups=fs.readdirSync(path.join(data,'.local/migrations'));assert.equal(backups.length,1);
  assert.equal(fs.readFileSync(path.join(data,'.local/migrations',backups[0]),'utf8'),original);
  migrateInstalledWorkspace(data);assert.equal(fs.readFileSync(registry,'utf8'),nextText);
  for(const alter of [r=>{r.global.defaultWorkspaceId='user'},r=>{delete r.tables.workspaces.native},r=>{r.global.pendingMutation={operation:'create',workspaceId:'native'}},r=>{r.tables.workspaces.native.title='律师自定义名称'},r=>{r.unit.version=3}]){
    const r=structuredClone(record);alter(r);const before=reset(r);migrateInstalledWorkspace(data);assert.equal(fs.readFileSync(registry,'utf8'),before);
  }
  const existing=structuredClone(record);existing.tables.workspaces.user.path=chosen;reset(existing);migrateInstalledWorkspace(data);
  const reused=JSON.parse(fs.readFileSync(registry));assert.equal(reused.global.defaultWorkspaceId,'user');assert.deepEqual(reused.tables,existing.tables);
});

test('settings and installer refuse an uncontrolled live backend instead of reporting a completed restart',async()=>{
  const data=fs.mkdtempSync(path.join(os.tmpdir(),'qx-orphan-test-'));
  try{
    fs.mkdirSync(path.join(data,'.local'));
    // An old incomplete record cannot prove this live PID belongs to another app.
    fs.writeFileSync(path.join(data,'.local/runtime.json'),JSON.stringify({hostPid:process.pid,launcherPid:-1}));
    await assert.rejects(async()=>stopInstalledHost(data),/Background control unavailable/);
    const stopped=require('node:child_process').spawnSync(process.execPath,[path.join(__dirname,'stop-installed.cjs')],{
      env:{...process.env,QX_INSTALL_DATA:data},windowsHide:true,encoding:'utf8'});
    assert.equal(stopped.status,1,'standalone installer must also refuse an uncontrolled live backend');
  }finally{fs.rmSync(data,{recursive:true,force:true})}
});
