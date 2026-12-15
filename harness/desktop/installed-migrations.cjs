const fs=require('node:fs');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {createRequire}=require('node:module');
const {isDeepStrictEqual}=require('node:util');

const HEADING='本机律所知识库';

function bundledYaml(payload){
  if(!payload)throw new Error('Existing YAML configuration requires the bundled YAML parser.');
  return createRequire(fs.realpathSync(path.join(payload,'node_modules/@deepseek-ai/dsh/package.json')))('js-yaml');
}

function migrationYaml(yaml){
  // Match Harness's entry-list dialect; retain expressions as data, never evaluate them.
  const expression=new yaml.Type('tag:yaml.org,2002:js',{kind:'scalar',resolve:value=>typeof value==='string',
    construct:value=>({__jsExpr:value}),predicate:value=>value&&typeof value==='object'&&typeof value.__jsExpr==='string',
    represent:value=>value.__jsExpr});
  const schema=yaml.JSON_SCHEMA.extend(expression);
  return {load:text=>yaml.load(text,{schema}),dump:(value,options)=>yaml.dump(value,{...options,schema})};
}

// Only infer old roots from known bundled plugin paths, never from a user folder.
function relocateInstalledPaths({data,payload,template,yaml,previousData}){
  const profile=path.join(data,'.local/dsh-home/profiles/web'),patch=path.join(profile,'cordis.patch.yml');
  const modules=path.join(profile,'node_modules'),target=path.join(payload,'node_modules');
  const normalize=value=>value.replaceAll('\\','/').replace(/\/$/,'');
  const currentRoot=normalize(path.resolve(payload)),currentData=normalize(path.resolve(data)),roots=new Set(),dataRoots=new Set();
  if(typeof previousData==='string'&&path.isAbsolute(previousData)&&normalize(previousData).toLowerCase()!==currentData.toLowerCase())dataRoots.add(normalize(previousData));
  const asPath=value=>value.startsWith('file:')?require('node:url').fileURLToPath(value):value;
  const inferData=(value,wanted)=>{
    if(typeof value==='string'&&typeof wanted==='string'&&wanted.startsWith('@DATA@/.local/')){
      const suffix=wanted.slice(6);let normalized;try{normalized=normalize(asPath(value))}catch{return}
      if(normalized.toLowerCase().endsWith(suffix.toLowerCase())){
        const root=normalized.slice(0,-suffix.length);
        if(path.isAbsolute(root)&&root.toLowerCase()!==currentData.toLowerCase())dataRoots.add(root);
      }
    }else if(value&&wanted&&typeof value==='object'&&typeof wanted==='object'){
      for(const key of Object.keys(wanted))inferData(value[key],wanted[key]);
    }
  };
  let original,config,json=true;
  if(fs.existsSync(patch)){
    assertNoLinks(path.resolve(data),path.resolve(patch));original=fs.readFileSync(patch,'utf8');
    try{config=JSON.parse(original.replace(/^\uFEFF/,''));}
    catch{json=false;yaml=migrationYaml(yaml||bundledYaml(payload));config=yaml.load(original);}
    if(!Array.isArray(config))throw Error('Installed configuration must be a patch array.');
    const active=new Set(),seen=new Set();
    const validate=node=>{if(!node||typeof node!=='object'||seen.has(node))return;if(active.has(node))throw Error('Cyclic installed configuration is not supported.');active.add(node);for(const value of Object.values(node))validate(value);active.delete(node);seen.add(node)};
    validate(config);
    const desired=findIds(template);
    const discover=node=>{
      if(!node||typeof node!=='object')return;
      if(typeof node.__jsExpr==='string')return;
      if(desired.has(node.id))inferData(node,desired.get(node.id));
      const name=desired.get(node.id)?.name;
      if(typeof name==='string'&&name.startsWith('@APP@/')&&typeof node.name==='string'){
        let value=normalize(node.name);
        if(value.startsWith('file:')){try{value=normalize(require('node:url').fileURLToPath(value));}catch{return;}}
        const suffix=name.slice(5);
        if(value.toLowerCase().endsWith(suffix.toLowerCase())){
          const root=value.slice(0,-suffix.length);
          if(path.isAbsolute(root)&&root.toLowerCase()!==currentRoot.toLowerCase())roots.add(root);
        }
      }
      for(const child of Object.values(node))discover(child);
    };
    discover(config);
  }
  const mappings=[...roots].map(root=>({root,next:currentRoot})).concat([...dataRoots].map(root=>({root,next:currentData}))).sort((a,b)=>b.root.length-a.root.length);
  const replace=value=>{
    if(typeof value==='string'){
      const uri=value.startsWith('file:');let normalized=value;
      if(uri){try{normalized=require('node:url').fileURLToPath(value);}catch{return value;}}
      normalized=normalize(normalized);
      for(const {root,next} of mappings)if(normalized.toLowerCase()===root.toLowerCase()||normalized.toLowerCase().startsWith(root.toLowerCase()+'/')){
        const changed=next+normalized.slice(root.length);
        if(!uri)return changed;
        const oldUrl=new URL(value),nextUrl=require('node:url').pathToFileURL(changed);nextUrl.search=oldUrl.search;nextUrl.hash=oldUrl.hash;return nextUrl.href;
      }
      return value;
    }
    if(Array.isArray(value))return value.map(replace);
    if(value&&typeof value==='object')return typeof value.__jsExpr==='string'?value:Object.fromEntries(Object.entries(value).map(([key,child])=>[key,replace(child)]));
    return value;
  };
  const changes=[];
  if(mappings.length){
    const next=replace(config);
    const instructions=path.join(data,'workspace/AGENTS.md');
    if(fs.existsSync(instructions)){
      assertNoLinks(path.resolve(data),path.resolve(instructions));
      const prior=fs.readFileSync(instructions,'utf8');let updated=prior;
      const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
      const pattern=new RegExp('(?:'+mappings.map(({root})=>root.split('/').map(escape).join('[/\\\\]')).join('|')+')(?=$|[\\\\/\\s\'"`])','gi');
      updated=prior.replace(pattern,matched=>{
        const mapping=mappings.find(({root})=>root.toLowerCase()===matched.replaceAll('\\','/').toLowerCase());
        return matched.includes('\\')?mapping.next.replaceAll('/','\\'):mapping.next;
      });
      if(updated!==prior)changes.push({file:instructions,original:prior,contents:updated});
    }
    if(config!==undefined)changes.push({file:patch,original,contents:json?JSON.stringify(next,null,2)+'\n':yaml.dump(next,{noRefs:true,lineWidth:-1})});
  }
  // lstat sees a broken junction; existsSync does not. Never delete its target.
  let link;
  try{link=fs.lstatSync(modules);}catch(error){if(error.code!=='ENOENT')throw error;}
  const linked=link?.isSymbolicLink()?fs.readlinkSync(modules):null;
  const replaceLink=!link||(linked&&normalize(path.resolve(profile,linked)).toLowerCase()!==normalize(path.resolve(target)).toLowerCase());
  let pending,unlinked=false,backup;const written=[];
  try{
    if(replaceLink){
      assertNoLinks(path.resolve(data),path.resolve(profile));
      if(!fs.statSync(target).isDirectory())throw Error('Bundled dependencies are missing.');
      fs.mkdirSync(profile,{recursive:true});pending=path.join(profile,'.node_modules.'+randomUUID()+'.tmp');
      fs.symlinkSync(target,pending,'junction');
    }
    if(changes.length){
      backup=path.join(data,'.local/migrations','relocation-'+randomUUID());
      assertNoLinks(path.resolve(data),path.resolve(backup));fs.mkdirSync(backup,{recursive:true});
      for(const change of changes)fs.writeFileSync(path.join(backup,path.basename(change.file)),change.original,{mode:0o600});
      for(const change of changes)if(fs.readFileSync(change.file,'utf8')!==change.original)throw Error('Configuration changed during relocation; original backups preserved.');
      for(const change of changes){
        assertNoLinks(path.resolve(data),path.resolve(change.file));
        if(fs.readFileSync(change.file,'utf8')!==change.original)throw Error('Configuration changed during relocation; retry after closing other editors.');
        atomicWrite(change.file,change.contents);written.push(change);
      }
    }
    if(pending){
      if(linked){if(!fs.lstatSync(modules).isSymbolicLink()||fs.readlinkSync(modules)!==linked)throw Error('Dependency link changed during relocation.');fs.unlinkSync(modules);unlinked=true;}
      fs.renameSync(pending,modules);pending=null;unlinked=false;
    }
  }catch(error){
    const failures=[];
    for(const change of written.reverse())try{if(fs.readFileSync(change.file,'utf8')===change.contents)atomicWrite(change.file,change.original);else failures.push(change.file)}catch{failures.push(change.file)}
    if(unlinked)try{fs.symlinkSync(linked,modules,'junction')}catch{failures.push(modules)}
    if(failures.length)error.message+=' Some changes could not be rolled back; originals remain in '+backup;
    throw error;
  }finally{if(pending)try{fs.unlinkSync(pending)}catch(error){if(error.code!=='ENOENT')throw error}}
  return {relocated:mappings.length>0};
}
function migrateInstalledLazyTools({data,payload,portableConfig,yaml}){
  const plugin=path.join(payload,'plugins/lazy-mcp/index.mjs');
  if(!fs.existsSync(plugin))return {status:'deferred'};
  const patch=path.join(data,'.local/dsh-home/profiles/web/cordis.patch.yml');
  if(!fs.existsSync(patch))return {status:'deferred'};
  assertNoLinks(path.resolve(data),path.resolve(patch));
  const original=fs.readFileSync(patch,'utf8');let current,json=true;
  try{current=JSON.parse(original.replace(/^\uFEFF/,''));}catch{json=false;yaml=migrationYaml(yaml||bundledYaml(payload));current=yaml.load(original);}
  if(!Array.isArray(current))throw Error('Installed configuration must be a patch array.');
  const canonical=value=>typeof value==='string'&&(path.isAbsolute(value)||path.win32.isAbsolute(value))?value.replaceAll('\\','/').toLowerCase():value;
  const defaults=findIds(portableConfig),allowed=new Set(['qx-materials','qx-bb-browser','qx-scrapling','qx-windows','qx-agent-desktop','qx-legal','qx-knowledge','qx-case-memory']);
  const nodes=[];const visit=value=>{if(!value||typeof value!=='object')return;if(value.id)nodes.push(value);for(const child of Object.values(value))visit(child)};visit(current);
  let changed=false;
  for(const id of allowed){
    const desired=defaults.get(id),same=nodes.filter(n=>n.id===id);
    if(!desired||canonical(desired.name)!==canonical(plugin)||!same.length)continue;
    const cfg=Object.assign({},...same.map(n=>n.config||{}));
    const selected=same.filter(n=>n.name).at(-1);
    if(selected?.name!=='@deepseek-ai/dsh-mcp-client'||cfg.transport!=='stdio'||cfg.serverName!==desired.config?.serverName||
      canonical(cfg.command)!==canonical(desired.config.command)||!isDeepStrictEqual((cfg.args||[]).map(canonical),(desired.config.args||[]).map(canonical)))continue;
    if(!/^[a-zA-Z0-9_-]+$/.test(cfg.serverName)||!fs.existsSync(path.join(payload,'plugins/lazy-mcp/catalogs',cfg.serverName+'.json')))continue;
    for(const node of same)if(node.name==='@deepseek-ai/dsh-mcp-client'){node.name=desired.name;changed=true;}
  }
  if(!changed)return {status:'unchanged'};
  const backupDirectory=path.join(data,'.local/migrations','lazy-tools-v1-'+randomUUID());
  assertNoLinks(path.resolve(data),path.resolve(backupDirectory));fs.mkdirSync(backupDirectory,{recursive:true});
  fs.writeFileSync(path.join(backupDirectory,'cordis.patch.yml'),original,{mode:0o600});
  if(fs.readFileSync(patch,'utf8')!==original)throw Error('Configuration changed during migration. Retry after configuration edits finish.');
  atomicWrite(patch,json?JSON.stringify(current,null,2)+'\n':yaml.dump(current,{noRefs:true,lineWidth:-1}));
  return {status:'applied',backupDirectory};
}

