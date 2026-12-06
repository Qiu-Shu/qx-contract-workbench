const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const stage = require('../stage.cjs');
const root = path.resolve(__dirname, '../..');
const packaging = path.dirname(__dirname);
const read = name => JSON.parse(fs.readFileSync(name, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
function run(executable, args, cwd, env = {}) {
  execFileSync(executable, args, {cwd, stdio:'inherit', env:{...process.env, PYTHONDONTWRITEBYTECODE:'1', ...env}});
}
function install(dir, standalone=false) {
  // Copy instead of hard-linking store files: the checked first-party patches are stage-local.
  run('pnpm', ['install',...(standalone?['--ignore-workspace']:[]),'--prod','--frozen-lockfile','--ignore-scripts',
    '--config.node-linker=hoisted','--config.package-import-method=copy'], dir);
}
function keepMacPty(modules) {
  const pty = path.join(modules,'node-pty');
  if (read(path.join(pty,'package.json')).version !== '1.2.0-beta.15') throw Error('Recheck native node-pty layout');
  for (const required of ['pty.node','spawn-helper']) fs.accessSync(path.join(pty,'prebuilds/darwin-arm64',required));
  // The upstream package contains complete ConPTY and Linux binaries even on Darwin.
  // Only touch the staged copy; leave its license, sources and the two native Mac launch files.
  for (const dir of ['prebuilds/darwin-x64','prebuilds/linux-arm64','prebuilds/linux-x64','prebuilds/win32-arm64','prebuilds/win32-x64','third_party/conpty']) {
    fs.rmSync(path.join(pty,dir),{recursive:true,force:true});
  }
}
function portableConfig(template, chromium) {
  const windows = new Set(['qx-windows','qx-agent-desktop']);
  const substitutions = {
    '@APP@/runtime/python/python.exe':'@APP@/runtime/python/bin/python3',
    '@APP@/runtime/scrapling/python.exe':'@APP@/runtime/scrapling/bin/python3',
    '@APP@/runtime/node.exe':'@APP@/runtime/node',
    'file:///@APP@/':'file://@APP@/',
  };
  let encoded = JSON.stringify(template.map(entry => entry.insert ?
    {...entry, insert:entry.insert.filter(plugin => !windows.has(plugin.id))} : entry).filter(entry => entry.insert?.length !== 0));
  for (const [from, to] of Object.entries(substitutions)) encoded = encoded.replaceAll(from, to);
  if (encoded.includes('.exe') || encoded.includes('runtime/windows')) throw Error('Unmapped Windows launcher in portable.json');
  const result = JSON.parse(encoded);
  const scrapling = result.flatMap(entry => entry.insert || []).find(plugin => plugin.id === 'qx-scrapling');
  if (!scrapling || !chromium?.startsWith('@APP@/runtime/browser/')) throw Error('Missing bundled Chromium for Scrapling');
  scrapling.config.args.push('--executable-path', chromium);
  return result;
}
async function assemble({scratch, cache, wheels, signed}) {
  const app = path.join(scratch, 'app');
  const payload = path.join(scratch, 'workbench');
  const runtime = path.join(payload, 'runtime');
  const electron = path.join(cache, 'electron.zip');
  for (const dir of [app, runtime]) fs.mkdirSync(dir,{recursive:true});
  const mkdir = dir => fs.mkdirSync(dir,{recursive:true});
  const copy = (from,to) => {mkdir(path.dirname(to)); fs.copyFileSync(from,to);};
  const licenses = path.join(payload,'licenses');
  mkdir(licenses);
  for (const [member,name] of [['LICENSE','Electron-LICENSE.txt'],['LICENSES.chromium.html','Electron-Chromium-licenses.html']]) {
    fs.writeFileSync(path.join(licenses,name),execFileSync('unzip',['-p',electron,member],{maxBuffer:32*1024*1024}));
  }
  const records = [];
  const overlay = (from,to) => {mkdir(to); stage.overlay(from,to,records,path.relative(scratch,to));};
  for (const name of ['package.json','pnpm-lock.yaml','pnpm-workspace.yaml']) copy(path.join(root,name),path.join(payload,name));
  overlay(path.join(root,'patches'),path.join(payload,'patches'));
  install(payload);
  const modules = path.join(payload,'node_modules');
  keepMacPty(modules);
  // pnpm treats these platform packages as optional even where their feature needs native code.
  for (const binary of [
    '@deepseek-ai/node-addon-system-darwin-arm64/bin/system.node',
    '@img/sharp-darwin-arm64/lib/sharp-darwin-arm64-0.35.5.node',
    '@img/sharp-libvips-darwin-arm64/lib/libvips-cpp.8.18.7.dylib',
    '@koromix/koffi-darwin-arm64/darwin_arm64/koffi.node','@vscode/ripgrep-darwin-arm64/bin/rg',
    'node-addon-require-builtin-darwin-arm64/prebuilt/darwin-arm64-napi-v9.node',
    'sherpa-onnx-darwin-arm64/sherpa-onnx.node','sherpa-onnx-darwin-arm64/libonnxruntime.dylib',
    'sherpa-onnx-darwin-arm64/libsherpa-onnx-c-api.dylib','sherpa-onnx-darwin-arm64/libsherpa-onnx-cxx-api.dylib',
  ]) fs.accessSync(path.join(modules,binary));
  const patches = require('../runtime-manifest.json').patches;
  // The frozen pnpm lock can already apply the same first-party patch during installation.
  require('../verify-runtime-manifest.cjs').verifyPatchInputs(patches, modules, path.join(packaging,'runtime-overrides'));
  for (const patch of patches) {
    const rel = path.join(patch.package,patch.path);
    copy(path.join(packaging,'runtime-overrides',rel),path.join(modules,rel));
  }
  const nodeInput = require('./inputs.json').find(item=>item.id==='node');
  run('tar',['-xzf',path.join(cache,nodeInput.archive),'-C',scratch,nodeInput.binary,nodeInput.license],scratch);
  copy(path.join(scratch,nodeInput.binary),path.join(runtime,'node'));
  copy(path.join(scratch,nodeInput.license),path.join(runtime,'LICENSE.node'));
  for (const name of ['python','scrapling']) {
    const dest = path.join(runtime,name);
    mkdir(dest);
    run('tar',['-xzf',path.join(cache,'python.tar.gz'),'-C',dest,'--strip-components','1'],scratch);
    const python = path.join(dest,'bin/python3');
    const family = name === 'python' ? 'documents' : name;
    const wh = path.join(wheels,family);
    run(python,['-m','pip','install','--isolated','--no-index','--no-compile','--only-binary=:all:','--require-hashes','--find-links',wh,'-r',path.join(wh,'requirements.lock')],scratch);
    run(python,['-m','pip','check'],scratch);
    run(python,['-B','-c',family === 'documents' ? 'import docx, docxtpl, mcp, langextract, rapidocr_onnxruntime, sqlite3, lxml, onnxruntime' : 'import mcp, scrapling, playwright, patchright'],scratch);
    // Standalone CPython ships pip (and Windows launchers vendored inside pip).
    // Dependency installation is complete. These build-only tools have no runtime callers.
    run(python,['-m','pip','uninstall','--yes','pip'],scratch);
  }
  const office = path.join(modules,'@deepseek-ai/libreoffice-kit-darwin-arm64');
  if (fs.existsSync(office)) throw Error('Expected the manually pinned Darwin Office slot to be empty');
  mkdir(office);
  run('tar',['-xzf',path.join(cache,'office.tgz'),'-C',office,'--strip-components','1'],scratch);
  const browserEnv = {...process.env, PYTHONDONTWRITEBYTECODE:'1', PLAYWRIGHT_BROWSERS_PATH:path.join(runtime,'browser')};
  const scraper = path.join(runtime,'scrapling/bin/python3');
  run(scraper,['-m','playwright','install','chromium','--no-shell'],scratch,browserEnv);
  // Playwright stores a development-machine path in its browser registry; this is a bundled immutable browser.
  fs.rmSync(path.join(runtime,'browser','.links'),{recursive:true,force:true});
  const chromium = execFileSync(scraper,['-B','-c','from playwright.sync_api import sync_playwright\nwith sync_playwright() as p: print(p.chromium.executable_path)'],
    {cwd:scratch,env:browserEnv,encoding:'utf8'}).trim();
  fs.accessSync(chromium,fs.constants.X_OK);
  const relativeBrowser = path.relative(payload,chromium).split(path.sep).join('/');
  for (const name of ['bridge','legacy','plugins','workspace-seed']) overlay(path.join(root,name),path.join(payload,name));
  stage.copyDesktopIntegration(root,payload,records,path.relative(scratch,payload));
  overlay(path.join(packaging,'payload-config'),path.join(payload,'config'));
  stage.copyContractTemplates(root,payload,records);
  write(path.join(payload,'config/portable.json'),portableConfig(read(path.join(packaging,'payload-config/portable.json')), '@APP@/'+relativeBrowser));
  // The Windows bootstrap records pruned Windows-only byte counts here.
  fs.unlinkSync(path.join(payload,'config/runtime-layout.json'));
  stage.copyMediaRegistry(path.join(root,'sources/media-source-registry.json'),payload,records);
  stage.copySkillLabels(path.join(root,'config/skill-labels.zh-CN.json'),payload,records);
  require('../../scripts/tool-labels.cjs').stageToolLabels(root,payload,records);
  stage.copyBackupConfiguration(root,payload,records);
  stage.copyContentWatchAssets(payload,records);
  stage.copyDesktopRunners(root,payload,records);
  copy(path.join(packaging,'python-tool.py'),path.join(payload,'python-tool.py'));
  const browser = path.join(payload,'browser');
  for (const name of ['package.json','pnpm-lock.yaml']) copy(path.join(__dirname,'browser',name),path.join(browser,name));
  // Install outside the workbench pnpm workspace.
  const browserBuild = path.join(scratch,'browser-deps');
  fs.renameSync(browser,browserBuild);
  install(browserBuild,true);
  fs.renameSync(browserBuild,browser);
  const desktop = path.join(root,'desktop');
  for (const name of fs.readdirSync(desktop)) {
    if (!/\.(?:cjs|css|html|js|json)$/.test(name) || /(?:^check_|\.test\.cjs$|^stage-)/.test(name)) continue;
    copy(path.join(desktop,name),path.join(app,name));
  }
  copy(path.join(__dirname,'mac-updates.cjs'),path.join(app,'mac-updates.cjs'));
  write(path.join(app,'mac-release.json'),{updatesEnabled:signed});
  copy(path.join(packaging,'app-template.json'),path.join(app,'package.json'));
  copy(path.join(__dirname,'app-pnpm-lock.yaml'),path.join(app,'pnpm-lock.yaml'));
  install(app,true);
  await require('../../desktop/stage-personal-auth.cjs').stagePersonalAuth(app,records,{origin:process.env.QX_PERSONAL_API_ORIGIN});
  const fingerprints = crypto.createHash('sha256').update(JSON.stringify(records));
  for (const file of [path.join(app,'package.json'),path.join(payload,'config/portable.json'),path.join(__dirname,'inputs.json')]) fingerprints.update(fs.readFileSync(file));
  write(path.join(payload,'config/initialization.json'),{schema:1,id:fingerprints.digest('hex')});
  run(path.join(runtime,'node'),['--version'],scratch);
  run(path.join(runtime,'python/bin/python3'),[path.join(payload,'bridge/check_document_mcp.py')],scratch,{QX_LEGACY_ROOT:path.join(payload,'legacy')});
  const sample = path.join(scratch,'synthetic.docx');
  run(path.join(runtime,'python/bin/python3'),['-c','from docx import Document; import sys; d=Document(); d.add_paragraph("Synthetic contract"); d.save(sys.argv[1])',sample],scratch);
  const smoke = `import {createConverter} from '@deepseek-ai/libreoffice-kit';
    import fs from 'node:fs';
    const converter=await createConverter({timeoutMs:120000});
    try { await converter.render({inputPath:process.argv[1],outputPath:process.argv[2]});
      if(fs.readFileSync(process.argv[2]).subarray(0,5).toString()!=='%PDF-') throw Error('Office preview did not produce a PDF');
    } finally { await converter.dispose(); }`;
  run(path.join(runtime,'node'),['--input-type=module','--eval',smoke,sample,path.join(scratch,'synthetic.pdf')],payload);
  return {app,payload,electron};
}
module.exports = {assemble,keepMacPty,portableConfig,run};
