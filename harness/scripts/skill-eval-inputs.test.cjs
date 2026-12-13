const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const sha=value=>createHash('sha256').update(value).digest('hex');
const names=[...require('../config/practice-skill-additions.json').skills,'qx-contract-review'];
const seed='workspace-seed/.dsh/skills/';

test('the development and packaged skill manifests retain the same historical and target hashes',()=>{
  const source=require('../config/skill-quality-upgrades.json'),payload=require('../packaging/payload-config/skill-quality-upgrades.json');
  const files=new Map(source.files.map(row=>[row.path,row]));
  for(const row of payload.files){
    assert.deepEqual(files.get(row.path),row,row.path);
    assert.equal(sha(read('workspace-seed/'+row.path)),row.sha256,row.path);
  }
  assert.equal(files.size,payload.files.length);
});

test('development practice skills, their default methods and workspace instructions agree with the installed seed',()=>{
  for(const name of names){
    const skill=name+'/SKILL.md',method=name+'/references/method.md';
    assert.equal(sha(read('config/skills/'+skill)),sha(read(seed+skill)),name);
    if(fs.existsSync(path.join(root,seed,method)))assert.equal(sha(read('config/skills/'+method)),sha(read(seed+method)),method);
  }
  assert.equal(sha(read('config/workspace-AGENTS.md').replaceAll('\r\n','\n')),sha(read('workspace-seed/AGENTS.md').replaceAll('\r\n','\n')));
});

test('practice and instruction-only runs identify the exact seeded inputs including method files',()=>{
  const {evaluationInputs}=require('./skill-eval-inputs.cjs');
  for(const skill of names)for(const phase of ['baseline','practice']){
    const result=evaluationInputs(root,{}, {skill},phase);
    const agents='workspace-seed/AGENTS.md',body=seed+skill+'/SKILL.md',method=seed+skill+'/references/method.md';
    const parts=[body];
    if(fs.existsSync(path.join(root,method)))parts.push(method);
    assert.equal(result.instructions,read(agents));
    assert.equal(result.skillText,parts.map(read).join(phase==='practice'?'\n':'\n\n'));
    assert.deepEqual(result.inputFiles,Object.fromEntries([agents,...parts].map(file=>[file,sha(read(file))])));
  }
});

test('candidate overrides and named references are explicit, while defaults never consult custom workspaces',t=>{
  const {evaluationInputs}=require('./skill-eval-inputs.cjs');
  const base=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'qx-skill-input-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const put=(file,content)=>{const p=path.join(base,file);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,content);};
  const scenario={skill:'example',references:['config/skills/example/references/extra.md']};
  const campaign={candidateRoot:path.join(base,'.local/candidate')};
  put('workspace-seed/AGENTS.md','seed instructions');
  put('config/workspace-AGENTS.md','obsolete instructions');
  put('config/skills/example/SKILL.md','obsolete');
  put('workspace/.dsh/skills/example/SKILL.md','custom');
  put('workspace-seed/legal-library/workbench/source-verification.md','seed source');
  put('workspace/legal-library/workbench/source-verification.md','private source');
  put(seed+'example/SKILL.md','seed source-verification.md');
  put(seed+'example/references/extra.md','seed reference');
  put('.local/candidate/example/SKILL.md','candidate');
  put('.local/candidate/example/references/extra.md','candidate reference');
  const current=evaluationInputs(base,{},scenario,'baseline');
  assert.equal(current.instructions,'seed instructions');
  assert.equal(current.skillText,'seed source-verification.md\n\nseed source\n\nseed reference');
  const selected=evaluationInputs(base,campaign,scenario,'baseline');
  assert.equal(selected.skillText,'candidate\n\ncandidate reference');
  assert.equal(selected.inputFiles['.local/candidate/example/SKILL.md'],sha('candidate'));
  assert.equal(evaluationInputs(base,campaign,{skill:'example'},'practice').skillText,'candidate');
  put(seed+'replaced/SKILL.md','former');
  const lifecycle=new Map([['replaced',{action:'merge',replacement:'example'}]]);
  const routed=evaluationInputs(base,campaign,{skill:'replaced'},'repair-check',{lifecycle});
  assert.equal(routed.inputFiles[seed+'replaced/SKILL.md'],sha('former'));
  assert.equal(routed.inputFiles['.local/candidate/example/SKILL.md'],sha('candidate'));
  assert.ok(routed.skillText.endsWith('candidate'));
  put(seed+'disabled/SKILL.md','---\ndisable-model-invocation: true\n---\ninternal');
  assert.throws(()=>evaluationInputs(base,{}, {skill:'disabled'},'repair-check'),/Disabled Skill/);
  assert.deepEqual(evaluationInputs(base,campaign,{...scenario,controlNoSkill:true},'baseline').inputFiles,
    {'workspace-seed/AGENTS.md':sha('seed instructions')});
  assert.throws(()=>evaluationInputs(base,{}, {skill:'../invalid'},'practice'),/Invalid skill/);
  assert.throws(()=>evaluationInputs(base,{}, {...scenario,references:['config/skills/example/references/../private.md']},'baseline'),/Reference/);
  fs.unlinkSync(path.join(base,seed,'example/SKILL.md'));
  assert.throws(()=>evaluationInputs(base,{},scenario,'baseline'),/ENOENT/);
});
