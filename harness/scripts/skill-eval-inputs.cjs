// Shared by both evaluators. This step reads instructions only, before any model call.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');

function evaluationInputs(root,{candidateRoot},scenario,phase,{lifecycle,read}={}){
  const inputFiles={},practice=phase==='practice',repair=phase.startsWith('repair-');
  const capture=relative=>{
    if(!path.resolve(root,relative).startsWith(root+path.sep))throw Error('Outside project');
    const text=read?read(relative):fs.readFileSync(path.join(root,relative),'utf8');
    inputFiles[relative]=createHash('sha256').update(text).digest('hex');
    return text;
  };
  const seed='workspace-seed/.dsh/skills/';
  const candidate=candidateRoot&&path.relative(root,candidateRoot).replaceAll('\\','/');
  const select=file=>candidate&&fs.existsSync(path.join(root,candidate,file))?candidate+'/'+file:seed+file;
  const seen=new Set();
  function skillInput(name){
    if(typeof name!=='string'||!/^[a-z0-9-]+$/.test(name))throw Error('Invalid skill name');
    if(seen.has(name)||seen.size>3)throw Error('Cyclic or oversized Skill route');
    seen.add(name);
    const entry=select(name+'/SKILL.md'),method=path.posix.join(path.posix.dirname(entry),'references/method.md');
    let text=capture(entry);
    if(repair&&/^disable-model-invocation:\s*true\s*$/m.test(text))throw Error('Disabled Skill must be tested at the runtime boundary, not sent to a paid model: '+name);
    if(fs.existsSync(path.join(root,method)))text+=(practice?'\n':'\n\n')+capture(method);
    if(practice)return text;
    for(const resource of ['practice-context.md','source-verification.md']){
      if(text.includes(resource))text+='\n\n'+capture('workspace-seed/legal-library/workbench/'+resource);
    }
    const route=lifecycle?.get(name);
    if(repair&&route&&['merge','replace'].includes(route.action)&&typeof route.replacement==='string'&&/^[a-z0-9-]+$/.test(route.replacement)){
      text+='\n\n所路由工作台技能：\n'+skillInput(route.replacement);
    }
    return text;
  }
  const instructions=capture('workspace-seed/AGENTS.md');
  let skillText=scenario.controlNoSkill?'本轮未加载专项Skill。':skillInput(scenario.skill);
  if(scenario.references&&!practice){
    if(!Array.isArray(scenario.references)||scenario.references.length>3)throw Error('Invalid scenario references');
    for(const reference of scenario.references){
      // Existing scenarios name the authoring path. Resolve only its relative name.
      if(typeof reference!=='string'||!reference.startsWith('config/skills/'+scenario.skill+'/references/')||reference.includes('..')||reference.includes('\\'))throw Error('Reference must belong to this Skill');
      if(!scenario.controlNoSkill)skillText+='\n\n'+capture(select(reference.slice('config/skills/'.length)));
    }
  }
  return {instructions,skillText,inputFiles};
}

module.exports={evaluationInputs};
