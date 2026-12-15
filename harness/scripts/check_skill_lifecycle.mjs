// Exercise the official provider and actual skill-tool boundary; no model requests.
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {openSkillAudit} from './skill-audit-provider.mjs';
import {FileSystemSkillProvider} from '@deepseek-ai/dsh-skill-filesystem';
import {apply} from '@deepseek-ai/dsh-tool-skill';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkSkillRoutes,selfTest as routeParserSelfTest} from './check_skill_routes.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),workspace=join(root,'workspace-seed');
const spec=JSON.parse(await readFile(join(root,'config/skill-lifecycle.json'),'utf8'));
const additions=JSON.parse(await readFile(join(root,'config/practice-skill-additions.json'),'utf8'));
assert.equal(spec.originalBatchCount,91);
assert.equal(spec.skills.length,91+spec.dependencyCount);assert.equal(new Set(spec.skills.map(r=>r.name)).size,spec.skills.length);
const out=process.env.QX_SKILL_AUDIT_DIR?join(process.env.QX_SKILL_AUDIT_DIR,'lifecycle'):join(root,'docs/checks/practice-gaps/release-selection/runtime');
const {provider,skills,close}=openSkillAudit(FileSystemSkillProvider,workspace);
const control=new AbortController();
try{
 const observation=await provider.list({cwd:workspace}),candidates=Array.isArray(observation)?observation:observation.candidates;
 const definitions=[];for(const candidate of candidates)definitions.push(await provider.get(candidate,{cwd:workspace}));
 assert.equal(definitions.length,additions.baselineCount+additions.skills.length+(additions.externalSkills||[]).length);assert.ok(Array.isArray(observation)||observation.complete);
 assert.equal(definitions.length,additions.discoveredCount);
 assert.equal(definitions.filter(r=>r.invocation.modelInvocable).length,additions.automaticallyAvailableCount);
 const byName=new Map(definitions.map(r=>[r.name,r])),hooks=[];let tool;
 for(const name of additions.withheld||[])assert.ok(!byName.has(name),'Withheld Skill discovered: '+name);
 for(const name of [...additions.skills,...(additions.externalSkills||[])]){assert.equal(byName.get(name)?.invocation.modelInvocable,true,name);assert.ok(byName.get(name)?.content.trim());}
 apply({tools:{register:t=>{tool=t;},get:()=>tool},skills,get:()=>undefined,
  workingDirectory:{ensure:async()=>workspace,host:()=>undefined},on:(_,f)=>hooks.push(f)});
 assert.equal(tool.name,'skill');
 const agent={session:{surface:{nodes:[]},seq:0}};
 const exec={signal:control.signal,agent},disabled=spec.skills.filter(r=>r.action==='disable');
 for(const {name,invocation} of definitions)if(invocation.modelInvocable){
   const value=await tool.execute({name},exec);assert.equal(value.name,name);assert.ok(value.content.trim());
 }
 for(const row of disabled){
  const skill=byName.get(row.name);assert.equal(skill.invocation.modelInvocable,false,row.name);assert.equal(skill.invocation.userInvocable,false,row.name);
  await assert.rejects(tool.execute({name:row.name},exec),/not available for model invocation/);
 }
  for(const row of spec.skills.filter(r=>r.action!=='disable')){
  const value=await tool.execute({name:row.name},exec);assert.equal(value.name,row.name);assert.ok(value.content.trim());
  if(row.replacement&&byName.has(row.replacement))assert.equal(byName.get(row.replacement).invocation.modelInvocable,true,row.name+' replacement');
 }
 routeParserSelfTest();
 const routes=await checkSkillRoutes(root);
 assert.equal(routes.violations.length,0,JSON.stringify(routes.violations));
 const rendered=await hooks.at(-1)({agent,signal:control.signal},async()=>({kind:'continue',messages:[]}));
 const catalog=JSON.stringify(rendered.messages);
 for(const row of disabled)assert.ok(!catalog.includes('"'+row.name+'"'),row.name+' leaked into automatic catalog');
 for(const name of additions.withheld||[]){
  assert.ok(!catalog.includes('"'+name+'"'),name+' leaked into automatic catalog');
  await assert.rejects(tool.execute({name},exec));
 }
 for(const {name,invocation} of definitions)assert.equal(catalog.includes('"'+name+'"'),invocation.modelInvocable,name);
  const report={officialProvider:true,officialToolBoundary:true,discovered:definitions.length,practiceSkills:additions.skills,disabled:disabled.map(r=>r.name),
  automaticallyAvailable:definitions.filter(r=>r.invocation.modelInvocable).length,repairedInvocationsVerified:spec.skills.length-disabled.length,
  evidence:'Disabled entries rejected by actual Harness skill execute and absent from actual rendered catalog; active replacements load.',routes};
 await mkdir(out,{recursive:true});await writeFile(join(out,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
}finally{control.abort();await close();}
