import {Context} from '@deepseek-ai/cordis';
import {SkillRegistry} from '@deepseek-ai/dsh-skill';
import {join} from 'node:path';

// Use the same explicit root as a clean install, independent of the caller's home and Git root.
export function openSkillAudit(Provider,workspace){
  const ctx=new Context(),skills=new SkillRegistry(ctx);
  let provider;
  const unregister=skills.registerProvider(control=>{
    provider=new Provider(ctx,control,{watch:false,includeDefaultRoots:false,customSkillDirs:[join(workspace,'.dsh/skills')]});
    return provider;
  });
  return {skills,provider,async close(){await unregister();await provider.dispose();}};
}
