const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {claimLauncher,launcherOwnsPipe}=require('./installed-stop.cjs');
const {createModelCredentialStore}=require('./model-credentials.cjs');
const onMac={skip:process.platform!=='darwin'};

test('one host per Mac workspace, immediate release after a crashed supervisor',onMac,async t=>{
  const data=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'qx-lease-'));
  t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
  const child=spawn(process.execPath,['-e',`
    require(process.argv[1]).claimLauncher(process.argv[2]).then(()=>{
      process.send('claimed');
      setInterval(()=>{},10000);
    });
  `,require.resolve('./installed-stop.cjs'),data],{stdio:['ignore','ignore','inherit','ipc']});
  t.after(()=>child.kill());
  const [message]=await once(child,'message');
  assert.equal(message,'claimed');
  assert.equal(await launcherOwnsPipe(data),true);
  await assert.rejects(claimLauncher(data),{code:'EADDRINUSE'});
  const exited=once(child,'exit');
  child.kill('SIGKILL');
  await exited;
  const fresh=await claimLauncher(data);
  fresh.close();
  assert.equal(await launcherOwnsPipe(data),false);
});

test('Mac credentials use OS ciphertext and fail closed when the Keychain is locked',onMac,async t=>{
  const data=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'qx-vault-'));
  t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
  let unlocked=false;
  const fake='sk-test-local-only-synthetic';
  const safeStorage={
    isEncryptionAvailable:()=>unlocked,
    encryptString:value=>{assert.equal(value,fake);return Buffer.from('simulated-system-ciphertext');},
    decryptString:bytes=>{assert.equal(bytes.toString(),'simulated-system-ciphertext');return fake;}
  };
  const make=()=>createModelCredentialStore({dataParent:data,safeStorage});
  let keychainChecks=0;
  const emptyStore=createModelCredentialStore({dataParent:data,safeStorage:{
    isEncryptionAvailable:()=>{keychainChecks++;return false;}
  }});
  assert.equal((await emptyStore.status()).status,'empty');
  assert.equal(keychainChecks,0);
  assert.equal((await make().save(fake)).status,'unavailable');
  unlocked=true;
  assert.equal((await make().save(fake)).status,'saved');
  assert.equal(fs.readFileSync(path.join(data,'model-credentials/deepseek.bin'),'utf8'),'simulated-system-ciphertext');
  assert.equal((await make().withSecret(value=>assert.equal(value,fake))).status,'saved');
  unlocked=false;
  assert.equal((await make().status()).status,'unavailable');
});
