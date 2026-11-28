import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {testDatabase} from './database.mjs';

test('compiled deployment migrates a fresh PostgreSQL and runs with the model gateway closed',async t=>{
  const db=await testDatabase(),{user,password,port:pgPort,host,database}=db.config;
  t.after(()=>db.close());
  const uri=(u,p)=>'postgresql://'+u+':'+encodeURIComponent(p)+'@'+host+':'+pgPort+'/'+database;
  const cwd=fileURLToPath(new URL('../',import.meta.url));
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(path|temp|tmp|systemroot|windir|comspec|pathext|lang)$/i.test(k)));
  execFileSync(process.execPath,['dist/db.js','migrate'],{cwd,windowsHide:true,
    env:{...env,MIGRATION_DATABASE_URL:uri(user,password)},timeout:20000,stdio:'pipe'});
  const runtimePassword=randomBytes(24).toString('hex');
  await db.owner.query("CREATE ROLE test_api LOGIN PASSWORD '"+runtimePassword+"'");
  await db.owner.query('GRANT USAGE ON SCHEMA public TO test_api');
  await db.owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON "user","session",account,verification,"rateLimit" TO test_api');
  const address=createServer().listen(0,'127.0.0.1');await once(address,'listening');
  const port=address.address().port;await new Promise(resolve=>address.close(resolve));
  const secret=randomBytes(32).toString('hex'),base='http://127.0.0.1:'+port;
  const child=spawn(process.execPath,['dist/server.js'],{cwd,windowsHide:true,stdio:['ignore','pipe','pipe'],
    env:{...env,NODE_ENV:'production',AUTH_ORIGIN:'https://synthetic.example',DATABASE_URL:uri('test_api',runtimePassword),
      BETTER_AUTH_SECRET:secret,SMTP_HOST:'127.0.0.1',SMTP_PORT:'1',MAIL_FROM:'test@example.invalid',
      BIND_HOST:'127.0.0.1',PORT:String(port)}});
  const done=once(child,'close');
  let log='';
  child.stdout.on('data',data=>{log+=data;});child.stderr.on('data',data=>{log+=data;});
  try{
    let me;
    for(let i=0;i<150;i++){
      if(child.exitCode!==null)throw Error('Compiled cloud server exited before listen');
      try{me=await fetch(base+'/api/me',{signal:AbortSignal.timeout(500)});break;}catch{await delay(60);}
    }
    assert.equal(me?.status,401);await me.body?.cancel();
    const signIn=await fetch(base+'/sign-in');assert.equal(signIn.status,200);assert.match(await signIn.text(),/登录/);
    const js=await fetch(base+'/account.js');assert.equal(js.status,200);assert.ok((await js.text()).length>0);
    const model=await fetch(base+'/v1/messages',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({model:'synthetic-request-marker',messages:[]})});
    assert.equal(model.status,503);assert.equal((await model.json()).code,'PLATFORM_MODEL_DISABLED');
    assert.equal((await db.owner.query('SELECT COUNT(*)::int AS n FROM platform_request')).rows[0].n,0);
  }finally{
    if(child.exitCode===null && !child.signalCode)child.kill();
    await done;
  }
  assert.match(log,/\/v1\/messages/);
  for(const privateValue of [runtimePassword,secret,'synthetic-request-marker'])assert.ok(!log.includes(privateValue));
});
