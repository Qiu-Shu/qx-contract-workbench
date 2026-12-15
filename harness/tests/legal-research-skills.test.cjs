const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash}=require('node:crypto');
const {pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'..');
const methods=['authority-check','case-comparison','issue-memo','lecture-source-pack'];
const names=methods.map(name=>'qx-'+name);
const dossier='judge-background-dossier';
const specialties=['qx-litigation-drafting','qx-employment-review','qx-corporate-records','qx-compliance-work','qx-ip-register'];
const sha=value=>createHash('sha256').update(value).digest('hex');
const json=file=>JSON.parse(fs.readFileSync(path.join(root,file),'utf8'));
const upstreamLegalRevision='59f37f1c8851b8277e24f7a45f4e773bee97bab9';
const activeLegalSkill=name=>fs.readFileSync(path.join(root,'workspace-seed/.dsh/skills',name,'SKILL.md'),'utf8');

test('mainland investigations route to the local workflows and keep US interviews conditional',()=>{
  const body=activeLegalSkill('legal-zh-employment-internal-investigation');
  assert.match(body,/中国大陆[\s\S]{0,160}legal-zh-employment-investigation-open/);
  assert.match(body,/美国事项[\s\S]{0,100}负责律师[\s\S]{0,100}Weingarten/);
  assert.doesNotMatch(body,/If either flag fires, research the applicable rules/);
  assert.ok(body.includes(upstreamLegalRevision+'/employment-legal/skills/internal-investigation/SKILL.md'));
  assert.match(body,/^user-invocable: false$/m);
});

test('mainland copyright notices distinguish both procedures and protect evidence-only drafts',()=>{
  const body=activeLegalSkill('legal-zh-ip-takedown');
  for(const term of ['第二十四条','列举','正常使用','合法权益','第六条','第四十三条','声明到达权利人','十五日','已经投诉或者起诉','第十六、十七条','待签署人核实','未发送'])assert.ok(body.includes(term),term);
  assert.ok(body.includes(upstreamLegalRevision+'/ip-legal/skills/takedown/SKILL.md'));
  assert.match(body,/仅有假设规则时按其明示要求/);
});
function temporary(t){
  const base=fs.realpathSync(os.tmpdir()),folder=fs.mkdtempSync(path.join(base,'qx-research-skills-'));
  t.after(()=>{assert.equal(path.dirname(path.resolve(folder)),base);fs.rmSync(folder,{recursive:true,force:true});});
  return folder;
}
async function discover(workspace,t,skillDir=path.join(workspace,'.dsh/skills')){
  const {FileSystemSkillProvider}=await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-skill-filesystem')).href);
  const empty=path.join(temporary(t),'empty'),control=new AbortController(),warnings=[];
  const provider=new FileSystemSkillProvider({inject(){},get:()=>undefined,logger:{warn:value=>warnings.push(value)}},
    {signal:control.signal,invalidate(){}},{watch:false,dshHome:empty,agentsHome:empty,bundledSkillDir:empty,customSkillDirs:[skillDir]});
  t.after(async()=>{control.abort();await provider.dispose();});
  const found=await provider.list({cwd:workspace}),candidates=Array.isArray(found)?found:found.candidates;
  const definitions=[];for(const candidate of candidates)definitions.push(await provider.get(candidate,{cwd:workspace}));
  assert.deepEqual(warnings,[]);return definitions;
}

test('the Harness provider discovers and invokes the research, dossier, practice, writing and design skills',async t=>{
  const definitions=await discover(path.join(root,'workspace-seed'),t),byName=new Map(definitions.map(x=>[x.name,x]));
  const totals=json('config/practice-skill-additions.json');assert.equal(definitions.length,totals.discoveredCount);
  assert.equal(definitions.filter(x=>x.invocation.modelInvocable).length,totals.automaticallyAvailableCount);
  const {apply}=await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-tool-skill')).href);let tool;
  const hooks=[];
  apply({get:()=>undefined,tools:{register:value=>{tool=value;},get:()=>tool},skills:{list:async()=>definitions,get:async name=>byName.get(name),snapshot:async()=>({skills:definitions,complete:true})},workingDirectory:{host:()=>undefined,ensure:async()=>path.join(root,'workspace-seed')},on:(_,hook)=>hooks.push(hook)});
  const internal='legal-zh-employment-internal-investigation';
  const updated=[internal,'legal-zh-ip-takedown','humanizer','impeccable','design-taste-frontend'];
  for(const name of [...names,dossier,...specialties,...updated]){assert.ok(byName.has(name),'missing '+name);assert.equal(byName.get(name).invocation.modelInvocable,true);
    assert.equal(byName.get(name).invocation.userInvocable,name!==internal);
    const loaded=await tool.execute({name},{signal:new AbortController().signal});assert.equal(loaded.name,name);
    if(updated.includes(name))assert.equal(loaded.content,activeLegalSkill(name).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/,'').trim(),name);}
  assert.equal(definitions.filter(x=>!x.invocation.modelInvocable).length,36,'legacy disabled methods remain disabled');
  const agent={session:{surface:{nodes:[]},seq:0}};
  const rendered=await hooks.at(-1)({agent,signal:new AbortController().signal},async()=>({kind:'continue',messages:[]}));
  for(const name of [dossier,...updated])assert.ok(JSON.stringify(rendered.messages).includes(name),name);
});

