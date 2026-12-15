const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {verifySources}=require('./verify-stage.cjs');
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qx-release-input-'));
  for(const folder of ['base','win-unpacked']){fs.mkdirSync(path.join(root,folder));fs.writeFileSync(path.join(root,folder,'dependency.txt'),'immutable synthetic dependency');}
  fs.writeFileSync(path.join(root,'source-manifest.json'),JSON.stringify({files:[],generated:[]}));
  t.after(()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('qx-release-input-'));fs.rmSync(root,{recursive:true,force:true});});
  return root;
}
test('clean inherited release files pass the input gate',async t=>{await verifySources(fixture(t));});
test('test-generated files cannot silently enter an installer',async t=>{const root=fixture(t);fs.writeFileSync(path.join(root,'win-unpacked','generated.pyc'),'test artifact');await assert.rejects(verifySources(root),/unexpected files/);});
test('modified inherited dependencies cannot bypass the source manifest',async t=>{const root=fixture(t);fs.writeFileSync(path.join(root,'win-unpacked','dependency.txt'),'modified');await assert.rejects(verifySources(root),/dependency or generated file changed/);});

test('a locked Harness replaces only bootstrap node_modules and rejects stray or modified dependencies',async t=>{
  const root=fixture(t),prefix='resources/workbench/node_modules/';
  for(const folder of ['base','win-unpacked'])fs.mkdirSync(path.join(root,folder,prefix),{recursive:true});
  fs.writeFileSync(path.join(root,'base',prefix,'obsolete'),'legacy');
  const current=path.join(root,'win-unpacked',prefix,'new');
  fs.writeFileSync(current,'rc2');
  const {hash}=require('./incremental-package.cjs');
  const harness={inputs:[{source:'dependency.txt',sha256:await hash(path.join(root,'base/dependency.txt'))}],files:[{target:prefix+'new',sha256:await hash(current)}]};
  const check=()=>verifySources(root,undefined,path.join(root,'base'));
  fs.writeFileSync(path.join(root,'source-manifest.json'),JSON.stringify({files:[],generated:[],harness}));
  await check();
  fs.writeFileSync(current,'modified');
  await assert.rejects(check,/dependency or generated file changed/);
  fs.writeFileSync(current,'rc2');
  fs.writeFileSync(current+'.extra','extra');
  await assert.rejects(check,/unexpected files/);
  fs.writeFileSync(path.join(root,'base/dependency.txt'),'modified input');
  await assert.rejects(check,/Source changed/);
});
