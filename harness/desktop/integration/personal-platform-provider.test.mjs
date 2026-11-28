import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {listPlatformCalls} from './personal-platform-calls.cjs';
import {isAgentLoopRequest, markAgentLoopRequest, createUserMessage} from '@deepseek-ai/dsh-llm';
import {installPlatformProvider, name} from './personal-platform-provider.mjs';
import {withPlatformHarness} from '../testing/personal-platform-harness.mjs';

const model = 'deepseek-v4-flash';
const token = 'synthetic-relay-credential';
const prompt = {kind:'user',rpcId:'synthetic-prompt-1'};
function setup(origin,home) {
  const hooks = new Map();
  let adapter, definition;
  const session = {id:'case-session', requestHeader:()=>({config:{provider:name,model}})};
  const boundary = {openTurnStartSeq:2,lastStepStartSeq:3,lastStepBoundary:{kind:'start',seq:3}};
  let intent;
  const ctx = {
    on:(key,handler)=>hooks.set(key,handler),
    llm:{registerAdapter:([provider],value)=>{assert.equal(provider,name);adapter=value;}},
    agents:{turnBoundaryOf:()=>boundary},
    sessions:{get:id=>id===session.id?session:undefined,flush:async()=>{}},
    sessionProjections:{register:async def=>{definition=def;intent=def.init();return {stateOf:()=>intent};}}
  };
  async function start() {
    await installPlatformProvider(ctx,{QX_PLATFORM_RELAY_URL:origin,QX_PLATFORM_RELAY_TOKEN:token,QX_PLATFORM_MODEL:model,DSH_HOME:home});
  }
  function event(type,data){intent=definition.apply(intent,{type,data});}
  async function stream({marked=true,sessionId=session.id,purpose,signal}={}) {
    const prepared = await adapter.prepareCall(name,model,signal);
    const original = {provider:name,model,sessionId,purpose,signal,
      messages:[createUserMessage({source:prompt,content:[{type:'text',text:'合成合同'}]})]};
    if(marked)markAgentLoopRequest(original);
    assert.equal(isAgentLoopRequest(original),marked);
    // The official runtime may project attachments into a new options object before adapter dispatch.
    const chunks=[];
    for await (const chunk of hooks.get('llm/stream')(original,()=>prepared.stream({...original}))) chunks.push(chunk);
    return chunks;
  }
  return {start,event,stream,boundary,session,adapter:()=>adapter,hooks};
}

