import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {migrateInstalledSkillRoots}=require('../desktop/installed-migrations.cjs');

test('adding the built-in skill root retains effective custom roots from earlier patch entries',()=>{
  const data=fs.mkdtempSync(path.join(os.tmpdir(),'qx-audit-skills-'));
  const file=path.join(data,'.local/dsh-home/profiles/web/cordis.patch.yml'),custom=path.join(data,'custom-skills');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,JSON.stringify([{id:'skill-filesystem',config:{customSkillDirs:[custom]}},{id:'skill-filesystem',disabled:true}]));
  migrateInstalledSkillRoots({data,portableConfig:[{id:'skill-filesystem',config:{customSkillDirs:['builtin-template']}}]});
  const rows=JSON.parse(fs.readFileSync(file,'utf8')),effective=Object.assign({},...rows.filter(r=>r.id==='skill-filesystem').map(r=>r.config||{}));
  const roots=effective.customSkillDirs.map(value=>path.resolve(value));
  assert.ok(roots.includes(path.resolve(custom)),'effective custom roots must survive a later partial entry');
  assert.ok(roots.includes(path.resolve(data,'workspace/.dsh/skills')));
  assert.equal(rows.at(-1).disabled,true);
});
test('upgrade disables discovery outside explicitly configured skill folders, including existing defaults',async t=>{
  const data=fs.mkdtempSync(path.join(os.tmpdir(),'qx-skill-boundary-'));
  t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
  const portableConfig=require('../packaging/payload-config/portable.json');
  const file=path.join(data,'.local/dsh-home/profiles/web/cordis.patch.yml'),custom=path.join(data,'selected');
  const builtin=path.join(data,'workspace/.dsh/skills'),otherHome=path.join(data,'.agents');
  for(const [dir,name] of [[custom,'custom-synthetic'],[builtin,'builtin-synthetic'],[path.join(otherHome,'skills'),'external-synthetic']]){
    const folder=path.join(dir,name);fs.mkdirSync(folder,{recursive:true});
    fs.writeFileSync(path.join(folder,'SKILL.md'),'---\nname: '+name+'\ndescription: test\n---\nexample');
  }
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,JSON.stringify([{id:'skill-filesystem',config:{customSkillDirs:[custom,builtin],includeDefaultRoots:true}}]));
  const options={data,portableConfig};migrateInstalledSkillRoots(options);
  const config=JSON.parse(fs.readFileSync(file,'utf8'))[0].config;
  assert.equal(config.includeDefaultRoots,false);assert.deepEqual(config.customSkillDirs,[custom,builtin]);
  assert.equal(migrateInstalledSkillRoots(options).status,'unchanged');
  const {Context}=await import('@deepseek-ai/cordis');
  const {FileSystemSkillProvider}=await import('@deepseek-ai/dsh-skill-filesystem');
  const control=new AbortController(),provider=new FileSystemSkillProvider(new Context(),{signal:control.signal,invalidate(){}},
    {...config,agentsHome:otherHome,dshHome:path.join(data,'.dsh'),watch:false});
  try{const result=await provider.list({cwd:data});
    assert.deepEqual((result.candidates??result).map(c=>c.name).sort(),['builtin-synthetic','custom-synthetic']);
  }finally{control.abort();await provider.dispose();}
});
test('all release skill checks use the isolated seed, including the official invocation boundary',t=>{
  const out=fs.mkdtempSync(path.join(os.tmpdir(),'qx-checked-skills-'));
  t.after(()=>fs.rmSync(out,{recursive:true,force:true}));
  const {execFileSync}=require('node:child_process'),env={...process.env,QX_SKILL_AUDIT_DIR:out};
  const check=(file,...args)=>JSON.parse(execFileSync(process.execPath,['scripts/'+file+'.mjs',...args],{env,encoding:'utf8'}));
  const expected=require('../config/practice-skill-additions.json');
  const result=check('audit_skills','--out',path.join(out,'audit')).workspaces[0];
  assert.equal(result.discovered,expected.discoveredCount);assert.equal(result.loaded,result.discovered);
  assert.equal(result.issueCount,0);assert.equal(result.modelInvocable,expected.automaticallyAvailableCount);
  assert.equal(check('check_legal_skills').catalogCount,result.loaded);
  const lifecycle=check('check_skill_lifecycle');
  assert.equal(lifecycle.automaticallyAvailable,result.modelInvocable);
  assert.equal(lifecycle.disabled.length+result.modelInvocable,result.discovered);
  assert.deepEqual(lifecycle.routes.violations,[]);
});