test('judge dossier exposes its Chinese label and matching workspace resources',()=>{
  assert.equal(json('config/skill-labels.zh-CN.json').labels[dossier],'法官背调与开庭提纲');
  assert.ok(json('config/practice-skill-additions.json').skills.includes(dossier));
  const config=path.join(root,'config/skills',dossier),seed=path.join(root,'workspace-seed/.dsh/skills',dossier);
  const files=['SKILL.md','安装说明.txt','references/channels.md','references/format.md','references/verify.md','templates/blank_outline.json',
    'templates/法官背调与开庭提纲模板.docx','templates/参考范本-通用背调提纲.docx','examples/example.json'];
  for(const file of files){
    assert.deepEqual(fs.readFileSync(path.join(seed,file)),fs.readFileSync(path.join(config,file)),file);
  }
  assert.ok(!fs.existsSync(path.join(seed,'scripts')));
});

test('research adapters retain pinned originals, Apache license, local links and real tool names',()=>{
  const manifest=json('sources/legal-research-cn.json'),labels=json('config/skill-labels.zh-CN.json').labels;
  assert.equal(manifest.commit,'59f37f1c8851b8277e24f7a45f4e773bee97bab9');assert.equal(manifest.license,'Apache-2.0');
  const tools=new Set(json('plugins/lazy-mcp/catalogs/qx_legal.json').tools.map(x=>'mcp__qx_legal__'+x.name));
  for(const row of manifest.files){const bytes=fs.readFileSync(path.join(root,'workspace-seed',row.path));assert.equal(sha(bytes),row.sha256);
    assert.equal(createHash('sha1').update(Buffer.concat([Buffer.from('blob '+bytes.length+'\0'),bytes])).digest('hex'),row.gitBlobSha);}
  assert.match(fs.readFileSync(path.join(root,'workspace-seed',manifest.licensePath),'utf8'),/Apache License[\s\S]*Version 2\.0/);
  const common=fs.readFileSync(path.join(root,'workspace-seed/legal-library/workbench/legal-research.md'),'utf8');
  for(const name of names){
    const relative='.dsh/skills/'+name+'/SKILL.md',body=fs.readFileSync(path.join(root,'workspace-seed',relative),'utf8');
    assert.equal(body,fs.readFileSync(path.join(root,'config/skills',name,'SKILL.md'),'utf8'));assert.ok(labels[name]);
    for(const match of (body+'\n'+common).matchAll(/mcp__qx_legal__[a-z_]+/g))assert.ok(tools.has(match[0]),match[0]);
    for(const match of body.matchAll(/\]\(((?:legal-library|\.dsh)\/[^)]+)\)/g))assert.ok(fs.existsSync(path.join(root,'workspace-seed',match[1])),match[1]);
    assert.match(body,/已修改|适配/);assert.match(body,/CSlawyer/);
  }
  for(const field of ['original','title','issuer','article','caseNo','factDate','researchDate','region','version','effect','applicability','evidence','unresolved'])assert.match(common,new RegExp('`'+field+'`'));
  for(const state of ['已核验','部分核验','未核验','不适用'])assert.ok(common.includes(state));
  assert.match(common,/matched[\s\S]*法律/);assert.match(common,/未知[\s\S]*否定/);
  assert.match(common,/legal_search_read/);assert.match(common,/web_fetch/);
  const additions=json('config/practice-skill-additions.json');for(const name of names)assert.ok(additions.skills.includes(name));
  const catalog=json('workspace-seed/legal-library/skill-catalog.json');assert.deepEqual(catalog.research_adapters.map(x=>x.name),names);
});

