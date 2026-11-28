const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{createHash}=require('node:crypto');
const {migrateInstalledSkillQuality}=require('./installed-migrations.cjs');
const sha=s=>createHash('sha256').update(s).digest('hex');
test('candidate route repairs preserve recorded defaults and match current files',t=>{
 const project=path.resolve(__dirname,'..');
 if(!fs.existsSync(path.join(project,'docs/checks/candidate-install/routes-changes.json'))){t.skip('Local recorded route evidence unavailable');return;}
 const changes=JSON.parse(fs.readFileSync(path.join(project,'docs/checks/candidate-install/routes-changes.json'),'utf8')).changes;
 const spec=JSON.parse(fs.readFileSync(path.join(project,'config/skill-quality-upgrades.json'),'utf8'));
 for(const change of changes.filter(r=>r.path.startsWith('workspace/'))){
  const row=spec.files.find(r=>r.path===change.path.slice('workspace/'.length));assert.ok(row,change.path);
  assert.ok(row.previousSha256.includes(change.beforeSha256),change.path);
  if(row.sha256!==change.afterSha256)assert.ok(row.previousSha256.includes(change.afterSha256),change.path+' intermediate candidate');
  assert.equal(sha(fs.readFileSync(path.join(project,change.path))),row.sha256);
 }
});
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'qx-skill-quality-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const data=path.join(root,'data'),payload=path.join(root,'payload'),relative='.dsh/skills/example/SKILL.md';
 const file=path.join(data,'workspace',relative),seed=path.join(payload,'workspace-seed',relative),manifest=path.join(payload,'config/skill-quality-upgrades.json');
 for(const p of [file,seed,manifest,path.join(data,'.local/dsh-home/profiles/web/cordis.patch.yml')])fs.mkdirSync(path.dirname(p),{recursive:true});
 fs.writeFileSync(file,'old');fs.writeFileSync(seed,'new');fs.writeFileSync(path.join(data,'workspace/AGENTS.md'),'# User notes\nKeep this\n');fs.writeFileSync(path.join(data,'.local/dsh-home/profiles/web/cordis.patch.yml'),'[]');
 const resources=['practice-context.md','source-verification.md'].map(name=>({path:'legal-library/workbench/'+name,sha256:sha(name)}));
 for(const resource of resources)for(const dir of [path.join(payload,'workspace-seed'),path.join(data,'workspace')]){const file=path.join(dir,resource.path);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,path.basename(resource.path));}
 const spec={version:'skill-quality-v1',resources,files:[{path:relative,previousSha256:[sha('old'),sha('older')],sha256:sha('new')}]};
 fs.writeFileSync(manifest,JSON.stringify(spec));
 return {data,payload,file,seed,manifest,spec,run:()=>migrateInstalledSkillQuality({data,payload,portableConfig:[],seedInstructions:'# App\n\n## Skill 质量与法源核验\nNew rules\n\n## Skill 调用与停用\nLifecycle rules\n\n## 实务专项替代方法\nPractice rules\n\n## 来源约束交付\nProtected delivery rules\n'})};
}
test('v7 replaces obsolete shipped routing and preserves lawyer-edited chapters on repeated initialization',t=>{
 const f=fixture(t),heading='实务专项替代方法',custom='## 来源约束交付\r\n我的定制流程。';
 const old='## '+heading+'\n五项待验。',next='## '+heading+'\n按据核对。';
 const example=['~~~markdown',old.replaceAll('\n','\r\n'),'~~~','',''].join('\r\n');
 const file=path.join(f.data,'workspace/AGENTS.md');
 const resource=f.spec.resources[0],status='legal-library/workbench/skill-status.md';
 for(const dir of [path.join(f.payload,'workspace-seed'),path.join(f.data,'workspace')])
  fs.writeFileSync(path.join(dir,status),'status');
 f.spec.resources.push({...resource,path:status,sha256:sha('status')});
 Object.assign(f.spec,{version:'skill-quality-v7',previousInstructionSections:{
   [heading]:sha(old),'来源约束交付':sha('## 来源约束交付\n旧版默认')}});
 fs.writeFileSync(f.manifest,JSON.stringify(f.spec));
 fs.writeFileSync(file,example+old.replaceAll('\n','\r\n')+'\r\n\r\n'+custom+'\r\n');
 const options={...f,portableConfig:[],seedInstructions:next+'\n\n## 来源约束交付\n新默认\n\n## 五项实务专项\n新路由\n'};
 migrateInstalledSkillQuality(options);
 const result=fs.readFileSync(file,'utf8');
 assert.equal(result,example+next.replaceAll('\n','\r\n')+'\r\n\r\n'+custom+'\r\n\r\n## 五项实务专项\r\n新路由\r\n');
 migrateInstalledSkillQuality(options);assert.equal(fs.readFileSync(file,'utf8'),result);
});

