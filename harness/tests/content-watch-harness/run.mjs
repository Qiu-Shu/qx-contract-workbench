// Real pinned Harness, HTTP routes, agent loop and durable sessions.
// Content API and model replies are explicitly synthetic; no real credentials are read.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url)),root=path.resolve(here,'../..');
const [nodeMajor,nodeMinor,nodePatch]=process.versions.node.split('.').map(Number);
assert.ok(nodeMajor>26||nodeMajor===26&&(nodeMinor>13||nodeMinor===13&&nodePatch>=1)||nodeMajor===24&&(nodeMinor>22||nodeMinor===22&&nodePatch>=3),'Harness requires Node ^24.22.3 or >=26.13.1');
const localModules=path.join(root,'node_modules');
const modules=process.env.QX_TEST_HARNESS_MODULES||(existsSync(path.join(localModules,'@deepseek-ai/dsh/package.json'))?localModules:path.resolve(root,'../.local/content-watch-harness-runtime/node_modules'));
const binary=path.join(modules,'@deepseek-ai/dsh/lib/bin.js');
assert.equal(JSON.parse(await fs.readFile(path.join(modules,'@deepseek-ai/dsh/package.json'),'utf8')).version,'0.3.0-rc.2');
// Match the checked-in pnpm lock: the adapter relies on Cordis Context.root.
assert.equal(JSON.parse(await fs.readFile(path.join(modules,'@deepseek-ai/cordis/package.json'),'utf8')).version,'4.2.0','Use the repository-locked Cordis version');
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'qx-content-harness-'));
const workspace=path.join(temp,'workspace'),home=path.join(temp,'home'),profile=path.join(home,'profiles/web'),stateDir=path.join(temp,'content-watch');
const reportPath=process.env.QX_CONTENT_HARNESS_REPORT||path.join(root,'.local/checks/content-watch-harness',new Date().toISOString().replaceAll(/[:.]/g,'-')+'.json');
const sessionId='qx-content-watch',fakeToken='synthetic-content-harness-token';
const report={startedAt:new Date().toISOString(),runtime:'@deepseek-ai/dsh 0.3.0-rc.2',node:process.version,
  data:'synthetic content and synthetic model; real local Harness and application modules',realProviderRequests:0,checks:[]};
