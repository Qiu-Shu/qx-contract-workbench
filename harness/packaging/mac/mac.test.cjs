const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {createMacUpdateController} = require('./mac-updates.cjs');
const {portableConfig} = require('./native_payload.cjs');
const {nativeHost} = require('./build.cjs');
test('the built plist must register the callback only for an account-enabled app',()=>{
  const {personalProtocols,verifyProtocols}=require('./build.cjs');
  const enabled={CFBundleURLTypes:[{CFBundleURLSchemes:personalProtocols(true)[0].schemes}]};
  assert.deepEqual(personalProtocols(false),[]);
  assert.equal(enabled.CFBundleURLTypes[0].CFBundleURLSchemes[0],'cn.tingxu.lawyer');
  verifyProtocols(enabled,true);verifyProtocols({},false);
  assert.throws(()=>verifyProtocols({},true));
  assert.throws(()=>verifyProtocols(enabled,false));
});
const template = require('../payload-config/portable.json');
const sha512 = Buffer.alloc(64).toString('base64');
const update = {version:'1.2.4',files:[{url:'Tingxu-1.2.4-mac-arm64.zip',sha512}]};
function fixture(overrides={}) {
  const events = [];
  const updater = Object.assign(new EventEmitter(), {
    checkForUpdates:async()=>({isUpdateAvailable:true,updateInfo:update}),
    downloadUpdate:async()=>[],
    quitAndInstall:()=>{events.push('squirrel');},
  },overrides.updater);
  const controller = createMacUpdateController({version:'1.2.3',updater,confirmInstall:async()=>{events.push('confirm');return true;},
    prepareInstall:async()=>{events.push('stop');},recoverInstall:async()=>{events.push('restore');},...overrides.options});
  return {events,updater,controller};
}
test('Mac portable config keeps legal/tools and relocates bundled Chromium, data and launchers',()=>{
  const result = portableConfig(template,'@APP@/runtime/browser/chromium-x/Chromium');
  const plugins = result.flatMap(row=>row.insert || []);
  assert.ok(!plugins.some(p=>['qx-windows','qx-agent-desktop'].includes(p.id)));
  assert.equal(plugins.find(p=>p.id==='qx-legal').config.command,'@APP@/runtime/python/bin/python3');
  assert.equal(plugins.find(p=>p.id==='qx-materials').config.cwd,'@DATA@/workspace');
  assert.equal(plugins.find(p=>p.id==='qx-scrapling').config.args.at(-1),'@APP@/runtime/browser/chromium-x/Chromium');
  assert.ok(JSON.stringify(result).replaceAll('@APP@','/Applications/庭序 律师 AI.app').includes('file:///Applications/'));
  assert.ok(JSON.stringify(template).includes('qx-windows'));
  assert.throws(()=>portableConfig(template,'/tmp/dev-browser'));
  assert.throws(()=>nativeHost('win32','arm64'));
  assert.throws(()=>nativeHost('darwin','x64'));
  nativeHost('darwin','arm64');
});
test('full native update waits for confirmation and ordered backend handoff',async()=>{
  const {updater,controller:c,events} = fixture();
  assert.equal(updater.autoInstallOnAppQuit,false);
  assert.equal(updater.disableDifferentialDownload,true);
  assert.equal((await c.check()).phase,'available');
  assert.equal((await c.download()).phase,'downloaded');
  assert.equal((await c.install()).phase,'installing');
  assert.deepEqual(events,['confirm','stop','squirrel']);
  updater.emit('error',new Error('sensitive details'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(events,['confirm','stop','squirrel','restore']);
  assert.equal(c.state().ready,false);
  assert.equal((await c.check()).phase,'error');
  assert.ok(!c.state().error.includes('sensitive'));
});
test('declining and a failed host shutdown never initiate native install',async()=>{
  const {controller:c,events} = fixture({options:{confirmInstall:async()=>false}});
  await c.check();await c.download();
  assert.equal((await c.install()).phase,'downloaded');
  assert.deepEqual(events,[]);
  const failed = fixture({options:{prepareInstall:async()=>{throw Error('busy');}}});
  await failed.controller.check();await failed.controller.download();
  assert.equal((await failed.controller.install()).phase,'error');
  assert.deepEqual(failed.events,['confirm','restore']);
});
test('cancellation resets progress state and invalid/x64 metadata cannot download',async()=>{
  const {controller:c} = fixture({updater:{downloadUpdate:token=>new Promise((resolve,reject)=>token.onCancel(()=>reject(Error('cancelled'))))}});
  await c.check();const pending = c.download();
  assert.equal(c.cancel().phase,'cancelling');
  assert.equal((await pending).phase,'available');
  for(const files of [[{url:'x-x64.zip',sha512}],[{url:'x-arm64.zip',sha512:'bad'}], [...update.files,...update.files]]) {
    const {controller:invalid} = fixture({updater:{checkForUpdates:async()=>({isUpdateAvailable:true,updateInfo:{...update,files}})}});
    assert.equal((await invalid.check()).phase,'error');
    assert.equal((await invalid.download()).phase,'error');
  }
});
