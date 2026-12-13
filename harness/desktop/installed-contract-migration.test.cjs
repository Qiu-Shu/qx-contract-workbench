const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash}=require('node:crypto');
const {migrateInstalledContract}=require('./installed-migrations.cjs');
const files=['.dsh/skills/qx-contract-review/SKILL.md','.dsh/skills/qx-contract-review/references/method.md'];
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qx-contract-upgrade-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const data=path.join(root,'data'),payload=path.join(root,'app');
  const write=(file,text)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text)};
  const hashes={};
  for(const file of files){write(path.join(data,'workspace',file),'old default');write(path.join(payload,'workspace-seed',file),'new default');hashes[file]=createHash('sha256').update('old default').digest('hex')}
  write(path.join(data,'workspace/AGENTS.md'),'My personal rule.\r\nContract: old default\r\nKeep this too.\r\n');
  write(path.join(payload,'workspace-seed/AGENTS.md'),'Contract: comments and opinion\n');
  write(path.join(payload,'config/contract-0.2.0-defaults.json'),JSON.stringify({files:hashes,instructionPrefix:'Contract:',oldInstruction:'Contract: old default'}));
  write(path.join(data,'workspace/matter.txt'),'client material');
  return {data,payload,run:()=>migrateInstalledContract({data,payload})};
}
test('upgrade replaces released defaults, updates only the known instruction and keeps exact backups',t=>{
  const f=fixture(t),result=f.run();
  for(const file of files){assert.equal(fs.readFileSync(path.join(f.data,'workspace',file),'utf8'),'new default');assert.equal(fs.readFileSync(path.join(result.backupDirectory,file.replaceAll('/','__')),'utf8'),'old default')}
  assert.equal(fs.readFileSync(path.join(f.data,'workspace/AGENTS.md'),'utf8'),'My personal rule.\r\nContract: comments and opinion\r\nKeep this too.\r\n');
  assert.equal(fs.readFileSync(path.join(f.data,'workspace/matter.txt'),'utf8'),'client material');
  assert.equal(f.run().status,'already-applied');
});
test('custom contract skill and edited instruction survive while untouched reference updates',t=>{
  const f=fixture(t);fs.writeFileSync(path.join(f.data,'workspace',files[0]),'My custom skill');fs.writeFileSync(path.join(f.data,'workspace/AGENTS.md'),'Contract: my custom choice\n');
  const result=f.run();assert.equal(fs.readFileSync(path.join(f.data,'workspace',files[0]),'utf8'),'My custom skill');
  assert.equal(fs.readFileSync(path.join(f.data,'workspace/AGENTS.md'),'utf8'),'Contract: my custom choice\n');
  assert.equal(fs.readFileSync(path.join(f.data,'workspace',files[1]),'utf8'),'new default');assert.ok(result.preservedCustom.includes(files[0]));
});
test('interrupted replacement has no success marker and safely resumes from backed-up defaults',t=>{
  const f=fixture(t),rename=fs.renameSync;let calls=0;
  fs.renameSync=(a,b)=>{if(b===path.join(f.data,'workspace',files[1])&&++calls===1)throw Error('simulated replace failure');return rename(a,b)};
  try{assert.throws(f.run,/simulated/)}finally{fs.renameSync=rename}
  assert.equal(fs.existsSync(path.join(f.data,'.local/migrations/contract-delivery-v1.json')),false);
  assert.equal(f.run().status,'applied');assert.equal(fs.readFileSync(path.join(f.data,'workspace',files[1]),'utf8'),'new default');
});
test('auto drafting ships to new workspaces and adds its workflow once to upgraded user instructions',t=>{
  const {migrateInstalledTemplateDrafting}=require('./installed-migrations.cjs');
  const f=fixture(t),root=path.resolve(__dirname,'..');
  const seed=fs.readFileSync(path.join(root,'workspace-seed/AGENTS.md'),'utf8');
  const heading='## 按办事目标自动起草 Word';
  const section=text=>text.replaceAll('\r\n','\n').split(heading)[1].split('\n## ')[0].trim();
  assert.equal(section(seed),section(fs.readFileSync(path.join(root,'config/workspace-AGENTS.md'),'utf8')));
  for(const needle of ['list_document_templates(task=','current_case_id','read_case_material','defer_formalities=true','deferrable_fields','present'])assert.ok(section(seed).includes(needle),needle);
  const current=path.join(f.data,'workspace/AGENTS.md'),custom='我的律师自定规则。\r\n';
  fs.writeFileSync(current,custom);
  const cfg=path.join(f.data,'.local/dsh-home/profiles/web/cordis.patch.yml');
  fs.mkdirSync(path.dirname(cfg),{recursive:true});fs.writeFileSync(cfg,'[]');
  const run=text=>migrateInstalledTemplateDrafting({data:f.data,payload:f.payload,portableConfig:[],seedInstructions:text});
  assert.equal(run('# older package').status,'deferred');
  assert.equal(run(seed).status,'applied');
  const installed=fs.readFileSync(current,'utf8');
  assert.ok(installed.startsWith(custom));assert.equal(section(installed),section(seed));
  assert.equal(run(seed).status,'already-applied');
  assert.equal(fs.readFileSync(current,'utf8').split(heading).length,2);
});