test('known default updates with backup; custom instructions survive; restart is idempotent',t=>{
 const f=fixture(t),first=f.run();assert.equal(fs.readFileSync(f.file,'utf8'),'new');assert.equal(fs.readFileSync(path.join(first.backupDirectory,'.dsh__skills__example__SKILL.md'),'utf8'),'old');
 const notes=fs.readFileSync(path.join(f.data,'workspace/AGENTS.md'),'utf8');assert.match(notes,/Keep this/);assert.match(notes,/New rules/);assert.equal(f.run().status,'already-applied');
});

test('r7 combines deployed P, S and earlier instructions while preserving lawyer text and fenced examples',t=>{
 const headings=['实务专项替代方法','来源约束交付','已验证程序与材料关联','已验证救济文稿与跨文件候选'];
 const chapter=(heading,label)=>'## '+heading+'\n'+label+' '+heading;
 const oldLine='- 默认案件记录指引',newLine='- 默认案件记录指引（保留修订视图）';
 const previous=Object.fromEntries(headings.map(name=>[name,sha(chapter(name,'既有默认'))]));
 const sections=(count,current)=>headings.slice(0,count).map(h=>chapter(h,current?'新默认':'既有默认'));
 const finalHeading='## 五项实务专项\n五项入口';
 const format=blocks=>blocks.join('\n\n').replaceAll('\n','\r\n')+'\r\n';
 const example=['~~~~markdown',oldLine,'~~~',chapter(headings[0],'既有默认'),'~~~~'].join('\n');
 for(const [version,revision,fromS] of [[6,6,false],[7,5,true],[3,1,false]]){
   const f=fixture(t),installed=path.join(f.data,'workspace/AGENTS.md'),seed=path.join(f.payload,'workspace-seed/AGENTS.md');
   const status='legal-library/workbench/skill-status.md';
   for(const base of [path.join(f.payload,'workspace-seed'),path.join(f.data,'workspace')])fs.writeFileSync(path.join(base,status),'status');
   f.spec.resources.push({path:status,sha256:sha('status')});
   const stock=sections(4,fromS),target=sections(4,true),custom=chapter(headings[1],'律师改写');
   stock[1]=custom;target[1]=custom;
   const original=format([example,revision===6?newLine:oldLine,...stock,...(fromS?[finalHeading]:[])]);
   fs.writeFileSync(installed,original);
   const oldSeed=format([revision===6?newLine:oldLine,...sections(4,fromS),...(fromS?[finalHeading]:[])]);
   const apply=text=>migrateInstalledSkillQuality({...f,portableConfig:[],seedInstructions:text});
   Object.assign(f.spec,{version:'skill-quality-v'+version,fileRevision:revision});
   fs.writeFileSync(f.manifest,JSON.stringify(f.spec));fs.writeFileSync(seed,oldSeed);
   assert.equal(apply(oldSeed).status,'applied');
   const finalSeed=format([newLine,...sections(4,true),finalHeading]);
   Object.assign(f.spec,{version:'skill-quality-v7',fileRevision:7,previousInstructionSections:previous,
     caseNoteInstruction:{previousSha256:sha(oldLine),sha256:sha(newLine)}});
   fs.writeFileSync(seed,finalSeed);fs.writeFileSync(f.manifest,JSON.stringify(f.spec));
   assert.equal(apply(finalSeed).status,'applied');
   const expected=format([example,newLine,...target,finalHeading]);
   assert.equal(fs.readFileSync(installed,'utf8'),expected,'deployed v'+version+'/r'+revision);
   assert.equal(apply(finalSeed).status,'already-applied');
   assert.equal(fs.readFileSync(installed,'utf8'),expected);
 }
});
test('user edits are preserved, including an existing custom quality section',t=>{
 const f=fixture(t);fs.writeFileSync(f.file,'lawyer custom');const text='# User\n\n## Skill 质量与法源核验\nMy rules\n';fs.writeFileSync(path.join(f.data,'workspace/AGENTS.md'),text);
 assert.deepEqual(f.run().preservedCustom,[f.spec.files[0].path]);assert.equal(fs.readFileSync(f.file,'utf8'),'lawyer custom');assert.equal(fs.readFileSync(path.join(f.data,'workspace/AGENTS.md'),'utf8'),text);
});
test('partial and mismatched packages defer without recording completion, then retry',t=>{
 const f=fixture(t);fs.unlinkSync(f.seed);assert.equal(f.run().status,'deferred');fs.writeFileSync(f.seed,'wrong');assert.equal(f.run().status,'deferred');assert.equal(fs.readFileSync(f.file,'utf8'),'old');fs.writeFileSync(f.seed,'new');assert.equal(f.run().status,'applied');
});
test('manifest cannot name outside or ambiguous paths; deleted user skill is not recreated',t=>{
 const f=fixture(t);f.spec.files[0].path='.dsh/skills/example/../../outside';fs.writeFileSync(f.manifest,JSON.stringify(f.spec));assert.throws(()=>f.run(),/Invalid/);f.spec.files[0].path='.dsh/skills/example/SKILL.md';fs.writeFileSync(f.manifest,JSON.stringify(f.spec));fs.unlinkSync(f.file);assert.deepEqual(f.run().changedFiles,[]);assert.equal(fs.existsSync(f.file),false);
});
test('missing shared reference defers before any Skill or instructions are updated',t=>{
 const f=fixture(t),file=path.join(f.payload,'workspace-seed',f.spec.resources[0].path);fs.unlinkSync(file);assert.equal(f.run().status,'deferred');assert.equal(fs.readFileSync(f.file,'utf8'),'old');assert.doesNotMatch(fs.readFileSync(path.join(f.data,'workspace/AGENTS.md'),'utf8'),/New rules/);
 fs.writeFileSync(file,'practice-context.md');assert.equal(f.run().status,'applied');
});
test('v2 upgrades a known v1 default without being skipped by old completion markers',t=>{
 const f=fixture(t);assert.equal(f.run().status,'applied');
 const resource={path:'legal-library/workbench/skill-status.md',sha256:sha('lifecycle')};
 for(const dir of [path.join(f.payload,'workspace-seed'),path.join(f.data,'workspace')])fs.writeFileSync(path.join(dir,resource.path),'lifecycle');
 f.spec.version='skill-quality-v2';f.spec.resources.push(resource);f.spec.files[0].previousSha256.push(sha('new'));f.spec.files[0].sha256=sha('newer');
 fs.writeFileSync(f.seed,'newer');fs.writeFileSync(f.manifest,JSON.stringify(f.spec));
 const result=f.run();assert.equal(result.status,'applied');assert.equal(fs.readFileSync(f.file,'utf8'),'newer');
 assert.equal(fs.readFileSync(path.join(result.backupDirectory,'.dsh__skills__example__SKILL.md'),'utf8'),'new');
 const notes=fs.readFileSync(path.join(f.data,'workspace/AGENTS.md'),'utf8');assert.match(notes,/Keep this/);assert.match(notes,/Lifecycle rules/);
 assert.equal(f.run().status,'already-applied');
});
test('real manifest upgrades recorded defaults and preserves one lawyer edit',t=>{
 const project=path.resolve(__dirname,'..'),baseline=path.join(project,'docs/checks/skills-quality');
 if(!fs.existsSync(path.join(baseline,'backups/legal-before'))){t.skip('Local recorded baseline evidence unavailable');return;}
 const f=fixture(t),spec=JSON.parse(fs.readFileSync(path.join(project,'config/skill-quality-upgrades.json'),'utf8'));
 assert.ok(spec.files.length>=189);fs.writeFileSync(f.manifest,JSON.stringify(spec));
 for(const row of spec.resources){
  const body=fs.readFileSync(path.join(project,'workspace',row.path));assert.equal(sha(body),row.sha256);
  for(const dir of [path.join(f.payload,'workspace-seed'),path.join(f.data,'workspace')]){const file=path.join(dir,row.path);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,body);}
 }
 for(const row of spec.files){
  const before=[...['before-core','backups/legal-before'].map(dir=>path.join(baseline,dir,'workspace',row.path)),
    path.join(project,'docs/checks/candidate-install/routes-before/workspace',row.path)].find(p=>fs.existsSync(p));assert.ok(before,row.path);
  const old=fs.readFileSync(before),next=fs.readFileSync(path.join(project,'workspace',row.path));assert.ok(row.previousSha256.includes(sha(old)));assert.equal(sha(next),row.sha256);
  for(const [dir,body] of [[path.join(f.data,'workspace'),old],[path.join(f.payload,'workspace-seed'),next]]){const file=path.join(dir,row.path);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,body);}
 }
 const custom=spec.files[0].path;fs.writeFileSync(path.join(f.data,'workspace',custom),'Lawyer customization');const result=f.run();
 assert.equal(result.changedFiles.length,spec.files.length-1);assert.deepEqual(result.preservedCustom,[custom]);assert.equal(fs.readFileSync(path.join(f.data,'workspace',custom),'utf8'),'Lawyer customization');
 for(const relative of result.changedFiles)assert.equal(sha(fs.readFileSync(path.join(f.data,'workspace',relative))),spec.files.find(r=>r.path===relative).sha256);
});