function findIds(value,found=new Map(),seen=new Set()){
  if(!value||typeof value!=='object'||seen.has(value))return found;
  seen.add(value);
  if(typeof value.id==='string')found.set(value.id,value);
  for(const item of Object.values(value))findIds(item,found,seen);
  return found;
}
function providerConfig(value,id){
  let merged={};const seen=new Set();
  const visit=node=>{
    if(!node||typeof node!=='object'||seen.has(node))return;
    seen.add(node);
    if(node.id===id&&node.config&&typeof node.config==='object'){
      const policy=node.config.retryPolicy;
      const combinedPolicy=policy&&typeof policy==='object'?{...merged.retryPolicy,...policy}:policy;
      merged={...merged,...node.config};
      if(policy!==undefined)merged.retryPolicy=combinedPolicy;
      return;
    }
    for(const child of Object.values(node))visit(child);
  };
  visit(value);return merged;
}
function* instructionLines(text){
  let fence=null;
  for(const match of text.matchAll(/[^\n]*\n|[^\n]+$/g)){
    const line=match[0].replace(/\r?\n$/,'');
    const code=line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
    if(code){if(!fence)fence=code[1];else if(code[1][0]===fence[0]&&code[1].length>=fence.length&&!code[2].trim())fence=null;continue;}
    if(!fence)yield {line,index:match.index};
  }
}
function knowledgeSection(text,sectionHeading=HEADING){
  let start=-1,end=text.length;
  for(const {line,index} of instructionLines(text)){
    const heading=line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if(!heading)continue;
    if(start>=0&&heading[1].length<=2){end=index;break;}
    if(heading[1]==='##'&&heading[2]===sectionHeading)start=index;
  }
  if(start<0)return null;
  const original=text.slice(start,end).trimEnd();
  return {start,end:start+original.length,text:original.replaceAll('\r\n','\n'),newline:original.match(/\r?\n/)?.[0]};
}
function assertNoLinks(root,target){
  const relative=path.relative(root,target);
  if(relative.startsWith('..')||path.isAbsolute(relative))throw new Error('Migration path is outside the application data directory.');
  let current=root;
  for(const part of relative.split(path.sep)){
    current=path.join(current,part);
    try{if(fs.lstatSync(current).isSymbolicLink())throw new Error('Migration refuses a linked configuration or backup path.');}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
}
// Run before DSH opens its workspace registry. A move creates a distinct default
// when historical sessions refer to the old cwd; those sessions keep their IDs and paths.
function migrateInstalledWorkspace(data,previousData,payload){
  const registry=path.join(data,'.local/dsh-home/storages/workspace.json');
  if(!fs.existsSync(registry))return;
  assertNoLinks(data,registry);
  const original=fs.readFileSync(registry,'utf8'),record=JSON.parse(original);
  const state=record.global,rows=record.tables?.workspaces,id=state?.defaultWorkspaceId;
  if(record.unit?.name!=='workspace'||record.unit.version!==2||state?.initialized!==true||
     state.pendingMutation||!Array.isArray(state.workspaceIds)||!state.workspaceIds.includes(id))return;
  const current=rows?.[id];
  if(!current||typeof current.path!=='string'||!path.isAbsolute(current.path)||!Array.isArray(current.sessionIds))return;
  const legacy=current.title==='default-workspace'&&path.basename(current.path)==='default-workspace'&&path.basename(path.dirname(current.path))==='deepseek-harness';
  const moved=typeof previousData==='string'&&path.isAbsolute(previousData)&&current.title==='workspace'&&path.relative(path.join(previousData,'workspace'),current.path)==='';
  if(!legacy&&!moved)return;
  let legal=path.join(data,'workspace');
  const patch=path.join(data,'.local/dsh-home/profiles/web/cordis.patch.yml');
  if(fs.existsSync(patch)){
    const text=fs.readFileSync(patch,'utf8');let settings;
    try{settings=JSON.parse(text);}catch{settings=migrationYaml(bundledYaml(payload)).load(text);}
    const explicit=providerConfig(settings,'qx-desktop-session').workspace;
    if(explicit!==undefined){
      if(typeof explicit!=='string'||!path.isAbsolute(explicit))return;
      legal=explicit;
    }
  }
  fs.mkdirSync(legal,{recursive:true});
  const target=fs.realpathSync(legal);
  if(path.relative(target,current.path)==='')return;
  const existing=state.workspaceIds.find(candidate=>typeof rows[candidate]?.path==='string'&&path.relative(rows[candidate].path,target)==='');
  const now=new Date().toISOString();
  if(existing){
    state.defaultWorkspaceId=existing;
  }else if(current.sessionIds.length){
    const replacement=randomUUID();
    rows[replacement]={path:target,title:path.basename(legal),sessionIds:[],createdAt:now,updatedAt:now};
    state.workspaceIds.splice(state.workspaceIds.indexOf(id),0,replacement);
    state.defaultWorkspaceId=replacement;
  }else{
    Object.assign(current,{path:target,title:path.basename(legal),updatedAt:now});
  }
  const backup=path.join(data,'.local/migrations','legal-workspace-'+createHash('sha256').update(original).digest('hex').slice(0,16)+'.json');
  assertNoLinks(data,backup);
  fs.mkdirSync(path.dirname(backup),{recursive:true});
  if(!fs.existsSync(backup))atomicWrite(backup,original);
  if(fs.readFileSync(registry,'utf8')!==original)throw Error('Workspace registry changed during initialization.');
  atomicWrite(registry,JSON.stringify(record,null,2)+'\n');
}
function atomicWrite(file,contents){
  const temporary=path.join(path.dirname(file),`.${path.basename(file)}.${randomUUID()}.tmp`);
  let descriptor;
  try{
    descriptor=fs.openSync(temporary,'wx',0o600);
    fs.writeFileSync(descriptor,contents);fs.fsyncSync(descriptor);fs.closeSync(descriptor);descriptor=undefined;
    fs.renameSync(temporary,file);
  }finally{
    if(descriptor!==undefined)fs.closeSync(descriptor);
    try{fs.unlinkSync(temporary);}catch(error){if(error.code!=='ENOENT')throw error;}
  }
}

// Call after initial seeding, before launching dsh. Never inspect case files or history.
function migrateInstalled({data,portableConfig,seedInstructions,payload,yaml},{version,ids,withInstructions=false,providerOverride=false,sectionHeading=HEADING,renameBrand=false,previousSections={}}){
  data=path.resolve(data);
  const migrationRoot=path.join(data,'.local/migrations');
  const marker=path.join(migrationRoot,`${version}.json`);
  const patch=path.join(data,'.local/dsh-home/profiles/web/cordis.patch.yml');
  const instructions=path.join(data,'workspace/AGENTS.md');
  for(const target of [marker,patch,...(withInstructions||renameBrand?[instructions]:[])])assertNoLinks(data,target);
  if(fs.existsSync(marker)){
    if(JSON.parse(fs.readFileSync(marker,'utf8')).version!==version)throw new Error('Invalid installed migration marker.');
    return {status:'already-applied',changedFiles:[]};
  }
  const desired=findIds(portableConfig);
  for(const id of ids)if(!desired.has(id)||(providerOverride?!Array.isArray(desired.get(id).config?.retryPolicy?.retryableCodes):typeof desired.get(id).name!=='string'))throw new Error(`Portable configuration is missing ${id}.`);
  const section=withInstructions?knowledgeSection(seedInstructions||'',sectionHeading):null;
  if(withInstructions&&!section)throw new Error('Portable instructions are missing the knowledge section.');
  const originalConfig=fs.readFileSync(patch,'utf8');
  const originalInstructions=withInstructions||renameBrand?fs.readFileSync(instructions,'utf8'):null;
  let current,json=true;
  try{current=JSON.parse(originalConfig.replace(/^\uFEFF/,''));}
  catch{
    json=false;yaml=migrationYaml(yaml||bundledYaml(payload));
    try{current=yaml.load(originalConfig);}
    catch{throw new Error('Cannot migrate invalid installed configuration; user files were left unchanged.');}
  }
  if(!Array.isArray(current))throw new Error('Installed configuration must be a patch array; user files were left unchanged.');
  const present=findIds(current),missing=ids.filter(id=>!present.has(id)).map(id=>desired.get(id));
  let additions=missing.length?[{insert:missing}]:[];
  if(providerOverride){
    additions=[];
    for(const id of ids){
      const prior=providerConfig(current,id),policy=prior.retryPolicy||{},defaults=desired.get(id).config;
      const wanted=defaults.retryPolicy;
      const retryPolicy=policy.mode==='always'?policy:{...wanted,...policy,retryableCodes:[...new Set([...wanted.retryableCodes,...(Array.isArray(policy.retryableCodes)?policy.retryableCodes:[])])]};
      const config={...prior,retryPolicy};
      if(defaults.streamIdleTimeoutMs!==undefined)config.streamIdleTimeoutMs??=defaults.streamIdleTimeoutMs;
      if(!isDeepStrictEqual(config,prior))additions.push({id,config});
    }
  }
  const changes=[];
  if(renameBrand){
    const old='AI师兄法律助手平台',brand='庭序 律师 AI';
    const instructionsText=originalInstructions.replace(/^(\uFEFF?)# AI师兄法律助手平台(?=\r?\n|$)/,'$1# '+brand);
    if(instructionsText!==originalInstructions)changes.push({file:instructions,name:'AGENTS.md',original:originalInstructions,contents:instructionsText,relative:'workspace/AGENTS.md'});
    const prompt=desired.get('system-prompt')?.config?.personaPrefix;
    const persona=desired.get('preset-qunxing')?.config?.plugins?.find(plugin=>plugin.id==='persona')?.config?.prefix;
    let contents=originalConfig,changed=false;
    const parse=json?text=>JSON.parse(text.replace(/^\uFEFF/,'')):yaml.load;
    function update(config,key,shipped){
      if(!shipped?.includes(brand)||config?.[key]!==shipped.replace(brand,old))return;
      config[key]=shipped;changed=true;
      // Match by parsed value so comments and even identical text in other presets stay untouched.
      for(const match of contents.matchAll(new RegExp(old,'g'))){
        const candidate=contents.slice(0,match.index)+brand+contents.slice(match.index+old.length);
        try{if(isDeepStrictEqual(parse(candidate),current)){contents=candidate;return;}}
        catch{/* An unrelated YAML key or anchor may contain the same text. */}
      }
      // Escaped scalar spellings need serialization. The transaction keeps the byte-exact original.
      contents=json?JSON.stringify(current,null,2)+'\n':yaml.dump(current,{noRefs:true,lineWidth:-1});
    }
    function visit(entries){
      for(const entry of entries){
        if(entry?.id==='system-prompt')update(entry.config,'personaPrefix',prompt);
        if(entry?.id==='preset-qunxing'&&Array.isArray(entry.config?.plugins)){
          for(const plugin of entry.config.plugins)if(plugin?.id==='persona')update(plugin.config,'prefix',persona);
        }
        if(Array.isArray(entry?.insert))visit(entry.insert);
      }
    }
    visit(current);
    if(changed)changes.push({file:patch,name:'cordis.patch.yml',original:originalConfig,contents,relative:'.local/dsh-home/profiles/web/cordis.patch.yml'});
  }
  if(additions.length){
    const next=[...current,...additions];let contents;
    if(json)contents=JSON.stringify(next,null,2)+'\n';
    else{
      // Keep ordinary YAML comments verbatim; unusual flow-style YAML is reserialized, with the exact original backed up.
      const block='\n'+yaml.dump(additions,{noRefs:true,lineWidth:-1});
      const terminator=originalConfig.match(/^\.\.\.[ \t]*(?:#[^\r\n]*)?(?:\r?\n)?\s*$/m);
      const offset=terminator?terminator.index:originalConfig.length;
      contents=originalConfig.slice(0,offset).replace(/\s*$/,'')+'\n'+block+originalConfig.slice(offset);
      try{if(!isDeepStrictEqual(yaml.load(contents),next))contents=null;}catch{contents=null;}
      if(contents===null)contents=yaml.dump(next,{noRefs:true,lineWidth:-1});
    }
    changes.push({file:patch,name:'cordis.patch.yml',original:originalConfig,contents,relative:'.local/dsh-home/profiles/web/cordis.patch.yml'});
  }
  if(withInstructions){
    let contents=originalInstructions;
    for(const [heading,digest] of Object.entries(previousSections)){
      const old=knowledgeSection(contents,heading),next=knowledgeSection(seedInstructions,heading);
      if(!old||!next||createHash('sha256').update(old.text).digest('hex')!==digest)continue;
      const replacement=next.text.replaceAll('\n',old.newline??contents.match(/\r?\n/)?.[0]??'\n');
      contents=contents.slice(0,old.start)+replacement+contents.slice(old.end);
    }
    if(!knowledgeSection(contents,sectionHeading)){
      const newline=contents.match(/\r?\n/)?.[0]??'\n';
      contents+=(contents.endsWith('\n')?newline:newline+newline)+section.text.replaceAll('\n',newline)+newline;
    }
    if(contents!==originalInstructions)changes.push({file:instructions,name:'AGENTS.md',original:originalInstructions,
      contents,relative:'workspace/AGENTS.md'});
  }

  let backupDirectory=null;
  fs.mkdirSync(migrationRoot,{recursive:true});
  if(changes.length){
    backupDirectory=path.join(migrationRoot,`${version}-${randomUUID()}`);
    fs.mkdirSync(backupDirectory);
    // Every original is durable before replacing anything. A partial run is safe to resume because additions are idempotent.
    for(const change of changes)atomicWrite(path.join(backupDirectory,change.name),change.original);
    for(const change of changes){
      assertNoLinks(data,change.file);
      if(fs.readFileSync(change.file,'utf8')!==change.original)throw new Error('Configuration changed during upgrade; retry after closing other editors. Original files are backed up.');
      atomicWrite(change.file,change.contents);
    }
  }
  const changedFiles=changes.map(change=>change.relative);
  atomicWrite(marker,JSON.stringify({version,completedAt:new Date().toISOString(),backupDirectory,changedFiles},null,2)+'\n');
  return {status:'applied',backupDirectory,changedFiles};
}

function migrateInstalledKnowledge(options){
  return migrateInstalled(options,{version:'knowledge-v1',ids:['qx-knowledge-ui','qx-knowledge'],withInstructions:true});
}
function migrateInstalledBrand(options){
  const defaults=findIds(options.portableConfig);
  if(!defaults.get('system-prompt')?.config?.personaPrefix?.includes('庭序 律师 AI')||
     !defaults.get('preset-qunxing')?.config?.plugins?.some(plugin=>plugin.id==='persona'&&plugin.config?.prefix?.includes('庭序 律师 AI')))return {status:'deferred',changedFiles:[]};
  return migrateInstalled(options,{version:'tingxu-brand-v1',ids:[],renameBrand:true});
}
function migrateInstalledPrivacy(options){
  return migrateInstalled(options,{version:'upload-privacy-v1',ids:['qx-upload-privacy']});
}
function migrateInstalledContentWatch(options){
  if(!findIds(options.portableConfig).has('qx-content-watch'))return {status:'deferred',changedFiles:[]};
  return migrateInstalled(options,{version:'content-watch-v1',ids:['qx-content-watch']});
}
function migrateInstalledFeishu(options){
  if(!findIds(options.portableConfig).has('qx-feishu'))return {status:'deferred',changedFiles:[]};
  return migrateInstalled(options,{version:'feishu-v1',ids:['qx-feishu']});
}
function migrateInstalledSkillRoots({data,payload,portableConfig}){
  const desired=findIds(portableConfig).get('skill-filesystem');
  if(!desired?.config?.customSkillDirs)return {status:'deferred'};
  const file=path.join(data,'.local/dsh-home/profiles/web/cordis.patch.yml');assertNoLinks(path.resolve(data),path.resolve(file));
  const original=fs.readFileSync(file,'utf8');let config,json=true,yaml;
  try{config=JSON.parse(original.replace(/^\uFEFF/,''));}catch{json=false;yaml=migrationYaml(bundledYaml(payload));config=yaml.load(original);}
  const entry=findIds(config).get('skill-filesystem');
  const effective=providerConfig(config,'skill-filesystem');
  if(!entry||effective.__jsExpr)return {status:'deferred'};
  const root=path.join(data,'workspace/.dsh/skills').replaceAll('\\','/'),existing=effective.customSkillDirs;
  if(existing!==undefined&&(!Array.isArray(existing)||existing.some(value=>typeof value!=='string')))return {status:'deferred'};
  const normalized=value=>path.resolve(value).toLowerCase();
  const registered=existing?.some(value=>normalized(value)===normalized(root));
  const restrict=desired.config.includeDefaultRoots===false&&effective.includeDefaultRoots!==false;
  if(registered&&!restrict)return {status:'unchanged'};
  entry.config={...entry.config,...restrict&&{includeDefaultRoots:false},...!registered&&{customSkillDirs:[...existing||[],root]}};
  const contents=json?JSON.stringify(config,null,2)+'\n':yaml.dump(config,{noRefs:true,lineWidth:-1});
  if(fs.readFileSync(file,'utf8')!==original)throw Error('Configuration changed during skill root upgrade; retry after closing other editors.');
  atomicWrite(file,contents);return {status:'applied'};
}
function migrateInstalledAgentDesktop(options){
  if(!findIds(options.portableConfig).has('qx-agent-desktop'))return {status:'deferred',changedFiles:[]};
  return migrateInstalled(options,{version:'agent-desktop-v1',ids:['qx-agent-desktop']});
}
function migrateInstalledVerifiedDelivery(options){
  if(!findIds(options.portableConfig).has('qx-verified-delivery'))return {status:'deferred',changedFiles:[]};
  return migrateInstalled(options,{version:'verified-delivery-v1',ids:['qx-verified-delivery']});
}
function migrateInstalledMedia(options){
  if(!findIds(options.portableConfig).has('qx-media'))return {status:'deferred',changedFiles:[]};
  return migrateInstalled(options,{version:'media-v1',ids:['qx-media']});
}
function migrateInstalledCaseMemory(options){
  const desired=findIds(options.portableConfig);
  if(!desired.has('qx-case-memory-ui')||!desired.has('qx-case-memory'))return {status:'deferred',changedFiles:[]};
  return migrateInstalled(options,{version:'case-memory-v1',ids:['qx-case-memory-ui','qx-case-memory'],withInstructions:true,sectionHeading:'案件记忆'});
}
function migrateInstalledPublicLawInstruction(options){
  return migrateSkillFiles(options,{version:'public-law-instruction-v1',defaults:{},instructions:[{
    previousSha256:'2cf8281150dc7a118d020c2a2e143be68187e67004e2db47a1e3e386748bea98',
    sha256:'4a3eb247cb30d9f6685b3e364f024c241c99a4cdf43792089c66f2ec5e70520c'
  }]});
}
function migrateInstalledLegalSearch(options){
  // Optional capability: an older/partial payload must not block the workbench.
  if(!findIds(options.portableConfig).has('qx-legal-search'))return {status:'deferred',changedFiles:[]};
  // A self-contained extension survives installation of a concurrently prepared
  // older package. New packages refresh only these application-owned code files.
  const {payload,data}=options;
  if(payload&&fs.existsSync(path.join(payload,'plugins/legal-search/index.mjs'))){
    const root=path.join(data,'.local/legal-search-runtime');
    for(const relative of ['plugins/legal-search/index.mjs','plugins/legal-search/core.mjs','bridge/legal_search_fallback.py','bridge/vendor/union_search']){
      const target=path.join(root,relative);assertNoLinks(path.resolve(data),path.resolve(target));
      fs.mkdirSync(path.dirname(target),{recursive:true});
      fs.cpSync(path.join(payload,relative),target,{recursive:true,force:true,filter:source=>!source.includes('__pycache__')});
    }
  }
  return migrateInstalled(options,{version:'legal-search-v1',ids:['qx-legal-search']});
}
function migrateInstalledModelRecovery(options){
  return migrateInstalled(options,{version:'model-recovery-v3',ids:['llm-deepseek'],providerOverride:true});
}

function migrateInstalledTemplateDrafting(options){
  const sectionHeading='按办事目标自动起草 Word';
  if(!knowledgeSection(options.seedInstructions,sectionHeading))return {status:'deferred',changedFiles:[]};
  return migrateInstalled(options,{version:'template-drafting-v1',ids:[],withInstructions:true,sectionHeading});
}

function migrateInstalledContract({data,payload}){
  data=path.resolve(data);
  const version='contract-delivery-v1',migrationRoot=path.join(data,'.local/migrations');
  const marker=path.join(migrationRoot,version+'.json');
  assertNoLinks(data,marker);
  if(fs.existsSync(marker)){
    if(JSON.parse(fs.readFileSync(marker,'utf8')).version!==version)throw Error('Invalid contract migration marker.');
    return {status:'already-applied',changedFiles:[]};
  }
  const defaults=JSON.parse(fs.readFileSync(path.join(payload,'config/contract-0.2.0-defaults.json'),'utf8'));
  const seed=path.join(payload,'workspace-seed'),workspace=path.join(data,'workspace');
  const changes=[],preservedCustom=[];
  for(const relative of ['.dsh/skills/qx-contract-review/SKILL.md','.dsh/skills/qx-contract-review/references/method.md']){
    if(!/^[a-f0-9]{64}$/.test(defaults.files[relative]))throw Error('Invalid released contract defaults.');
    const file=path.join(workspace,relative);assertNoLinks(data,file);
    const original=fs.readFileSync(file),contents=fs.readFileSync(path.join(seed,relative));
    if(original.equals(contents))continue;
    if(createHash('sha256').update(original).digest('hex')===defaults.files[relative])changes.push({file,relative,original,contents});
    else preservedCustom.push(relative);
  }
  const file=path.join(workspace,'AGENTS.md');assertNoLinks(data,file);
  const original=fs.readFileSync(file,'utf8');
  const nextLine=fs.readFileSync(path.join(seed,'AGENTS.md'),'utf8').split(/\r?\n/).find(line=>line.startsWith(defaults.instructionPrefix));
  if(!nextLine||!defaults.oldInstruction)throw Error('Contract instructions missing from package.');
  const contents=original.split('\n').map(line=>line.replace(/\r$/,'')===defaults.oldInstruction?nextLine+(line.endsWith('\r')?'\r':''):line).join('\n');
  if(contents!==original)changes.push({file,relative:'AGENTS.md',original,contents});
  fs.mkdirSync(migrationRoot,{recursive:true});
  let backupDirectory=null;
  if(changes.length){
    backupDirectory=path.join(migrationRoot,version+'-'+randomUUID());fs.mkdirSync(backupDirectory);
    for(const change of changes)atomicWrite(path.join(backupDirectory,change.relative.replaceAll('/','__')),change.original);
    for(const change of changes){
      assertNoLinks(data,change.file);
      if(!fs.readFileSync(change.file).equals(Buffer.from(change.original)))throw Error('Contract settings changed during upgrade. Originals are backed up.');
      atomicWrite(change.file,change.contents);
    }
  }
  const changedFiles=changes.map(change=>change.relative);
  atomicWrite(marker,JSON.stringify({version,completedAt:new Date().toISOString(),backupDirectory,changedFiles,preservedCustom},null,2)+'\n');
  return {status:'applied',backupDirectory,changedFiles,preservedCustom};
}

function migrateInstalledSkillFixes({data,payload}){
  const defaults={
    '.dsh/skills/impeccable/SKILL.md':'fab04b31f946573b00a8559db1fc070f8ea5825254d491c2b13156e5661a86d7',
    '.dsh/skills/windows-desktop/SKILL.md':'8869f57ed29b3368bcdbbb9ef71d9a87eae929e882f01c5bc346cc36cf8e64a8',
  };
  return migrateSkillFiles({data,payload},{version:'skill-tool-fixes-v1',defaults});
}

function previousInstructionHashes(rule){
  return Array.isArray(rule.previousSha256)?rule.previousSha256:[rule.previousSha256];
}

function migrateInstalledSkillQuality(options){
  const manifest=path.join(options.payload,'config/skill-quality-upgrades.json');
  if(!fs.existsSync(manifest))return {status:'deferred',changedFiles:[]};
  const spec=JSON.parse(fs.readFileSync(manifest,'utf8'));
  const headings=['Skill 质量与法源核验','Skill 调用与停用','实务专项替代方法','来源约束交付','已验证程序与材料关联','已验证救济文稿与跨文件候选','五项实务专项'];
  const versionIndex=headings.map((_,i)=>`skill-quality-v${i+1}`).indexOf(spec.version);
  if(versionIndex<0||!Array.isArray(spec.files))throw new Error('Invalid Skill quality upgrade manifest.');
  const required=['legal-library/workbench/practice-context.md','legal-library/workbench/source-verification.md'];
  if(spec.version!=='skill-quality-v1')required.push('legal-library/workbench/skill-status.md');
  if(!Array.isArray(spec.resources)||spec.resources.length!==required.length||new Set(spec.resources.map(r=>r.path)).size!==required.length)throw new Error('Invalid Skill quality resources.');
  for(const row of spec.resources){
    if(!required.includes(row.path)||!/^[a-f0-9]{64}$/.test(row.sha256))throw new Error('Invalid Skill quality resource.');
    const seed=path.join(options.payload,'workspace-seed',row.path),installed=path.join(options.data,'workspace',row.path);
    assertNoLinks(path.resolve(options.payload),path.resolve(seed));assertNoLinks(path.resolve(options.data),path.resolve(installed));
    if(!fs.existsSync(seed)||!fs.existsSync(installed)||!fs.statSync(installed).isFile()||createHash('sha256').update(fs.readFileSync(seed)).digest('hex')!==row.sha256)return {status:'deferred',changedFiles:[]};
  }
  const defaults={},targets={};
  for(const row of spec.resources){
    if(row.previousSha256===undefined)continue;
    if(!Array.isArray(row.previousSha256)||!row.previousSha256.length||!row.previousSha256.every(h=>/^[a-f0-9]{64}$/.test(h)))throw new Error('Invalid Skill resource defaults.');
    defaults[row.path]=row.previousSha256;targets[row.path]=row.sha256;
  }
  for(const row of spec.files){
    const knownFile=row.path==='.dsh/skills/judge-background-dossier/安装说明.txt'||row.path==='.dsh/skills/sources.json';
    if((!knownFile&&!/^\.dsh\/skills\/[a-z0-9-]+\/(?:[a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_.-]+$/.test(row.path))||row.path.split('/').some(p=>p==='..'||p==='.')||defaults[row.path]||
      !Array.isArray(row.previousSha256)||!row.previousSha256.length||!row.previousSha256.every(h=>/^[a-f0-9]{64}$/.test(h))||!/^[a-f0-9]{64}$/.test(row.sha256))throw new Error('Invalid Skill quality upgrade entry.');
    defaults[row.path]=row.previousSha256;targets[row.path]=row.sha256;
  }
  const revision=spec.fileRevision??1;
  if(!Number.isSafeInteger(revision)||revision<1)throw new Error('Invalid Skill quality file revision.');
  const fileVersion=revision===1?spec.version:spec.version+'-files-'+revision;
  let rules=[spec.caseNoteInstruction,spec.contractOpinionInstruction,spec.wordDraftInstruction,spec.knowledgeSearchInstruction].filter(Boolean);
  for(const rule of rules){
    const previous=previousInstructionHashes(rule);
    if(!previous.length||![...previous,rule.sha256].every(h=>typeof h==='string'&&/^[a-f0-9]{64}$/.test(h)))throw Error('Invalid Skill instruction hashes.');
  }
  // Follow contiguous deltas back to the last completed revision. Without that
  // marker, direct upgrades still use the cumulative history of stock files.
  let fileDefaults=defaults,changedPaths=[];
  const data=path.resolve(options.data);
  for(let n=revision;spec.fileRevisionChanges?.[n]!==undefined;n--){
    const delta=spec.fileRevisionChanges[n];
    if(n<2||!Array.isArray(delta)||!delta.length||new Set(delta).size!==delta.length||
      !delta.every(relative=>typeof relative==='string'&&Object.hasOwn(defaults,relative)))throw Error('Invalid Skill quality revision paths.');
    changedPaths=delta.concat(changedPaths);
    const previousVersion=n===2?spec.version:spec.version+'-files-'+(n-1);
    const previousMarker=path.join(data,'.local/migrations',previousVersion+'.json');
    assertNoLinks(data,previousMarker);
    if(fs.existsSync(previousMarker)){
      fileDefaults=Object.fromEntries(changedPaths.map(relative=>[relative,defaults[relative]]));
      rules=rules.filter(rule=>rule!==spec.caseNoteInstruction);
      break;
    }
  }
  const files=migrateSkillFiles(options,{version:fileVersion,defaults:fileDefaults,targets,instructions:rules});
  if(files.status==='deferred')return files;
  const sectionHeading=headings[versionIndex];
  if(!knowledgeSection(options.seedInstructions||'',sectionHeading))return {...files,status:'deferred'};
  // Direct upgrades seed each supplied earlier chapter through the same custom-preserving mechanism.
  let instructions;
  for(let i=0;i<=versionIndex;i++)if(knowledgeSection(options.seedInstructions||'',headings[i])){
    instructions=migrateInstalled(options,{version:`skill-quality-instructions-v${i+1}`,ids:[],withInstructions:true,sectionHeading:headings[i],
      previousSections:i===6?spec.previousInstructionSections:undefined});
  }
  return {...files,instructions};
}

function migrateSkillFiles({data,payload},{version,defaults,targets={},instructions=[]}){
  data=path.resolve(data);
  const migrationRoot=path.join(data,'.local/migrations'),marker=path.join(migrationRoot,version+'.json');
  assertNoLinks(data,marker);
  if(fs.existsSync(marker))return {status:'already-applied',changedFiles:[]};
  const changes=[],preservedCustom=[],pending=[];
  if(instructions.length){
    const relative='AGENTS.md',file=path.join(data,'workspace',relative),seed=path.join(payload,'workspace-seed',relative);
    assertNoLinks(data,file);assertNoLinks(path.resolve(payload),path.resolve(seed));
    const hash=line=>createHash('sha256').update(line).digest('hex');
    const seedLines=new Map(fs.existsSync(seed)?Array.from(instructionLines(fs.readFileSync(seed,'utf8')),({line})=>[hash(line),line]):[]);
    const replacements=new Map(instructions.flatMap(rule=>previousInstructionHashes(rule).map(hash=>[hash,seedLines.get(rule.sha256)])));
    if(instructions.some(rule=>!seedLines.has(rule.sha256)))pending.push(relative);
    else if(fs.existsSync(file)){
      const original=fs.readFileSync(file),text=original.toString('utf8');
      const seen=new Set();
      let contents='',offset=0;
      for(const {line,index} of instructionLines(text)){
        const digest=hash(line);
        seen.add(digest);
        const next=replacements.get(digest);
        if(!next)continue;
        contents+=text.slice(offset,index)+next;offset=index+line.length;
      }
      contents+=text.slice(offset);
      if(contents!==text)changes.push({file,relative,original,contents});
      if(instructions.some(rule=>!seen.has(rule.sha256)&&!previousInstructionHashes(rule).some(hash=>seen.has(hash))))preservedCustom.push(relative);
    }
  }
  for(const [relative,hash] of Object.entries(defaults)){
    const file=path.join(data,'workspace',relative),seed=path.join(payload,'workspace-seed',relative);
    assertNoLinks(data,file);
    if(!fs.existsSync(file))continue;
    if(!fs.existsSync(seed)){pending.push(relative);continue;}
    const original=fs.readFileSync(file),contents=fs.readFileSync(seed);
    if(targets[relative]&&createHash('sha256').update(contents).digest('hex')!==targets[relative]){pending.push(relative);continue;}
    if(original.equals(contents))continue;
    if([hash].flat().includes(createHash('sha256').update(original).digest('hex')))changes.push({file,relative,original,contents});
    else preservedCustom.push(relative);
  }
  fs.mkdirSync(migrationRoot,{recursive:true});
  let backupDirectory=null;
  const changedFiles=[];
  if(changes.length){
    backupDirectory=path.join(migrationRoot,version+'-'+randomUUID());
    assertNoLinks(data,backupDirectory);fs.mkdirSync(backupDirectory);
    for(const change of changes)atomicWrite(path.join(backupDirectory,change.relative.replaceAll('/','__')),change.original);
    for(const change of changes){
      assertNoLinks(data,change.file);
      // An editor may have changed a default since it was read. Preserve it too.
      if(!fs.existsSync(change.file)||!fs.readFileSync(change.file).equals(change.original)){
        preservedCustom.push(change.relative);continue;
      }
      atomicWrite(change.file,change.contents);changedFiles.push(change.relative);
    }
  }
  // A partial package must not block startup or prevent a later complete package from retrying.
  if(!pending.length)atomicWrite(marker,JSON.stringify({version,completedAt:new Date().toISOString(),backupDirectory,changedFiles,preservedCustom},null,2)+'\n');
  return {status:pending.length?'deferred':'applied',backupDirectory,changedFiles,preservedCustom};
}

module.exports={migrateInstalledWorkspace,migrateInstalledBrand,migrateInstalledMedia,migrateInstalledLazyTools,relocateInstalledPaths,migrateInstalledKnowledge,migrateInstalledPrivacy,migrateInstalledContentWatch,migrateInstalledFeishu,migrateInstalledContract,migrateInstalledTemplateDrafting,migrateInstalledModelRecovery,migrateInstalledSkillFixes,migrateInstalledSkillQuality,migrateInstalledPublicLawInstruction,migrateInstalledLegalSearch,migrateInstalledCaseMemory,migrateInstalledAgentDesktop,migrateInstalledVerifiedDelivery,migrateInstalledSkillRoots};
