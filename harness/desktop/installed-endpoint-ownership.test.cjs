const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const http=require('node:http'),net=require('node:net'),{once}=require('node:events');
const {claimLauncher,hostPipe,readControl,stopRuntime,restartRuntime}=require('./installed-stop.cjs');
const {inspectHost,readRuntime}=require('./installed-runtime.cjs');

async function endpoints(t){
  const data=fs.mkdtempSync(path.join(os.tmpdir(),'qx-host-owner-')),local=path.join(data,'.local');
  fs.mkdirSync(local);t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
  const received=[];
  const server=http.createServer((req,res)=>{
    received.push(req.url);
    if(req.method==='POST')res.writeHead(409).end();
    else if(req.url==='/status')res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({launcherPid:process.pid}));
    else res.writeHead(200,{'content-type':'text/html'}).end('synthetic site');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(done=>server.close(done)));
  const port=server.address().port,base='http://127.0.0.1:'+port;
  const record={url:base+'/?token=synthetic',port,hostPid:process.pid,launcherPid:process.pid,controlProtocol:1,controlUrl:base+'/stop',controlToken:'synthetic'};
  function write(changes={}){fs.writeFileSync(path.join(local,'runtime.json'),JSON.stringify({...record,...changes}));}
  return {data,received,write};
}

test('a recycled PID and UI port receive no requests without a workspace launcher',async t=>{
  const f=await endpoints(t);f.write();
  assert.equal(await readRuntime(f.data),null);
  assert.equal((await inspectHost(f.data)).runtime,null);
  assert.deepEqual(f.received,[]);
});

test('a replacement workspace lease never authorizes the previous control or UI address',async t=>{
  const f=await endpoints(t),first=await claimLauncher(f.data);
  const previous=first.generation;await first.close();
  const next=await claimLauncher(f.data);t.after(()=>next.close());
  f.write({launcherGeneration:previous,hostPid:null});
  assert.equal(await readControl(f.data),null);
  f.write({launcherGeneration:previous});
  assert.equal((await inspectHost(f.data)).runtime,null);
  assert.deepEqual(f.received,[]);
  f.write({launcherGeneration:next.generation});
  const current=await inspectHost(f.data);
  assert.ok(current.runtime);assert.ok(current.control);assert.equal(current.launcherAlive,true);
});

test('a legacy silent Windows launcher must own its control port before credentials are sent',{skip:process.platform!=='win32'},async t=>{
  const f=await endpoints(t),pipe=net.createServer(socket=>socket.end());
  pipe.listen(hostPipe(f.data));await once(pipe,'listening');t.after(()=>new Promise(done=>pipe.close(done)));
  const child=require('node:child_process').spawn(process.execPath,['-e',`
    const s=require('node:http').createServer((req,res)=>{process.send('request');res.writeHead(404).end()});
    s.listen(0,'127.0.0.1',()=>process.send(s.address().port));
  `],{windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
  t.after(()=>child.kill());
  const [foreignPort]=await once(child,'message');let foreignHits=0;child.on('message',()=>foreignHits++);
  f.write({controlUrl:'http://127.0.0.1:'+foreignPort+'/stop'});
  const stale=await inspectHost(f.data);
  assert.equal(stale.runtime,null);assert.equal(stale.control,null);assert.deepEqual(f.received,[]);assert.equal(foreignHits,0);
  f.write({launcherPid:child.pid,hostPid:null,controlUrl:'http://127.0.0.1:'+foreignPort+'/stop'});
  assert.equal(await readControl(f.data),null);
  assert.equal(foreignHits,0,'the owner of a recycled control port does not own the workspace pipe');
  f.write();
  const genuine=await inspectHost(f.data);
  assert.ok(genuine.control);assert.ok(genuine.runtime);
});

test('stop and retry recheck the lease after a previous status probe',async t=>{
  const f=await endpoints(t),lease=await claimLauncher(f.data);
  f.write({launcherGeneration:lease.generation});
  const old=await readControl(f.data);assert.ok(old);await lease.close();f.received.length=0;
  const next=await claimLauncher(f.data);t.after(()=>next.close());
  await assert.rejects(stopRuntime(old,f.data));await assert.rejects(restartRuntime(old,f.data));
  assert.deepEqual(f.received,[]);
});