test('v3 updates a v2 default once and adds practice guidance while preserving user sections',t=>{
 const f=fixture(t),resource={path:'legal-library/workbench/skill-status.md',sha256:sha('lifecycle')};
 for(const dir of [path.join(f.payload,'workspace-seed'),path.join(f.data,'workspace')])fs.writeFileSync(path.join(dir,resource.path),'lifecycle');
 f.spec.resources.push(resource);f.spec.version='skill-quality-v2';fs.writeFileSync(f.manifest,JSON.stringify(f.spec));f.run();
 f.spec.version='skill-quality-v3';f.spec.files[0].previousSha256.push(sha('new'));f.spec.files[0].sha256=sha('practice');
 fs.writeFileSync(f.seed,'practice');fs.writeFileSync(f.manifest,JSON.stringify(f.spec));
 const result=f.run();assert.equal(result.status,'applied');assert.equal(fs.readFileSync(f.file,'utf8'),'practice');
 const notes=fs.readFileSync(path.join(f.data,'workspace/AGENTS.md'),'utf8');assert.match(notes,/Keep this/);assert.match(notes,/Lifecycle rules/);assert.match(notes,/Practice rules/);
 assert.equal(fs.readFileSync(path.join(result.backupDirectory,'.dsh__skills__example__SKILL.md'),'utf8'),'new');assert.equal(f.run().status,'already-applied');
});