test('normal installed initialization adds research methods without replacing custom or disabled methods',async t=>{
  const folder=temporary(t),payload=path.join(folder,'payload'),data=path.join(folder,'data');
  const write=(base,file,text)=>{const target=path.join(base,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,text);};
  for(const name of names){const relative='.dsh/skills/'+name+'/SKILL.md';write(path.join(payload,'workspace-seed'),relative,fs.readFileSync(path.join(root,'workspace-seed',relative)));}
  const dossierDir=path.join('.dsh','skills',dossier);
  for(const name of ['legal-research.md'])write(path.join(payload,'workspace-seed'),'legal-library/workbench/'+name,fs.readFileSync(path.join(root,'workspace-seed/legal-library/workbench',name)));
  const custom='---\nname: qx-authority-check\ndescription: 律师自定义\ndisable-model-invocation: true\nuser-invocable: false\n---\n保留人工规则。\n';
  write(path.join(data,'workspace'),'.dsh/skills/qx-authority-check/SKILL.md',custom);
  write(path.join(data,'workspace'),'.dsh/skills/my-method/SKILL.md','---\nname: my-method\ndescription: 自有方法\n---\n人工内容\n');
  write(path.join(payload,'workspace-seed'),'AGENTS.md','## 本机律所知识库\n合成规则\nContract: new\n');
  const contractFiles=['.dsh/skills/qx-contract-review/SKILL.md','.dsh/skills/qx-contract-review/references/method.md'];
  for(const file of contractFiles)write(path.join(payload,'workspace-seed'),file,file.endsWith('SKILL.md')?'---\nname: qx-contract-review\ndescription: 合成合同方法\n---\n合成内容\n':'合成参考');
  write(payload,'config/contract-0.2.0-defaults.json',JSON.stringify({files:Object.fromEntries(contractFiles.map(file=>[file,'0'.repeat(64)])),instructionPrefix:'Contract:',oldInstruction:'Contract: old'}));
  const preset=json('packaging/payload-config/portable.json').flatMap(p=>p.insert||[]).find(entry=>entry.id==='preset-qunxing');
  const provider=preset.config.plugins.find(entry=>entry.id==='skill-filesystem');
  write(payload,'config/portable.json',JSON.stringify([{insert:[{id:'qx-knowledge-ui',name:'@APP@/plugins/knowledge/index.mjs'},{id:'qx-knowledge',name:'@deepseek-ai/dsh-mcp-client'},{id:'qx-upload-privacy',name:'@APP@/plugins/privacy/index.mjs'},provider]},{id:'llm-deepseek',config:{retryPolicy:{mode:'normal',maxRetries:5,retryableCodes:['MALFORMED_RESPONSE','STREAM_CLOSED']}}}]));
  write(payload,'config/profile-package.json','{}');write(payload,'config/profile-cordis.yml','[]');fs.mkdirSync(path.join(payload,'node_modules'));
  const {initialize}=require('../desktop/installed-runtime.cjs');
  const fingerprint=letter=>write(payload,'config/initialization.json',JSON.stringify({schema:1,id:letter.repeat(64)}));
  fingerprint('a');
  assert.equal(initialize(payload,data).status,'initialized');
  assert.equal(initialize(payload,data).status,'unchanged');
  assert.ok(!fs.existsSync(path.join(data,'workspace',dossierDir)));
  fs.cpSync(path.join(root,'workspace-seed',dossierDir),path.join(payload,'workspace-seed',dossierDir),{recursive:true});
  for(const name of specialties){
    const relative=path.join('.dsh','skills',name);
    fs.cpSync(path.join(root,'workspace-seed',relative),path.join(payload,'workspace-seed',relative),{recursive:true});
  }
  fingerprint('b');
  assert.equal(initialize(payload,data).status,'initialized');
  const definitions=await discover(path.join(data,'workspace'),t),byName=new Map(definitions.map(x=>[x.name,x]));
  assert.equal(fs.readFileSync(path.join(data,'workspace/.dsh/skills/qx-authority-check/SKILL.md'),'utf8'),custom);
  assert.equal(byName.get('qx-authority-check').invocation.modelInvocable,false);assert.equal(byName.get('qx-authority-check').invocation.userInvocable,false);
  assert.match(byName.get('my-method').content,/人工内容/);
  for(const name of names.slice(1))assert.equal(byName.get(name).invocation.modelInvocable,true);
  assert.equal(byName.get(dossier).invocation.modelInvocable,true);
  for(const name of specialties)assert.equal(byName.get(name).invocation.modelInvocable,true);
  const otherWorkspace=path.join(folder,'other-workspace');fs.mkdirSync(otherWorkspace);
  const installed=JSON.parse(fs.readFileSync(path.join(data,'.local/dsh-home/profiles/web/cordis.patch.yml'),'utf8'));
  const configured=installed.flatMap(p=>p.insert||[]).find(entry=>entry.id==='skill-filesystem').config.customSkillDirs[0];
  const configuredSkills=new Set((await discover(otherWorkspace,t,configured)).map(skill=>skill.name));
  for(const name of [dossier,...specialties])assert.ok(configuredSkills.has(name),name);
  const customRule=custom.replace('qx-authority-check',dossier),userFile=path.join(data,'workspace',dossierDir,'SKILL.md');
  fs.writeFileSync(userFile,customRule);
  const specialistFile=path.join(data,'workspace/.dsh/skills',specialties[0],'SKILL.md');
  const specialistCustom=custom.replace('qx-authority-check',specialties[0]);
  fs.writeFileSync(specialistFile,specialistCustom);
  fingerprint('c');
  assert.equal(initialize(payload,data).status,'initialized');
  assert.equal(fs.readFileSync(userFile,'utf8'),customRule);
  assert.equal(fs.readFileSync(specialistFile,'utf8'),specialistCustom);
  const customized=(await discover(otherWorkspace,t,configured)).find(skill=>skill.name===specialties[0]);
  assert.equal(customized.invocation.modelInvocable,false);
});