test('fresh and upgraded sessions load the saved-opinion rule, keeping edited rules and disabled skills',async t=>{
  const {initialize}=require('./installed-runtime.cjs');
  const {loadBaselineInstructions}=await import('@deepseek-ai/dsh-agent-instructions');
  const root=path.resolve(__dirname,'..'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'qx-opinion-upgrade-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const payload=path.join(temp,'payload'),write=(file,data)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,data);};
  const stage=(from,to=from)=>write(path.join(payload,to),fs.readFileSync(path.join(root,from)));
  for(const file of ['portable.json','contract-0.2.0-defaults.json','skill-quality-upgrades.json'])stage('packaging/payload-config/'+file,'config/'+file);
  stage('plugins/lazy-mcp/index.mjs');
  stage('workspace-seed/AGENTS.md');
  const spec=require('../packaging/payload-config/skill-quality-upgrades.json');
  for(const row of spec.resources)stage('workspace-seed/'+row.path);
  const methods=require('../config/practice-skill-additions.json').skills.map(name=>'.dsh/skills/'+name+'/SKILL.md');
  for(const file of [...methods,...files])stage('workspace-seed/'+file);
  write(path.join(payload,'config/profile-package.json'),'{}');
  write(path.join(payload,'config/profile-cordis.yml'),'[]');
  write(path.join(payload,'config/initialization.json'),JSON.stringify({schema:1,id:'a'.repeat(64)}));
  fs.mkdirSync(path.join(payload,'node_modules'));
  const old='用户要修改原合同Word时，先 qx_materials.inspect_word_document 获取段落编号和版本，再 write_review_word 默认以 comments 生成批注版，正文保留，理由和建议文本写入批注；仅用户明确要求修订正文时传 tracked_changes。正式意见书用 write_contract_opinion 生成清楚分节、四列风险表的HTML和Word；逐项说明未应用的修改。代拟新文书按“按办事目标自动起草 Word”办理。诉状、证据目录的未知事实沿用待补提示，不填示例金额和页码。';
  const legacy='用户要修改原合同Word时，先 qx_materials.inspect_word_document 获取段落编号和版本，再 write_review_word 默认以 comments 生成批注版，正文保留，理由和建议文本写入批注；仅用户明确要求修订正文时传 tracked_changes。正式意见书用 write_contract_opinion 生成清楚分节、四列风险表的HTML和Word；逐项说明未应用的修改。诉状/证据目录可用 list_document_templates 和 generate_document_from_template；未知事实保留待补，不填示例金额和页码。';
  const draft='回答以清晰的自然语言展示，不强制 JSON，不因缺少非必要字段而丢弃已生成内容。事实、引文、金额及材料位置须有依据；未知处明确写待确认。输出文件用 write_word_draft 生成，并用 present 展示真实文件，不只给一个虚构下载地址。不覆盖原件。';
  const knowledge='- 涉及律所内部范本、既有经验或用户要求参考本所资料时，优先调用 mcp__qx_knowledge__search_knowledge，用简短关键词，必要时分多次查找。不知道有哪些资料时先 list_knowledge。当前为本机全文检索，不宣称已启用向量或语义检索。';
  const disabled='---\nname: qx-source-registers\ndescription: 本所专用\ndisable-model-invocation: true\n---\n本所的台账方法。';
  const target='.dsh/skills/qx-source-registers/SKILL.md';
  const rules=fs.readFileSync(path.join(payload,'workspace-seed/AGENTS.md'),'utf8').split(/\r?\n/);
  const stock=rules.filter(line=>line.startsWith('回答以清晰的自然语言展示')||line.startsWith('- 内置样板随安装包提供'));
  assert.equal(stock.length,2);
  const noteRule=rules.find(line=>line.startsWith('- 以 `record_case_note`'));
  for(const mode of ['fresh','legacy','legacy-custom','stock','custom']){
    const previous=mode.startsWith('legacy')?legacy:old,custom=mode.endsWith('custom');
    const data=path.join(temp,mode),cwd=path.join(data,'workspace'),instructions=path.join(cwd,'AGENTS.md');
    if(mode!=='fresh'){
      write(path.join(data,'.local/migrations/contract-delivery-v1.json'),JSON.stringify({version:'contract-delivery-v1'}));
      if(mode.startsWith('legacy'))write(path.join(data,'.local/migrations/skill-quality-v7-files-7.json'),'{}');
      if(mode==='stock')write(path.join(data,'.local/migrations/skill-quality-v7-files-13.json'),'{}');
      const templates=mode.startsWith('legacy')?[draft,knowledge]:stock;
      const lines=[previous,...templates].map(line=>custom?line+' 另有约定。':line);
      write(instructions,['保留我的约定。',noteRule,...lines,''].join('\r\n'));
      write(path.join(cwd,target),disabled);
    }
    assert.equal(initialize(payload,data).status,'initialized');
    const home=path.join(temp,'empty');
    const loaded=await loadBaselineInstructions({cwd,projectRoot:cwd,dshHome:home,agentsHome:home,maxBytes:65536});
    assert.ok(loaded.text.includes(custom?previous+' 另有约定。':'write_contract_opinion(filename, note_id, content_sha256)'),mode);
    for(const line of mode==='legacy-custom'?[draft,knowledge]:stock)assert.ok(loaded.text.includes(line+(custom?' 另有约定。':'')),mode);
    if(mode!=='fresh')assert.ok(loaded.text.includes('保留我的约定。'));
    if(mode!=='fresh'){
      const marker=path.join(data,'.local/migrations',spec.version+'-files-'+spec.fileRevision+'.json');
      const receipt=JSON.parse(fs.readFileSync(marker,'utf8'));
      assert.equal(receipt.preservedCustom.includes('AGENTS.md'),custom,mode);
      if(!custom){
        assert.ok(!loaded.text.includes(previous));
        assert.ok(fs.readFileSync(path.join(receipt.backupDirectory,'AGENTS.md'),'utf8').includes(previous+'\r\n'));
      }
    }
    const before=fs.statSync(instructions).mtimeMs;
    assert.equal(initialize(payload,data).status,'unchanged');
    assert.equal(fs.statSync(instructions).mtimeMs,before);
    for(const file of [...methods,...files]){
      const expected=mode!=='fresh'&&file===target?disabled:fs.readFileSync(path.join(payload,'workspace-seed',file),'utf8');
      assert.equal(fs.readFileSync(path.join(cwd,file),'utf8'),expected,file);
    }
  }
});