const requests=[],modelRequests=[];let generation=1,child,base,hostTail='',cookies=new Map();
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const scrub=text=>String(text).replace(/([?&]token=)[^\s"'<>]+/g,'$1[REDACTED]');
const phase=name=>console.log(JSON.stringify({phase:name}));
const check=(name,evidence={})=>{report.checks.push({name,...evidence});phase(name);};
// The fixture posts must predate collection even if serving a request crosses a second.
const fixturePublishedAt=Math.floor(Date.now()/1000)-60;
const note=id=>({id,title:'合成劳动争议选题 '+id,desc:'合成正文：企业负责人关注劳动关系变更中的沟通问题。',type:'normal',
  user:{nickname:'合成作者'},liked_count:'88',comments_count:'9',collected_count:'12',shared_count:'1',timestamp:fixturePublishedAt,time:fixturePublishedAt});
const videoId='7123456789012345678';
const video=()=>({aweme_id:videoId,desc:'合成抖音劳动争议科普选题',create_time:fixturePublishedAt,
  author:{nickname:'合成作者'},statistics:{digg_count:16,comment_count:2,collect_count:3,share_count:1}});
const reportedPrompt='帮我找适合企业负责人的劳动争议拓客选题，小红书和抖音都看。复用刚才保存的七天结果。请从中挑出最值得律师做的四个选题，两个平台的素材都要用。按优先级给我，每项写一个律师可以直接用的标题、一句话说明面向老板怎么讲，以及对应的一个或两个可点击原文链接。逐项注明看到了笔记正文、标题简介还是视频描述。别把作者说法写成核实过的案情。';
let douyinUnavailable=false;
function sse(response,text,tool,alsoReadMedia=false){
  response.writeHead(200,{'content-type':'text/event-stream'});
  const event=value=>response.write('event: '+value.type+'\ndata: '+JSON.stringify(value)+'\n\n');
  event({type:'message_start',message:{id:'synthetic-'+randomUUID(),type:'message',role:'assistant',model:'content-fixture',content:[],usage:{input_tokens:100,output_tokens:0}}});
  event({type:'content_block_start',index:0,content_block:tool?{type:'tool_use',id:'tool-'+randomUUID(),name:'content_watch_search',input:{}}:{type:'text',text:''}});
  event({type:'content_block_delta',index:0,delta:tool?{type:'input_json_delta',partial_json:JSON.stringify(tool)}:{type:'text_delta',text}});
  event({type:'content_block_stop',index:0});
  if(alsoReadMedia){
    event({type:'content_block_start',index:1,content_block:{type:'tool_use',id:'media-'+randomUUID(),name:'media_context',input:{}}});
    event({type:'content_block_delta',index:1,delta:{type:'input_json_delta',partial_json:JSON.stringify({operation:'read'})}});
    event({type:'content_block_stop',index:1});
  }
  event({type:'message_delta',delta:{stop_reason:tool?'tool_use':'end_turn'},usage:{output_tokens:30}});
  event({type:'message_stop'});response.end();
}
const fixture=http.createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://127.0.0.1');
    if(url.pathname.endsWith('/messages')){
      let raw='';for await(const chunk of req)raw+=chunk;
      const body=JSON.parse(raw);assert.ok(JSON.stringify(body).includes('劳动争议'));assert.ok(JSON.stringify(body).includes('企业负责人'));
      assert.ok(!JSON.stringify(body).includes(fakeToken));modelRequests.push(body);
      if(JSON.stringify(body.messages).includes('劳动争议科普')){
        assert.ok(body.tools.some(t=>t.name==='content_watch_search'));
        const last=body.messages.at(-1).content;
        const outputs=Array.isArray(last)?last.filter(block=>block.type==='tool_result'):[];
        if(!outputs.length){
          const current=JSON.stringify(last);
          const explicit=current.includes(reportedPrompt);
          sse(res,'',explicit?{practice:'劳动争议',targetClients:'企业负责人'}:current.includes('劳动争议科普')?{practice:'劳动争议科普',targetClients:'企业负责人'}:{},explicit);return;
        }
        const payloads=outputs.map(result=>JSON.parse(typeof result.content==='string'?result.content:result.content.map(b=>b.text||'').join('')));
        for(const item of payloads)assert.ok(!item.error,JSON.stringify(item));
        const payload=payloads.find(item=>item.sources||item.results);
        assert.ok(payload,'expected a search result in the calling chat');
        const reply=(payload.results||[payload]).map(entry=>{
          const label=entry.platform==='douyin'?'抖音':'小红书';
          if(entry.ok===false)return label+'暂未取得内容：'+entry.error;
          assert.ok(entry.sources?.[0]?.url,JSON.stringify(entry));
          if(entry.platform==='douyin')assert.match(entry.sources[0].textCoverage,/未转写/);
          else if(entry.sources[0].url.endsWith('fixture-note-chat')){
            assert.equal(entry.sources[0].textCoverage,'标题简介');
            assert.ok(entry.warnings.some(w=>w.includes('详情')&&w.includes('301')),JSON.stringify(entry.warnings));
          }
          return label+(entry.reused?'复用已保存来源':'本次搜索已保存')+'：'+entry.sources[0].title+' '+entry.sources[0].url+' '+entry.warnings.join(' ');
        }).join('\n');
        sse(res,reply);return;
      }
      sse(res,`合成模型报告（第 ${modelRequests.length} 次）：劳动争议与企业负责人相关；本内容只用于真实会话持久化验收，不是法律分析。`);return;
    }
    assert.equal(req.method,'GET');assert.equal(url.searchParams.get('token'),fakeToken);
    if(url.pathname==='/api/xiaohongshu/search-note/v2'){
      assert.equal(url.searchParams.get('noteTime'),'ONE_WEEK');assert.equal(url.searchParams.get('noteType'),'_0');
      assert.ok(['popularity_descending','time_descending'].includes(url.searchParams.get('sort')));
      assert.match(url.searchParams.get('keyword'),/劳动争议/);
      requests.push({kind:'search',platform:'xiaohongshu',keyword:url.searchParams.get('keyword'),sort:url.searchParams.get('sort')});
      const notes=url.searchParams.get('keyword').includes('劳动争议科普')?[note('fixture-note-chat')]:[note('fixture-note-1'),...(generation>1?[note('fixture-note-2')]:[])];
      res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({code:0,data:{items:notes.map(note=>({model_type:'note',note}))}}));return;
    }
    if(url.pathname==='/api/douyin/search-video/v4'){
      assert.equal(url.searchParams.get('page'),'1');assert.equal(url.searchParams.get('publishTime'),'_7');
      assert.ok(['_1','_2'].includes(url.searchParams.get('sortType')));assert.match(url.searchParams.get('keyword'),/劳动争议/);
      requests.push({kind:'search',platform:'douyin',keyword:url.searchParams.get('keyword')});
      res.writeHead(200,{'content-type':'application/json'});
      res.end(JSON.stringify(douyinUnavailable?{code:302}:{code:0,data:{business_data:[{data:{aweme_info:video()}}]}}));return;
    }
    assert.equal(url.pathname,'/api/xiaohongshu/get-note-detail/v1');
    const id=url.searchParams.get('noteId');assert.ok(['fixture-note-1','fixture-note-2','fixture-note-chat'].includes(id));requests.push({kind:'detail',id});
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify(id==='fixture-note-chat'?{code:301}:{code:0,data:[{model_type:'note',note_list:[note(id)]}]}));
  }catch(error){report.fixtureError=scrub(error.message);res.writeHead(500);res.end('synthetic fixture rejected request');}
});
async function listen(server){await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});return server.address().port;}
async function request(route,options={}){
  const url=new URL(route,base);assert.equal(url.origin,base);assert.equal(url.hostname,'127.0.0.1');
  const response=await fetch(url,{...options,redirect:'manual',signal:AbortSignal.timeout(20000),headers:{Origin:base,
    Cookie:[...cookies].map(([k,v])=>k+'='+v).join('; '),...options.headers}});
  for(const header of response.headers.getSetCookie()){const pair=header.split(';',1)[0],at=pair.indexOf('=');cookies.set(pair.slice(0,at),pair.slice(at+1));}
  return response;
}
async function rpc(method,args){
  const response=await request('/api/'+method,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:randomUUID(),method,payload:{args}})});
  assert.ok(response.ok,'RPC HTTP '+response.status);const body=await response.json();assert.ok(body.result?.ok,method+': '+JSON.stringify(body.result?.error));return body.result.value;
}
async function api(endpoint,data){
  const response=await request('/api/qx-content-watch/'+endpoint,{method:data?'POST':'GET',headers:{'x-qx-content-watch':'1',...(data?{'content-type':'application/json'}:{})},...(data?{body:JSON.stringify(data)}:{})});
  assert.ok(response.ok,'content API HTTP '+response.status);return response.json();
}
async function events(id=sessionId){const value=await rpc('session/events',{request:{address:{kind:'session',sessionId:id},maxMessages:1000}});return (value.records??value.entries??value.events??[]).map(row=>row.event??row);}
async function settle(predicate,timeout=60000){
  const deadline=Date.now()+timeout;let state;
  do{state=await api('status');if(predicate(state))return state;if(['error','provider_unavailable','token_invalid'].includes(state.status)||state.status==='ready'&&state.lastReport?.submitted&&state.lastReport.pending)throw Error('content task: '+state.message);await delay(200);}while(Date.now()<deadline);
  throw Error('content task timed out: '+JSON.stringify({status:state?.status,message:state?.message}));
}
async function stopHost(){
  if(!child||child.exitCode!==null)return;
  const stopped=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGTERM');
  await Promise.race([stopped,delay(5000)]);
  if(child.exitCode===null){child.kill('SIGKILL');await stopped;}
  child=null;
}
async function startHost(){
  const reserve=http.createServer(),port=await listen(reserve);await new Promise(resolve=>reserve.close(resolve));
  cookies=new Map();hostTail='';
  const env={...process.env,DSH_HOME:home,QX_INSTALL_DATA:temp,QX_WORKBENCH_ROOT:temp,DSH_TELEMETRY_MODE:'OFF',NARB_NATIVE_CACHE_DIR:path.join(temp,'native-cache'),QX_CONTENT_FAKE_KEY:'synthetic-model-fixture',
    HTTP_PROXY:'',HTTPS_PROXY:'',ALL_PROXY:'',http_proxy:'',https_proxy:'',all_proxy:'',NO_PROXY:'127.0.0.1,localhost,::1'};
  delete env.DEEPSEEK_API_KEY;
  child=spawn(process.execPath,['--import',pathToFileURL(path.join(here,'network-guard.mjs')).href,binary,'web','--no-open','--host','127.0.0.1','--port',String(port)],{cwd:workspace,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  const url=await new Promise((resolve,reject)=>{
    let settled=false;const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve(value);};
    const timer=setTimeout(()=>finish(Error('isolated host timeout: '+scrub(hostTail))),45000);
    child.once('error',error=>finish(error));child.once('exit',code=>finish(Error('isolated host exited '+code+': '+scrub(hostTail))));
    const capture=chunk=>{hostTail=(hostTail+chunk).slice(-12000);const match=hostTail.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/);if(match)finish(null,match[1]);};
    child.stdout.on('data',capture);child.stderr.on('data',capture);
  });
  base=new URL(url).origin;let response=await request(url);
  for(let i=0;i<4&&response.status>=300&&response.status<400;i++)response=await request(response.headers.get('location'));
  assert.equal(response.status,200);await api('status');phase('real Harness ready');
}
try{
  await fs.mkdir(workspace,{recursive:true});await fs.mkdir(profile,{recursive:true});
  await fs.copyFile(path.join(root,'config/workspace-AGENTS.md'),path.join(workspace,'AGENTS.md'));
  const template=JSON.parse((await fs.readFile(path.join(root,'packaging/payload-config/portable.json'),'utf8')).replaceAll('@DATA@',temp.replaceAll('\\','/')));
  const pluginEntries=template.flatMap(row=>row.insert??[row]);
  const fixturePort=await listen(fixture),fixtureApi='http://127.0.0.1:'+fixturePort;
  await fs.writeFile(path.join(profile,'package.json'),JSON.stringify({name:'qx-content-harness-synthetic',private:true,dependencies:{},dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']}}}));
  await fs.symlink(path.resolve(modules),path.join(profile,'node_modules'),process.platform==='win32'?'junction':'dir');
  await fs.writeFile(path.join(profile,'cordis.yml'),'[]\n');
  await fs.writeFile(path.join(profile,'cordis.patch.yml'),JSON.stringify([
    pluginEntries.find(entry=>entry.id==='agent-preset-registry'),
    {id:'session-title-llm',disabled:true},{id:'session-telemetry-otel',disabled:true},
    {id:'agent-default-model',config:{provider:'deepseek-official',model:'content-fixture',reasoningEffort:'off'}},
    {id:'llm-deepseek',config:{baseURL:fixtureApi,apiKeyEnv:'QX_CONTENT_FAKE_KEY',thinking:'disabled',reasoningEffort:'off',models:[{id:'content-fixture',contextWindow:100000,maxTokens:8000,inputModalities:['text']}]}},
    {insert:[pluginEntries.find(entry=>entry.id==='preset-qunxing'),
      {id:'qx-desktop-session',name:pathToFileURL(path.join(root,'desktop/integration/index.mjs')).href,config:{workspace}},
      {id:'qx-media',name:pathToFileURL(path.join(root,'plugins/media/index.mjs')).href,config:{workspace,python:process.env.QX_TEST_PYTHON||(process.platform==='win32'?'python':'python3')}},
      {id:'qx-content-harness-fixture',name:pathToFileURL(path.join(here,'host-plugin.mjs')).href,config:{workspace,stateDir,fixtureApi}}]},
  ],null,2));
  await startHost();
  await api('connection',{provider:'justone',token:fakeToken});
  await api('profile',{practice:'劳动争议',targetClients:'企业负责人'});
  await api('action',{action:'run'});
  const first=await settle(state=>state.status!=='running'&&state.lastReport?.submitted&&!state.lastReport.pending);
  assert.equal(requests.filter(r=>r.kind==='search').length,4);assert.deepEqual(requests.filter(r=>r.kind==='detail').map(r=>r.id),['fixture-note-1']);
  assert.equal(modelRequests.length,1);assert.equal(first.enabled,false);assert.equal(first.nextRunAt,null);
  const week=7*24*60*60*1000;
  assert.equal(first.cache.expiresAt-first.cache.collectedAt,week);
  const firstEvents=await events(),messages=firstEvents.filter(e=>e.type==='user/message'&&e.data.source?.kind==='qx-content-watch');
  assert.equal(messages.length,1);assert.equal(firstEvents.filter(e=>e.type==='turn/end').at(-1)?.data.reason.kind,'completed');
  assert.match(first.lastReport.content,/合成模型报告/);assert.ok(!JSON.stringify(first).includes(fakeToken));
  const firstPath=path.join(stateDir,'reports',first.lastReport.id+'.md'),firstBytes=await fs.readFile(firstPath);
  assert.match(firstBytes.toString(),/fixture-note-1/);assert.match(firstBytes.toString(),/合成模型报告/);
  check('manual HTTP collection completed in the real agent session',{searches:4,details:1,userMessages:1,cacheLifetimeMs:week});

  await stopHost();
  const stateFile=path.join(stateDir,'state.json');
  const legacy=JSON.parse(await fs.readFile(stateFile,'utf8'));
  legacy.enabled=true;legacy.nextRunAt=Date.now()-week;
  await fs.writeFile(stateFile,JSON.stringify(legacy)+'\n');
  await startHost();
  const restored=await api('status');assert.equal(restored.lastReport.id,first.lastReport.id);assert.deepEqual(await fs.readFile(firstPath),firstBytes);
  assert.equal(restored.enabled,false);assert.equal(restored.nextRunAt,null);
  assert.equal((await events()).filter(e=>e.type==='user/message'&&e.data.source?.kind==='qx-content-watch').length,1);
  phase('checking the former 30-second startup window with an overdue legacy task');await delay(32000);
  assert.equal(requests.length,5);assert.equal(modelRequests.length,1);assert.equal((await api('status')).lastReport.id,first.lastReport.id);
  await api('action',{action:'run'});
  const reused=await settle(state=>state.status==='ready');
  assert.equal(reused.lastReport.id,first.lastReport.id);assert.equal(reused.cache.collectedAt,first.cache.collectedAt);
  assert.equal(requests.length,5);assert.equal(modelRequests.length,1);
  assert.equal((await events()).filter(e=>e.type==='user/message'&&e.data.source?.kind==='qx-content-watch').length,1);
  check('overdue legacy task stays idle after restart and manual cache hit issues no requests',{reportSha256:createHash('sha256').update(firstBytes).digest('hex')});

  await stopHost();
  const saved=JSON.parse(await fs.readFile(stateFile,'utf8'));
  assert.equal(saved.active,null);
  const entries=Object.values(saved.cacheEntries);assert.equal(entries.length,1);
  entries[0].collectedAt=Date.now()-week-1000;
  await fs.writeFile(stateFile,JSON.stringify(saved)+'\n');generation=2;
  await startHost();
  assert.equal(requests.length,5);assert.equal((await api('status')).cache,null);
  await api('action',{action:'run'});
  const second=await settle(state=>state.status==='ready'&&state.lastReport?.id!==first.lastReport.id&&state.lastReport?.submitted&&!state.lastReport.pending,45000);
  assert.equal(requests.filter(r=>r.kind==='search').length,8);assert.deepEqual(requests.filter(r=>r.kind==='detail').map(r=>r.id),['fixture-note-1','fixture-note-2']);
  assert.equal(modelRequests.length,2);assert.deepEqual(second.lastReport.items.map(item=>item.id),['fixture-note-2']);
  const secondEvents=await events();assert.equal(secondEvents.filter(e=>e.type==='user/message'&&e.data.source?.kind==='qx-content-watch').length,2);
  assert.equal(secondEvents.filter(e=>e.type==='turn/end').at(-1)?.data.reason.kind,'completed');assert.deepEqual(await fs.readFile(firstPath),firstBytes);
  check('manual request after simulated seven-day expiry collects new content and skips old details',{searches:8,details:2,userMessages:2});

  await api('action',{action:'run'});
  const duplicate=await settle(state=>state.status==='ready');
  assert.equal(requests.length,10);assert.equal(duplicate.lastReport.id,second.lastReport.id);assert.equal(modelRequests.length,2);
  assert.equal((await events()).filter(e=>e.type==='user/message'&&e.data.source?.kind==='qx-content-watch').length,2);
  check('repeat manual request reuses the refreshed report with zero additional searches, details, or model submissions',{searches:8,details:2,userMessages:2});

  const chat='ordinary-topic-chat-'+randomUUID();
  const created=await rpc('session/create',{request:{sessionId:chat,cwd:workspace,agentPreset:'qunxing'}});
  assert.equal(created.agentPreset,'qunxing');
  const noteUrl='https://www.xiaohongshu.com/explore/fixture-note-chat',videoUrl='https://www.douyin.com/video/'+videoId;
  const chatTurns=[
    {prompt:'给企业负责人找一些“劳动争议科普”的小红书选题。',expected:['小红书本次搜索已保存',noteUrl,'详情未取得（301）'],requests:15},
    {prompt:'再看看小红书选题',expected:['小红书复用已保存来源',noteUrl,'详情未取得（301）'],requests:15},
    {prompt:'这次小红书和抖音都查一下拓客选题',expected:['小红书复用已保存来源',noteUrl,'详情未取得（301）','抖音暂未取得内容','限流'],requests:16,unavailable:true},
    {prompt:'那就两个一起搜',expected:['小红书复用已保存来源',noteUrl,'抖音本次搜索已保存',videoUrl],requests:20},
    {prompt:'再帮我找找拓客选题',expected:['小红书复用已保存来源',noteUrl,'抖音复用已保存来源',videoUrl],requests:20},
    {prompt:'这次只搜抖音',expected:['抖音复用已保存来源',videoUrl],requests:20,absent:noteUrl},
    {prompt:reportedPrompt,expected:['小红书复用已保存来源','https://www.xiaohongshu.com/explore/fixture-note-2','抖音本次搜索已保存',videoUrl],requests:24},
  ];
  for(const [index,scenario] of chatTurns.entries()){
    const {prompt}=scenario;douyinUnavailable=!!scenario.unavailable;
    await rpc('session/prompt',{request:{requestId:randomUUID(),sessionId:chat,mode:'queue',content:[{type:'text',text:prompt}]}});
    const deadline=Date.now()+45000;let rows;
    do{rows=await events(chat);if(rows.filter(e=>e.type==='turn/end').length>index)break;await delay(150);}while(Date.now()<deadline);
    assert.equal(rows.filter(e=>e.type==='turn/end').length,index+1,report.fixtureError);
    assert.equal(rows.filter(e=>e.type==='turn/end').at(-1).data.reason.kind,'completed',report.fixtureError);
    assert.equal(rows.filter(e=>e.type==='tool/call'&&e.data.name==='content_watch_search').length,index+1);
    if(prompt===reportedPrompt){
      const call=rows.find(e=>e.type==='tool/call'&&e.data.name==='media_context');
      const saved=rows.find(e=>e.type==='tool/result'&&e.data.message.toolCallId===call?.data.callId);
      assert.ok(call&&saved&&!saved.data.message.isError,'media_context must run in the ordinary production preset');
      assert.ok(!JSON.parse(saved.data.message.content.map(b=>b.text||'').join('')).error);
      const kinds=rows.filter(e=>e.type==='user/message').map(e=>e.data.source?.kind);
      assert.ok(kinds.includes('agent-instructions')&&kinds.includes('user'));
    }
    const reply=rows.filter(e=>e.type==='assistant/message').at(-1).data.message.content.map(b=>b.text||'').join('');
    for(const expected of scenario.expected)assert.ok(reply.includes(expected),reply);
    if(scenario.absent)assert.ok(!reply.includes(scenario.absent),reply);
    assert.equal(requests.length,scenario.requests,prompt);assert.equal(modelRequests.length,4+2*index);
  }
  assert.equal((await events()).filter(e=>e.type==='user/message'&&e.data.source?.kind==='qx-content-watch').length,2);
  check('real chat searches the requested platforms, preserves partial results and reuses each platform independently',{
    realToolCalls:chatTurns.length,mediaContextCalls:1,productionPreset:'qunxing',xiaohongshuSearches:4,xiaohongshuDetail301:1,
    warningPreservedOnCacheHit:true,douyinSearches:8,douyinRateLimited:1,dedicatedSessionSubmissions:0});
  assert.equal(report.fixtureError,undefined);report.status='passed';
}catch(error){
  report.status='failed';report.error=scrub(error.stack||error.message);report.hostTail=scrub(hostTail);process.exitCode=1;
  if(base)try{report.sessionEnds=(await events()).filter(event=>event.type==='turn/end').map(event=>event.data);}catch{}
}
finally{
  await stopHost();fixture.closeAllConnections();if(fixture.listening)await new Promise(resolve=>fixture.close(resolve));
  report.finishedAt=new Date().toISOString();report.calls={search:requests.filter(r=>r.kind==='search').length,detail:requests.filter(r=>r.kind==='detail').length,syntheticModel:modelRequests.length};
  await fs.mkdir(path.dirname(reportPath),{recursive:true});await fs.writeFile(reportPath,JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({status:report.status,report:reportPath,checks:report.checks.length,calls:report.calls,...report.error?{error:report.error.split('\n')[0]}:{}}));
  assert.equal(path.dirname(temp),path.resolve(os.tmpdir()));assert.ok(path.basename(temp).startsWith('qx-content-harness-'));await fs.rm(temp,{recursive:true,force:true,maxRetries:3});
}