test('v4 upgrades after v3 and migrates only recognized shared resources',t=>{
 const f=fixture(t),relative='legal-library/workbench/skill-status.md';
 const resource={path:relative,sha256:sha('new status'),previousSha256:[sha('old status')]};
 for(const [dir,body] of [[path.join(f.payload,'workspace-seed'),'new status'],[path.join(f.data,'workspace'),'old status']])fs.writeFileSync(path.join(dir,relative),body);
 f.spec.version='skill-quality-v4';f.spec.resources.push(resource);fs.writeFileSync(f.manifest,JSON.stringify(f.spec));
 fs.mkdirSync(path.join(f.data,'.local/migrations'),{recursive:true});fs.writeFileSync(path.join(f.data,'.local/migrations/skill-quality-v3.json'),'{}');
 const run=()=>migrateInstalledSkillQuality({...f,portableConfig:[],seedInstructions:'## 来源约束交付\nUse protected tools.\n'});
 const result=run();assert.equal(result.status,'applied');assert.equal(fs.readFileSync(f.file,'utf8'),'new');
 assert.equal(fs.readFileSync(path.join(f.data,'workspace',relative),'utf8'),'new status');
 assert.match(fs.readFileSync(path.join(f.data,'workspace/AGENTS.md'),'utf8'),/Keep this[\s\S]*Use protected tools/);
 assert.equal(run().status,'already-applied');
});

