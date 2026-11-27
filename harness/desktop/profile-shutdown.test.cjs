const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {stopInstalledHost}=require('./installed-stop.cjs');
const {runtimePaths}=require('./platform-runtime.cjs');

test('a failed or unfinished child shutdown blocks an account switch even after the launcher exits',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qx-stop-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'.local'));
  for(const [phase,confirmed,allowed] of [['stopping',false,false],['stopped',false,false],['stopped',true,true]]){
    fs.writeFileSync(path.join(root,'.local/host-state.json'),JSON.stringify({phase,shutdownReceiptRequired:true,shutdownConfirmed:confirmed}));
    const stop=stopInstalledHost(root,{confirmedTree:true});
    if(allowed)await stop;else await assert.rejects(stop,/未确认/);
  }
});
test('bundled programs resolve from resources on Windows and macOS',()=>{
  assert.equal(runtimePaths('resources','win32').node,path.join('resources','runtime','node.exe'));
  assert.equal(runtimePaths('resources','darwin').python,path.join('resources','runtime','python','bin','python3'));
  assert.equal(runtimePaths('resources','darwin').node,path.join('resources','runtime','node'));
});
