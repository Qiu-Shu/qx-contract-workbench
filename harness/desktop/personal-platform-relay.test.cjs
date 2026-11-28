const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {startPlatformRelay}=require('./personal-platform-relay.cjs');
const {platformConnection,platformArgs}=require('./personal-platform-runtime.cjs');
const {personalAuth}=require('./personal-auth.cjs');
const {openProfiles}=require('./personal-profiles.cjs');

test('only the selected model and scoped capability reach the personal API',async t=>{
  const id=randomUUID(),model='synthetic',calls=[];
  let active=true,status=200;
  const relay=await startPlatformRelay({origin:'https://account.example',model,maxBytes:200,
    authorize:async()=>active?'session=synthetic':null,request:async(url,init)=>{
      calls.push({url,init});
      return new Response(status===200?(init.method==='POST'?'data: hello\n\n':'{"status":"settled"}'):'sensitive-error',
        {status,headers:{'set-cookie':'private','content-type':init.method==='POST'?'text/event-stream':'application/json'}});
    }});
  t.after(()=>relay.close());
  const {model:chosen,url,token}=platformConnection(relay.env);
  assert.equal(chosen,model);
  const auth={authorization:'Bearer '+token};
  const post=(body={},headers={},route='/v1/messages')=>fetch(url+route,{method:'POST',
    headers:{...auth,'content-type':'application/json','idempotency-key':id,cookie:'forged','x-api-key':'forged',...headers},
    body:JSON.stringify({model,stream:true,...body})});
  const success=await post();
  assert.equal(await success.text(),'data: hello\n\n');
  assert.equal(success.headers.get('set-cookie'),null);
  assert.equal(calls[0].url,'https://account.example/v1/messages');
  assert.deepEqual(calls[0].init.headers,{cookie:'session=synthetic',origin:'https://account.example',
    'content-type':'application/json','anthropic-version':'2023-06-01','idempotency-key':id});
  assert.equal(calls[0].init.redirect,'error');
  assert.equal((await post({model:'other'})).status,400);
  assert.equal((await post({}, {'idempotency-key':'bad'})).status,400);
  assert.equal((await post({messages:['z'.repeat(200)]})).status,413);
  assert.equal((await post({}, {origin:'http://renderer'})).status,403);
  assert.equal((await post({}, {authorization:'Bearer stale'})).status,403);
  assert.equal((await post({}, {},'/api/auth/sign-out')).status,404);
  assert.equal(calls.length,1);
  const lookup=await fetch(url+'/api/model-requests/'+id,{headers:auth});
  assert.equal((await lookup.json()).status,'settled');
  active=false;assert.equal((await post()).status,403);
  active=true;status=409;
  const conflict=await post();assert.equal(conflict.status,409);assert.equal(await conflict.text(),'');
  await relay.close();
  await assert.rejects(post());
});

test('platform selection needs a verified entitled account, survives offline restart and remains per-profile',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qx-platform-profile-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  await openProfiles(root).signIn({id:'lawyer-A'},Buffer.from('encrypted').toString('base64'),true,async()=>{},async()=>{});
  let network=true,eligible=false,subject='lawyer-A',stops=0;
  const make=(origin='https://account.example')=>personalAuth({origin,profiles:openProfiles(root),
    sessionCipher:{unseal:async()=>'protected-cookie'},stop:async()=>{stops++;},restart:async()=>{},
    request:async url=>{
      if(!network)throw Error('offline');
      assert.equal(url,'https://account.example/api/me');
      return Response.json({status:'authenticated',user:{id:subject,displayName:'测试账号'},platformModelEnabled:eligible,platformModel:'synthetic'});
    }});
  assert.equal(await make().modelEnvironment(),null);
  await assert.rejects(make().setModel('synthetic'));
  eligible=true;await assert.rejects(make().setModel('wrong'));
  await make().setModel('synthetic');assert.equal(stops,1);
  const localBuild=make(null),localEnv=await localBuild.modelEnvironment();
  const unavailable=await fetch(localEnv.QX_PLATFORM_RELAY_URL+'/api/model-requests/'+randomUUID(),
    {headers:{authorization:'Bearer '+localEnv.QX_PLATFORM_RELAY_TOKEN}});
  assert.equal(unavailable.status,503);await localBuild.closeRelay();
  network=false;
  const reopened=make(),env=await reopened.modelEnvironment();
  t.after(()=>reopened.closeRelay());
  const {url,token}=platformConnection(env);
  const read=()=>fetch(url+'/api/model-requests/'+randomUUID(),{headers:{authorization:'Bearer '+token}});
  assert.equal((await reopened.view()).status,'expired');
  assert.equal((await read()).status,503);
  network=true;subject='lawyer-B';assert.equal((await read()).status,403);
  network=false;await reopened.setModel(null);
  assert.equal(await make().modelEnvironment(),null);
  assert.ok(!fs.readFileSync(path.join(root,'.local/personal-profiles.json'),'utf8').includes('protected-cookie'));
});

test('the Harness overlay contains only plugin and model selection and leaves BYOK profile untouched',t=>{
  const data=fs.mkdtempSync(path.join(os.tmpdir(),'qx-platform-overlay-'));
  t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
  fs.mkdirSync(path.join(data,'.local'));
  const payload=path.resolve(__dirname,'..');
  assert.deepEqual(platformArgs(payload,data,null),['web']);
  assert.equal(platformConnection({}),null);
  assert.throws(()=>platformConnection({QX_PLATFORM_MODEL:'remote'}));
  const args=platformArgs(payload,data,'synthetic');
  assert.deepEqual(args.slice(0,3),['--profile','web','--patch']);
  const rows=JSON.parse(fs.readFileSync(args[3],'utf8'));
  assert.equal(rows[0].insert[0].id,'qx-personal-platform');
  assert.deepEqual(rows[1],{id:'agent-default-model',config:{provider:'qx-personal-platform',model:'synthetic'}});
});

test('recent send intents stay visible after an absent cloud row or expired session',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qx-unconfirmed-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  await openProfiles(root).signIn({id:'owner'},Buffer.from('sealed').toString('base64'),true,async()=>{},async()=>{});
  const id=randomUUID(),local={requestId:id,sessionId:'test-session',createdAt:1};
  let state='missing',count=0;
  const open=()=>personalAuth({origin:'https://account.example',profiles:openProfiles(root),
    readCalls:()=>[local],sessionCipher:{unseal:async()=>'cookie'},request:async(url,init)=>{
      assert.equal(init.method,'GET');
      if(url.endsWith('/api/me'))return state==='expired'?new Response(null,{status:401}):
        Response.json({status:'authenticated',user:{id:'owner',displayName:'合成'}});
      count++;assert.ok(url.endsWith('/api/model-requests/'+id));
      return state==='missing'?Response.json({code:'UNKNOWN_REQUEST'},{status:404}):
        Response.json({requestId:id,status:'reconciliation_required',charged:null});
    }});
  assert.deepEqual(await open().recentCalls(),[{...local,status:'unconfirmed'}]);
  state='known';assert.deepEqual(await open().recentCalls(),[{...local,status:'reconciliation_required',charged:null}]);
  state='expired';assert.deepEqual(await open().recentCalls(),[{...local,status:'unconfirmed'}]);
  assert.equal(count,2);
});