test('v4 preserves lawyer-edited status resources',t=>{
 const f=fixture(t),relative='legal-library/workbench/skill-status.md';
 for(const [dir,body] of [[path.join(f.payload,'workspace-seed'),'new status'],[path.join(f.data,'workspace'),'my status']])fs.writeFileSync(path.join(dir,relative),body);
 f.spec.version='skill-quality-v4';f.spec.resources.push({path:relative,sha256:sha('new status'),previousSha256:[sha('old status')]});fs.writeFileSync(f.manifest,JSON.stringify(f.spec));
 const result=migrateInstalledSkillQuality({...f,portableConfig:[],seedInstructions:'## 来源约束交付\nUse protected tools.\n'});
 assert.ok(result.preservedCustom.includes(relative));assert.equal(fs.readFileSync(path.join(f.data,'workspace',relative),'utf8'),'my status');
});

test('updated Skill files migrate after an existing version marker and preserve custom files',t=>{
 const f=fixture(t);
 assert.equal(f.run().status,'applied');
 const custom='.dsh/skills/custom/SKILL.md';
 const customFile=path.join(f.data,'workspace',custom);
 const customSeed=path.join(f.payload,'workspace-seed',custom);
 for(const file of [customFile,customSeed])fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(customFile,'lawyer edits');
 fs.writeFileSync(customSeed,'replacement');
 fs.writeFileSync(f.seed,'revised method');
 f.spec.fileRevision=2;
 f.spec.files[0].previousSha256.push(sha('new'));
 f.spec.files[0].sha256=sha('revised method');
 f.spec.files.push({path:custom,previousSha256:[sha('known default')],sha256:sha('replacement')});
 fs.writeFileSync(f.manifest,JSON.stringify(f.spec));
 const result=f.run();
 assert.deepEqual(result.changedFiles,[f.spec.files[0].path]);
 assert.deepEqual(result.preservedCustom,[custom]);
 assert.equal(fs.readFileSync(f.file,'utf8'),'revised method');
 assert.equal(fs.readFileSync(customFile,'utf8'),'lawyer edits');
 assert.equal(f.run().status,'already-applied');
});

test('both manifests recognize the earlier contract method and match the shipped reference',()=>{
 const root=path.resolve(__dirname,'..');
 const relative='.dsh/skills/qx-contract-review/references/method.md';
 const seed=fs.readFileSync(path.join(root,'workspace-seed',relative));
 assert.deepEqual(seed,fs.readFileSync(path.join(root,'config/skills/qx-contract-review/references/method.md')));
 for(const dir of ['config','packaging/payload-config']){
  const spec=JSON.parse(fs.readFileSync(path.join(root,dir,'skill-quality-upgrades.json'),'utf8'));
  const row=spec.files.find(file=>file.path===relative);
  assert.ok(spec.fileRevision>=5);
  assert.ok(row.previousSha256.includes('dee4a0a421737ddf6e153cbec24bcb0f5c42addc9ec48da1e47cf86efb68ee50'));
  assert.ok(row.previousSha256.includes('3b1de4222f705d96c1554f4b6a140d57e23c0150b7996893e965423501bbdb13'));
  assert.ok(row.previousSha256.includes('de778f9ebbee25cd3e5b5944f0e61d3b76fd3be456ed1c6dcfa4f19aa7bf0698'));
  assert.equal(row.sha256,sha(seed));
 }
});

