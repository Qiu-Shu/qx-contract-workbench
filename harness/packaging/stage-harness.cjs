// Build the Windows runtime from the same frozen inputs as development. Never
// distribute the developer's node_modules or mix it with the bootstrap tree.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {inventory}=require('./incremental-package.cjs');
const runtime=require('./runtime-manifest.json');
const {verifyPatchInputs}=require('./verify-runtime-manifest.cjs');
const prefix='resources/workbench/node_modules/';
const root=path.resolve(__dirname,'..');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const office=runtime.components.find(c=>c.name==='@deepseek-ai/libreoffice-kit-win32-x64');

const omittedExtras=new Set([
  ...['python','windows','scrapling'].map(name=>'runtime/'+name+'/Lib/site-packages/PyWin32.chm'),
  ...['dsh-wechat-media-vscode-0.4.0.vsix','dsh-wechat-media-vscode-0.5.0.vsix','dsh-wechat-media-vscode-0.6.0.vsix',
    '.gitattributes','.gitignore','.github/workflows/tests.yml','CHANGELOG.md','docs/build-a-knowledge-base.md',
    'docs/deploy.md','docs/deploy.pdf','docs/keil-arm-install.md','docs/proxy-and-domains.md','docs/TODO.md'
  ].map(name=>'plugins/wechat/'+name),
].map(name=>'resources/workbench/'+name));
function omitWindowsFile(target){
  if(!target.startsWith(prefix))return omittedExtras.has(target);
  const name=target.slice(prefix.length);
  return /\.(?:css|[cm]?[jt]s|jsx)\.map$/i.test(name)||
    /\/(?:CHANGELOG|CONTRIBUTING|HISTORY)\.(?:txt|md|markdown|rst)$/i.test(name)||
    /^(?:node-pty|@deepseek-ai\/libreoffice-kit\/frame-forwarding)\/(?:prebuilds|third_party\/conpty\/[^/]+)\/(?:darwin-(?:arm64|x64)|linux-(?:arm64|x64)|win(?:32|10)-arm64)\/.*\.(?:node|dll|exe)$/i.test(name);
}

function checkWindowsModules(modules){
  for(const c of [office,...runtime.components.filter(c=>c.source==='pnpm-lock')]){
    const dir=path.join(modules,c.name),file=path.join(dir,'package.json');
    if(!fs.existsSync(file)||JSON.parse(fs.readFileSync(file,'utf8')).version!==c.version)
      throw Error('Missing or stale Windows dependency: '+c.name+'@'+c.version);
    const entry=path.join(modules,c.file.slice(prefix.length));
    if(sha(entry)!==c.sha256)throw Error('Unexpected Windows dependency: '+c.name);
    for(const name of [c.license,...c.required])if(name.startsWith(prefix))fs.accessSync(path.join(modules,name.slice(prefix.length)));
  }
}

// Like the Mac build, fetch the large native kit separately. pnpm can silently
// skip optional downloads or retain an older converter after a failed upgrade.
async function ensureWindowsOffice(modules,cache,download){
  const native=path.join(modules,office.name);
  if(fs.existsSync(native))return;
  fs.mkdirSync(cache,{recursive:true});
  const archive=path.join(cache,office.archive.cache);
  await download(office.archive.url,archive,office.archive.sha256);
  const temp=fs.mkdtempSync(path.join(path.dirname(native),'.office-'));
  try{
    execFileSync('tar.exe',['-xzf',archive,'--strip-components','1','-C',temp],{windowsHide:true});
    fs.renameSync(temp,native);
  }finally{fs.rmSync(temp,{recursive:true,force:true})}
}

function removeInstallMetadata(modules){
  // pnpm writes the build machine's absolute path even in nested POSIX shims.
  // The app launches the packaged entry points directly.
  for(const name of ['.bin','.pnpm','.modules.yaml','.package-map.json','.pnpm-workspace-state-v1.json'])
    fs.rmSync(path.join(modules,name),{recursive:true,force:true});
  for(const name of fs.globSync('**/node_modules/.bin',{cwd:modules}))
    fs.rmSync(path.join(modules,name),{recursive:true});
}

async function stageHarness(stage,cache,download){
  const target=path.join(fs.realpathSync(stage),'win-unpacked',prefix);
  const parent=path.dirname(target);
  if(path.relative(parent,fs.realpathSync(parent))||fs.existsSync(target)&&path.relative(target,fs.realpathSync(target)))
    throw Error('Cannot replace redirected release dependencies');
  const scratch=fs.mkdtempSync(path.join(fs.realpathSync(stage),'harness-input-'));
  try{
    const inputs=[];
    const files=['package.json','pnpm-lock.yaml','pnpm-workspace.yaml',...runtime.patches.map(p=>'patches/'+p.package.replace('/','__')+'@'+p.version+'.patch')];
    for(const source of [...files,'scripts/harness-clients.cjs','desktop/integration/citation-layout.cjs','scripts/tool-labels.cjs','packaging/stage-harness.cjs','packaging/runtime-manifest.json']){
      const file=path.join(root,source);
      inputs.push({source,sha256:sha(file)});
      if(files.includes(source)){
        const dest=path.join(scratch,source);
        fs.mkdirSync(path.dirname(dest),{recursive:true});
        fs.copyFileSync(file,dest);
      }
    }
    execFileSync('cmd.exe',['/d','/c','pnpm.cmd','install','--prod','--ignore-scripts','--frozen-lockfile','--prefer-offline','--fetch-retries=1'],
      {cwd:scratch,stdio:'inherit',windowsHide:true});
    const modules=path.join(scratch,'node_modules');
    await ensureWindowsOffice(modules,cache,download);
    checkWindowsModules(modules);
    verifyPatchInputs(runtime.patches,modules);
    require('../scripts/harness-clients.cjs').prepare(modules);
    removeInstallMetadata(modules);
    const dependencies=[];
    for(const [name,{sha256}] of await inventory(modules)){
      if(omitWindowsFile(prefix+name))fs.unlinkSync(path.join(modules,name));
      else dependencies.push({target:prefix+name,sha256});
    }
    fs.rmSync(target,{recursive:true,force:true});
    fs.renameSync(modules,target);
    return {inputs,files:dependencies};
  }finally{fs.rmSync(scratch,{recursive:true,force:true})}
}
module.exports={stageHarness,ensureWindowsOffice,checkWindowsModules,removeInstallMetadata,omitWindowsFile,omittedExtras};