function syntheticSse(skill=false) {
  const events=[['message_start',{message:{id:'local',model,role:'assistant',content:[],usage:{input_tokens:1,output_tokens:0}}}],
    ['content_block_start',{index:0,content_block:skill?{type:'tool_use',id:'load-review',name:'skill',input:{}}:{type:'text',text:''}}],
    ['content_block_delta',{index:0,delta:skill?{type:'input_json_delta',partial_json:'{"name":"qx-contract-review"}'}:{type:'text_delta',text:'人工核对'}}],['content_block_stop',{index:0}],
    ['message_delta',{delta:{stop_reason:skill?'tool_use':'end_turn'},usage:{output_tokens:2}}],['message_stop',{}]];
  return events.map(([type,data])=>'event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n').join('');
}
async function relay(t) {
  const home=await mkdtemp(join(tmpdir(),'platform-call-test-'));t.after(()=>rm(home,{recursive:true,force:true}));
  let status=404, bodyForStatus, failAfterPost=false,requestSkill=false,held;
  const requests=[];
  const server=createServer(async(req,res)=>{
    let body='';for await(const part of req)body+=part;
    requests.push({method:req.method,path:req.url,key:req.headers['idempotency-key'],auth:req.headers.authorization,body});
    if(req.method==='GET'){
      res.writeHead(status,{'content-type':'application/json'});
      res.end(JSON.stringify(bodyForStatus??(status===404?{code:'UNKNOWN_REQUEST'}:{requestId:req.url.split('/').at(-1),status:'reconciliation_required'})));return;
    }
    if(held){held.resolve();return;}
    if(failAfterPost){status=200;res.destroy();return;}
    res.writeHead(200,{'content-type':'text/event-stream'});res.end(syntheticSse(requestSkill));requestSkill=false;
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return {origin:'http://127.0.0.1:'+server.address().port,home,requests,loadSkill:()=>{requestSkill=true;},holdResponse:()=>{held=Promise.withResolvers();return held.promise;},loseResponse:()=>{failAfterPost=true;},setStatus:(value,body)=>{status=value;bodyForStatus=body;}};
}
test('official Messages adapter scopes each foreground step and reuses its durable key for retries',async t=>{
  const local=await relay(t),h=setup(local.origin,local.home);await h.start();
  h.event('turn/start',{turn:1});h.event('user/message',{source:prompt});
  const chunks=await h.stream();
  assert.ok(chunks.some(c=>c.type==='text-delta'&&c.text==='人工核对'));
  const [check,post]=local.requests;
  assert.match(check.path,/^\/api\/model-requests\/[a-f0-9-]{36}$/);
  assert.equal(post.path,'/v1/messages');assert.equal(post.key,check.path.split('/').at(-1));
  assert.equal(post.auth,'Bearer '+token);assert.equal(check.auth,post.auth);assert.equal(JSON.parse(post.body).model,model);
  local.setStatus(200);await assert.rejects(h.stream(),error=>error.message.includes(post.key)&&error.message.includes('待核对'));assert.equal(local.requests.at(-1).path,check.path);
  local.setStatus(404,{code:'ROUTE_MISSING'});await assert.rejects(h.stream(),error=>error.message.includes(post.key));
  local.setStatus(503);await assert.rejects(h.stream());assert.equal(local.requests.filter(r=>r.method==='POST').length,1);
  local.setStatus(404);h.boundary.lastStepStartSeq=14;h.boundary.lastStepBoundary.seq=14;
  await h.stream();assert.notEqual(local.requests.at(-1).key,post.key);
});
test('background, stale or unmarked calls never reach a relay, even with a matching session',async t=>{
  const local=await relay(t),h=setup(local.origin,local.home);await h.start();
  h.event('turn/start',{turn:1});h.event('user/message',{source:{kind:'qx-content-watch'}});
  await assert.rejects(h.stream());
  h.event('user/message',{source:prompt});
  await assert.rejects(h.stream({marked:false}));await assert.rejects(h.stream({purpose:'compaction'}));
  await assert.rejects(h.stream({sessionId:'unbound'}));
  h.boundary.lastStepBoundary.kind='end';await assert.rejects(h.stream());
  h.boundary.lastStepBoundary.kind='start';h.event('turn/start',{turn:2});await assert.rejects(h.stream());
  await assert.rejects(h.adapter().prepareCall(name,'different-model'));
  assert.equal(local.requests.length,0);
});
test('only a relay on a literal loopback port can receive platform requests',async()=>{
  for(const origin of ['https://example.org','http://127.0.0.1:88/path','http://user@127.0.0.1:88'])
    await assert.rejects(setup(origin).start());
});

test('a lost provider response checks the same request and returns a safe reference',async t=>{
  const local=await relay(t),h=setup(local.origin,local.home);await h.start();
  h.event('turn/start',{turn:1});h.event('user/message',{source:prompt});local.loseResponse();
  await assert.rejects(h.stream(),error=>error.message.includes('待核对')&&error.message.includes(local.requests[1].key)&&!error.message.includes(token));
  assert.deepEqual(local.requests.map(r=>r.method),['GET','POST','GET']);
  assert.equal(local.requests[0].path,local.requests[2].path);
  local.setStatus(404);
  const restored=setup(local.origin,local.home);await restored.start();
  restored.event('turn/start',{turn:1});restored.event('user/message',{source:prompt});
  await assert.rejects(restored.stream(),error=>error.message.includes('待核对')&&error.message.includes(local.requests[1].key));
  assert.deepEqual(local.requests.map(r=>r.method),['GET','POST','GET','GET']);
  const calls=listPlatformCalls(local.home);
  assert.equal(calls.length,1);assert.equal(calls[0].requestId,local.requests[1].key);assert.equal(calls[0].sessionId,'case-session');
});

test('separate processes atomically claim a durable intent; recent listing opens an existing profile read-only',async t=>{
  const local=await relay(t);
  assert.deepEqual(listPlatformCalls(local.home),[]);assert.deepEqual(await readdir(local.home),[]);
  const key='f15548b8-ca45-5d9e-9a3e-6385fa3b8c74';
  const moduleURL=new URL('./personal-platform-calls.cjs',import.meta.url).href;
  const run=async()=>{
    const js="import {claimPlatformCall} from "+JSON.stringify(moduleURL)+";console.log(claimPlatformCall(process.argv[1],process.argv[2],'synthetic-session'));";
    const child=spawn(process.execPath,['--input-type=module','-e',js,local.home,key],{windowsHide:true,stdio:['ignore','pipe','pipe']});
    let output='',diagnostic='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>diagnostic+=b);
    assert.equal((await once(child,'close'))[0],0,diagnostic);
    return output.trim();
  };
  assert.deepEqual((await Promise.all([run(),run(),run()])).sort(),['false','false','true']);
  assert.equal(await run(),'false');
  assert.deepEqual(Object.keys(listPlatformCalls(local.home)[0]).sort(),['createdAt','requestId','sessionId']);
});

test('production platform patch delivers a web session user step through the official Harness agent',async t=>{
  const local=await relay(t);
  local.loadSkill();
  await withPlatformHarness({relayUrl:local.origin,relayToken:token,model,contractSkill:true},async({prompt,reopenAndReplay})=>{
    const turn=await prompt('核对虚构采购合同付款条款。');
    assert.equal(turn.text,'人工核对',JSON.stringify(turn.events.filter(e=>e.type==='turn/end').map(e=>e.data)));
    const receipt=turn.events.find(e=>e.type==='tool/result'&&e.data.message.toolCallId==='load-review')?.data.message;
    assert.ok(receipt&&!receipt.isError,JSON.stringify(receipt));
    assert.match(JSON.stringify(receipt.content),/合同审查/);
    assert.equal(new Set(local.requests.filter(r=>r.method==='POST').map(r=>r.key)).size,2);
    local.setStatus(200);
    const restored=await reopenAndReplay(turn,'核对虚构采购合同付款条款。');
    assert.equal(restored.filter(e=>e.type==='step/start').length,2);
    assert.equal(restored.filter(e=>e.type==='assistant/message').length,2);
    assert.equal(local.requests.filter(r=>r.method==='POST').length,2);
  });
});

test('killed real Harness retains an accepted request before the first response and a restored cloud has no row',async t=>{
  const local=await relay(t);
  const accepted=local.holdResponse(),text='检查一项合成付款条件。';
  await withPlatformHarness({relayUrl:local.origin,relayToken:token,model,dshHome:local.home},async({submit,reopenAndReplay})=>{
    const turn=await submit(text);
    await Promise.race([accepted,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('Relay never received a POST')),10000);timer.unref();})]);
    const [sent]=listPlatformCalls(local.home);
    assert.equal(sent.requestId,local.requests.find(r=>r.method==='POST').key);
    assert.equal(sent.sessionId,turn.sessionId);
    local.setStatus(404);
    const events=await reopenAndReplay(turn,text);
    assert.equal(events.filter(e=>e.type==='step/start').length,1);
    assert.equal(local.requests.filter(r=>r.method==='POST').length,1);
    assert.deepEqual(listPlatformCalls(local.home),[sent]);
  });
});