test('Word revision instructions update the old stock line in place and preserve lawyer edits',t=>{
 const root=path.resolve(__dirname,'..'),getLine=file=>fs.readFileSync(path.join(root,file),'utf8').split(/\r?\n/).find(line=>line.startsWith('- 以 `record_case_note`'));
 const next=getLine('workspace-seed/AGENTS.md'),previous='- 以 `record_case_note` 追加原话、立场、事实线索、时间线、分析、审查意见和待办，必要的原文引用只给路径与逐字原句，位置由工具核对。不要求模型计算字符偏移。用户明确更正时用supersedes关联旧笔记；原话、律师修改和旧成果不覆盖。材料陈述、用户确认、模型推断和法律评价始终区分，不能用模型旧回答证明事实。';
 assert.equal(getLine('config/workspace-AGENTS.md'),next);assert.match(next,/revision_mode/);
 for(const dir of ['config','packaging/payload-config']){
  const release=JSON.parse(fs.readFileSync(path.join(root,dir,'skill-quality-upgrades.json'),'utf8'));
  assert.deepEqual(release.caseNoteInstruction,{previousSha256:sha(previous),sha256:sha(next)});
  for(const isCustom of [false,true]){
   const f=fixture(t),installed=path.join(f.data,'workspace/AGENTS.md'),source=path.join(f.payload,'workspace-seed/AGENTS.md');
   f.run(); // Prior instructions and file migrations have already run.
   const line=isCustom?previous+' 本所另有约定。':previous,original='# 本所说明\r\n'+line+'\r\n保留我的补充。\r\n';
   fs.writeFileSync(installed,original);fs.writeFileSync(source,next+'\n');
   Object.assign(f.spec,{fileRevision:release.fileRevision,caseNoteInstruction:release.caseNoteInstruction});
   fs.writeFileSync(f.manifest,JSON.stringify(f.spec));
   const result=f.run(),expected=isCustom?original:original.replace(previous,next);
   assert.equal(result.status,'applied');assert.equal(fs.readFileSync(installed,'utf8'),expected);
   if(!isCustom)assert.equal(fs.readFileSync(path.join(result.backupDirectory,'AGENTS.md'),'utf8'),original);
   assert.equal(f.run().status,'already-applied');assert.equal(fs.readFileSync(installed,'utf8'),expected);
  }
 }
});

test('hearing ledger instructions upgrade only the previous shipped text',()=>{
 const root=path.resolve(__dirname,'..');
 const previous={
  'SKILL.md':'28672913842c1fa8bc8aa91e107ed32a7eeaad3743e8c326f774557d58fb21b1',
  'references/format.md':'d5bcb21a73677bfa45d64e755310b0a1f54c3ce3b1bceee1178f9c4574952553',
 };
 for(const dir of ['config','packaging/payload-config']){
  const spec=JSON.parse(fs.readFileSync(path.join(root,dir,'skill-quality-upgrades.json'),'utf8'));
  assert.ok(spec.fileRevision>=3);
  for(const [file,old] of Object.entries(previous)){
   const relative='.dsh/skills/judge-background-dossier/'+file;
   const row=spec.files.find(entry=>entry.path===relative);
   assert.ok(row.previousSha256.includes(old));
   assert.equal(row.sha256,sha(fs.readFileSync(path.join(root,'workspace-seed',relative))));
  }
 }
});

test('the shipped Chinese installation guide upgrades while other non-manifest paths remain invalid',t=>{
 const f=fixture(t),guide='.dsh/skills/judge-background-dossier/安装说明.txt';
 const item={path:guide,previousSha256:[sha('旧版')],sha256:sha('新版')};
 for(const [dir,body] of [[path.join(f.data,'workspace'),'旧版'],[path.join(f.payload,'workspace-seed'),'新版']]){
  const file=path.join(dir,guide);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,body);
 }
 f.spec.files.push(item);
 for(const bad of [guide.replace('judge-background-dossier','custom'),guide.replace('安装说明','说明')]){
  item.path=bad;fs.writeFileSync(f.manifest,JSON.stringify(f.spec));assert.throws(()=>f.run(),/Invalid Skill quality upgrade entry/);
 }
 item.path=guide;fs.writeFileSync(f.manifest,JSON.stringify(f.spec));
 assert.ok(f.run().changedFiles.includes(guide));assert.equal(fs.readFileSync(path.join(f.data,'workspace',guide),'utf8'),'新版');
 assert.equal(f.run().status,'already-applied');
});
