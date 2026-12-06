const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {verifyRuntimeManifest, verifyPatchInputs} = require('./verify-runtime-manifest.cjs');
const target = {os: 'win32', arch: 'x64'};

test('runtime verification checks the target, component bytes and license before building', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qx-runtime-test-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const bytes = Buffer.from('synthetic runtime');
  fs.writeFileSync(path.join(dir,'runtime'),bytes);
  fs.writeFileSync(path.join(dir,'license'),'synthetic license');
  const component = {name:'fixture',version:'1',source:'legacy-installer',file:'runtime',license:'license',required:[],
    sha256:createHash('sha256').update(bytes).digest('hex')};
  const manifest = {schema:1,target,components:[component],patches:[]};
  assert.deepEqual(await verifyRuntimeManifest(manifest,target,dir),[component]);
  await assert.rejects(verifyRuntimeManifest(manifest,{os:'darwin',arch:'arm64'},dir),/target/);
  fs.writeFileSync(path.join(dir,'runtime'),'changed');
  await assert.rejects(verifyRuntimeManifest(manifest,target,dir),/digest/);
  fs.writeFileSync(path.join(dir,'runtime'),bytes);
  fs.unlinkSync(path.join(dir,'license'));
  await assert.rejects(verifyRuntimeManifest(manifest,target,dir),/license/);
});

test('dependency overlays reject an unrecognized input package version', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'qx-patch-test-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const pkg = path.join(dir,'example');
  fs.mkdirSync(pkg);
  fs.writeFileSync(path.join(pkg,'runtime.js'),'example');
  const patch = {package:'example',version:'1.0.0',path:'runtime.js',inputSha256:createHash('sha256').update('example').digest('hex')};
  fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name:'example',version:'2.0.0'}));
  assert.throws(()=>verifyPatchInputs([patch],dir),/patch input/);
  fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name:'example',version:'1.0.0'}));
  verifyPatchInputs([patch],dir);
  fs.writeFileSync(path.join(pkg,'runtime.js'),'unrecognized input');
  assert.throws(()=>verifyPatchInputs([patch],dir),/patch input/);
  verifyPatchInputs([{...patch,path:'new.js',inputSha256:null}],dir);
  const overrides=path.join(dir,'overrides');
  fs.mkdirSync(path.join(overrides,'example'),{recursive:true});
  fs.writeFileSync(path.join(overrides,'example/runtime.js'),'verified pnpm result');
  assert.throws(()=>verifyPatchInputs([patch],dir,overrides),/patch input/);
  fs.writeFileSync(path.join(pkg,'runtime.js'),'verified pnpm result');
  verifyPatchInputs([patch],dir,overrides);
  assert.throws(()=>verifyPatchInputs([patch],dir),/patch input/);
  fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name:'example',version:'2.0.0'}));
  assert.throws(()=>verifyPatchInputs([patch],dir,overrides),/patch input/);
});
