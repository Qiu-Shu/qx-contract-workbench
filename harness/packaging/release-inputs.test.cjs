const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {download} = require('./stage.cjs');

test('a failed artifact transfer leaves the cache ready for a verified retry',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qx-download-input-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'package.tgz'),url='https://example.invalid/pkg.tgz';
  const expected=createHash('sha256').update('good bytes').digest('hex');
  let content='incomplete';
  const request=t.mock.method(globalThis,'fetch',async()=>new Response(content));
  await assert.rejects(download(url,file,expected),/checksum mismatch/);
  assert.deepEqual(fs.readdirSync(dir),[]);
  content='good bytes';
  await download(url,file,expected);
  await download(url,file,expected);
  assert.equal(request.mock.callCount(),2);
  assert.equal(fs.readFileSync(file,'utf8'),content);
});

test('private upgrade baselines require their pinned local bytes',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qx-private-input-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'qa-installer.exe'),sha=createHash('sha256').update('valid').digest('hex');
  await assert.rejects(download(null,file,sha),/QX_RELEASE_CACHE/);
  fs.writeFileSync(file,'incorrect');
  await assert.rejects(download(null,file,sha),/checksum mismatch/);
  assert.equal(fs.readFileSync(file,'utf8'),'incorrect');
});

test('release evidence retains the verified source manifest with the candidate', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qx-release-evidence-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const stage=path.join(root,'stage'),output=path.join(root,'out');
  fs.mkdirSync(path.join(stage,'win-unpacked/resources'),{recursive:true});
  fs.mkdirSync(output);
  fs.writeFileSync(path.join(stage,'source-manifest.json'),'{"files":[]}');
  fs.writeFileSync(path.join(stage,'win-unpacked/resources/app.asar'),'synthetic app');
  fs.writeFileSync(path.join(output,'Qunxing-Workbench-0.2.21-Setup.exe'),'synthetic installer');
  await require('./release-evidence.cjs').writeEvidence({stage,output,version:'0.2.21',source:{commit:'a'.repeat(40),clean:true},
    inventoryJSON:'[]',publisher:null,updateSigned:false});
  const report=JSON.parse(fs.readFileSync(path.join(output,'release-evidence.json')));
  const retained=fs.readFileSync(path.join(output,'source-manifest.json'));
  assert.equal(report.sourceManifestSha256,createHash('sha256').update(retained).digest('hex'));
  assert.equal(report.installer.sha256,createHash('sha256').update('synthetic installer').digest('hex'));
  assert.equal(report.windowsPublisherThumbprint,null);
  assert.equal(report.updateManifestSigned,false);
});
