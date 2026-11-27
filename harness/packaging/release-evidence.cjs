const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {hash} = require('./incremental-package.cjs');

function sourceRevision(root = path.resolve(__dirname,'../..')) {
  const git = args => execFileSync('git',['-c','safe.directory='+root.replaceAll('\\','/'),...args],
    {cwd:root,windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  try {
    return {commit:git(['rev-parse','HEAD']),clean:!git(['status','--porcelain','--untracked-files=normal'])};
  } catch {
    return {commit:null,clean:false};
  }
}

async function writeEvidence({stage,output,version,source,inventoryJSON,publisher,updateSigned}) {
  const filename = 'Qunxing-Workbench-'+version+'-Setup.exe';
  const installer = path.join(output,filename);
  const manifest = path.join(output,'source-manifest.json');
  await fs.copyFile(path.join(stage,'source-manifest.json'),manifest);
  const evidence = {schema:1,version,os:'win32',arch:'x64',source,
    sourceManifestSha256:await hash(manifest),
    candidateInventorySha256:createHash('sha256').update(inventoryJSON).digest('hex'),
    appAsarSha256:await hash(path.join(stage,'win-unpacked/resources/app.asar')),
    installer:{file:filename,bytes:(await fs.stat(installer)).size,sha256:await hash(installer)},
    windowsPublisherThumbprint:publisher || null,updateManifestSigned:updateSigned};
  await fs.writeFile(path.join(output,'release-evidence.json'),JSON.stringify(evidence,null,2)+'\n');
}
module.exports = {sourceRevision,writeEvidence};
