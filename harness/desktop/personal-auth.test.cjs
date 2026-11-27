const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os=require('node:os'),path=require('node:path');
const {cloudOrigin,callbackToken,personalAuth}=require('./personal-auth.cjs');
const {openProfiles}=require('./personal-profiles.cjs');

test('cloud config accepts an exact HTTPS origin or loopback; callback is the exact desktop endpoint',()=>{
  assert.equal(cloudOrigin('https://personal.example'),'https://personal.example');
  assert.equal(cloudOrigin('http://127.0.0.1:3800'),'http://127.0.0.1:3800');
  assert.throws(()=>cloudOrigin('http://example.test'));
  assert.equal(callbackToken('cn.tingxu.lawyer://auth/callback#token=synthetic'),'synthetic');
  assert.equal(callbackToken('cn.tingxu.lawyer://auth/other#token=synthetic'),null);
});

test('expiry and cloud errors leave the local account active; explicit offline logout closes it',async t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qx-auth-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  let time=1,network=true,exchange=0;
  const sealed=Buffer.from('opaque-cipher');
  const safeStorage={isAsyncEncryptionAvailable:async()=>true,isEncryptionAvailable:()=>true,
    encryptStringAsync:async c=>{assert.equal(c,'cookie=private');return sealed;},
    decryptStringAsync:async c=>{assert.deepEqual(c,sealed);return {result:'cookie=private'};}};
  const urls=[];
  const open=()=>personalAuth({origin:'https://personal.example',profiles:openProfiles(temp),safeStorage,
    sessionCipher:{seal:safeStorage.encryptStringAsync,unseal:async c=>(await safeStorage.decryptStringAsync(c)).result},
    now:()=>time,createClient:()=>({requestAuth:async()=>{},authenticate:async()=>{exchange++;},getCookie:()=>'cookie=private'}),
    decide:async()=>'bind',stop:async()=>{},restart:()=>{},request:async(url,init)=>{
      urls.push(url);
      assert.equal(init.headers.cookie,'cookie=private');
      if(!network)return new Response(null,{status:503});
      return Response.json({status:'authenticated',user:{id:'A',displayName:'甲律师'},platformModelEnabled:false});
    }});
  const link='cn.tingxu.lawyer://auth/callback#token=synthetic';
  let a=open();
  assert.equal(await a.complete(link),false);
  await a.begin();time+=300001;
  assert.equal(await a.complete(link),false);
  assert.equal(exchange,0);
  a=open();await a.begin();assert.equal(await a.complete(link),true);assert.equal(await a.complete(link),false);
  assert.equal(exchange,1);
  assert.doesNotMatch(fs.readFileSync(path.join(temp,'.local/personal-profiles.json'),'utf8'),/cookie=private/);
  assert.equal((await open().view()).status,'authenticated');
  network=false;
  assert.equal((await open().view()).status,'expired');
  assert.equal(openProfiles(temp).active().accountUserId,'A');
  assert.deepEqual(await open().signOut(),{revoked:false});
  assert.equal(openProfiles(temp).active().accountUserId,null);
  assert.equal(openProfiles(temp).session(),null);
  assert.ok(urls.every(url=>url.endsWith('/api/me')||url.endsWith('/api/auth/sign-out')));
});
