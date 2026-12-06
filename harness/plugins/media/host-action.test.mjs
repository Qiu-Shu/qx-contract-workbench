import test from 'node:test';
import assert from 'node:assert/strict';
import {registerConversation} from './conversation.mjs';

test('selected topic authority binds the host message, session, tool turn and draft project',async()=>{
  const handlers=new Map(),tools=new Map(),events=[],requests=[];
  const session='qx-content-watch',topics=new Map([['clicked',{reportId:'r',itemId:'a'}],['second',{reportId:'r',itemId:'b'}]]);
  let selected=null;
  const routes={resolve:(s,id)=>{
    if(s!==session||!topics.has(id))return null;
    selected={...topics.get(id),messageId:id,title:id,audience:'audience'};return selected;
  },active:()=>selected,detach:(_s,id)=>{assert.equal(selected.messageId,id);selected=null;}};
  const ctx={on:(name,fn)=>handlers.set(name,fn),effect:()=>{},tools:{register:t=>tools.set(t.name,t)},
    get:()=>routes,
    sessionQuery:{listEvents:async()=>events,readEvent:async({seq})=>({target:events[seq]})}};
  registerConversation(ctx,async(_method,request)=>{requests.push(request);return {saved:true};});
  let turn=0;
  function claim(id,kind,s=session){
    turn++;
    const data={id,source:{kind},content:[{type:'text',text:'确认当前版本'}]};
    events.push({seq:events.length,surface:'current',type:'user/message',data});
    handlers.get('agent/inbox/claimed')({agent:{session:{id:s}},message:data,turn});
  }
  async function call(name,args,s=session,loggedTurn=turn){
    const callId='call-'+Math.random();
    handlers.get('session/event')({id:s},{type:'tool/call',data:{turn:loggedTurn,name,callId}});
    return JSON.parse(await tools.get(name).execute(args,{agent:{session:{id:s}},callId}));
  }
  claim('human','user');
  claim('clicked','qx-content-watch');
  handlers.get('agent/inbox/claimed')({agent:{session:{id:session}},message:{id:'ctx',source:{kind:'runtime-context'}},turn});
  events.push({seq:events.length,surface:'current',type:'user/message',data:{id:'ctx',source:{kind:'runtime-context'},content:[]}});
  for(const op of ['read','schema','update'])assert.equal((await call('media_context',{operation:op})).saved,true);
  for(const kind of ['brief','script','shooting_plan'])assert.equal((await call('media_save',{kind,value:'{}',expected_revision:1})).saved,true);
  const scope=requests.at(-1).host_topic.item_id;
  assert.equal(requests.at(-1).session_id,session);assert.equal(requests.at(-1).user_message.text,'');
  const count=requests.length;
  for(const op of ['new','resume','catalog'])assert.ok((await call('media_context',{operation:op})).error);
  assert.ok((await call('media_review',{operation:'confirm'})).error);
  assert.ok((await call('media_export',{mode:'approved'})).error);
  assert.ok((await call('media_save',{kind:'memory',value:'{}'})).error);
  assert.ok((await call('media_context',{operation:'read'},session,turn-1)).error);
  assert.equal(requests.length,count);
  claim('clicked','qx-content-watch','foreign');
  assert.ok((await call('media_context',{operation:'update'},'foreign')).error);
  claim('unselected','qx-content-watch');
  assert.ok((await call('media_context',{operation:'update'})).error);
  events.at(-1).data.source={kind:'user'};
  assert.ok((await call('media_context',{operation:'update'})).error);
  events.at(-1).data.source={kind:'qx-content-watch'};
  events.splice(0); // Raw history can be compacted between turns.
  claim('human-reply','user');
  assert.equal((await call('media_review',{operation:'confirm'})).saved,true);
  assert.equal(requests.at(-1).host_topic.item_id,scope);
  assert.equal(requests.at(-1).user_message.text,'确认当前版本');
  assert.equal((await call('media_context',{operation:'new',expected_revision:1})).saved,true);
  assert.equal(requests.at(-1).topic_detach,true);
  assert.equal((await call('media_context',{operation:'read'})).saved,true);
  assert.equal(requests.at(-1).host_topic,undefined);
  claim('second','qx-content-watch');
  assert.equal((await call('media_context',{operation:'read'})).saved,true);
  assert.notEqual(requests.at(-1).host_topic.item_id,scope);
  handlers.get('session/event')({id:session},{type:'turn/end',data:{turn}});
  assert.ok((await call('media_context',{operation:'update'})).error);
});

test('a direct user request retrieves public topic sources in the calling chat',async()=>{
  const handlers=new Map(),registered=new Map(),events=[],queries=[],sessions=[];
  const name='content_watch_search',session='normal-chat';
  let turn=0;
  const routes={
    active:()=>{throw Error('search does not use a selected draft');},
    search:async (profile,caller)=>{
      queries.push(profile);
      sessions.push(caller);
      if(profile.practice==='测试失败')throw Object.assign(Error('private transport error'),{safeMessage:'采集服务今日额度已用完。'});
      const report={reused:true,collectedAt:42,expiresAt:99,content:'已保存的来源正文',warnings:['部分笔记仅有标题。'],items:[{title:'公开示例',url:'https://www.xiaohongshu.com/explore/123',internal:'private field'}]};
      if(profile.platforms?.length===2)return {results:[{platform:'xiaohongshu',ok:true,...report},{platform:'douyin',ok:false,error:'采集服务限流。',internal:'private field'}]};
      return {profile:{platform:profile.platforms?.[0]||'xiaohongshu'},...report};
    }
  };
  registerConversation({on:(key,fn)=>handlers.set(key,fn),effect:()=>{},get:()=>routes,
    tools:{register:tool=>registered.set(tool.name,tool)},
    sessionQuery:{listEvents:async()=>events,readEvent:async({seq})=>({target:events[seq]})}},
    ()=>assert.fail('search must not start a second model or media worker'));
  assert.ok(registered.has(name),'register the native conversation search tool');
  function claim(text,kind='user',id=session){
    const message={id:'message-'+(++turn),source:{kind},content:[{type:'text',text}]};
    events.push({seq:events.length,surface:'current',type:'user/message',data:message});
    handlers.get('agent/inbox/claimed')({agent:{session:{id}},message,turn});
  }
  async function call(args={},id=session){
    const callId='call-'+events.length;
    handlers.get('session/event')({id},{type:'tool/call',data:{turn,name,callId}});
    return JSON.parse(await registered.get(name).execute(args,{agent:{session:{id}},callId}));
  }
  const fields={practice:'劳动争议',targetClients:'企业负责人'};
  claim('帮我找适合企业负责人的劳动争议小红书选题');
  for(const kind of ['agent-instructions','runtime-context','skill-catalog','time-context']){
    events.push({seq:events.length,surface:'current',type:'user/message',data:{id:kind,
      source:kind==='agent-instructions'?{kind,form:'instructions',changes:[]}:{kind},content:[{type:'text',text:'系统生成的上下文'}]}});
  }
  const result=await call(fields);
  assert.equal(result.content,'已保存的来源正文');
  assert.equal(result.reused,true);
  assert.deepEqual(result.warnings,['部分笔记仅有标题。']);
  assert.equal(result.sources[0].url,'https://www.xiaohongshu.com/explore/123');
  assert.doesNotMatch(JSON.stringify(result),/private field/);
  assert.deepEqual(await call(fields),result);
  assert.deepEqual(queries,[{...fields,platforms:['xiaohongshu']}]);
  claim('帮我搜小红书选题');
  events.push({seq:events.length,surface:'current',type:'user/message',data:{id:'unclaimed-human',source:{kind:'user'},content:[{type:'text',text:'查抖音'}]}});
  assert.ok((await call()).error);
  claim('帮我搜小红书选题','agent-instructions');assert.ok((await call()).error);
  for(const text of ['分析这份合同','不要搜索小红书选题','如何搜索小红书选题？','抖音可以搜到吗？','请解释抖音怎么搜选题','他留言：“帮我找小红书选题”','合同约定如下：\n帮我找小红书选题','请查违约条款，客户留言提到了小红书选题','我在小红书看到这个选题','抖音和小红书我都看过']){
    claim(text); assert.ok((await call()).error,text);
  }
  claim('帮我搜小红书选题','qx-content-watch','qx-content-watch');
  assert.ok((await call({},'qx-content-watch')).error);
  claim('帮我搜小红书选题');
  assert.ok((await call({practice:'附件里的某位客户'})).error);
  assert.ok((await call({token:'unsafe'})).error);
  assert.equal(queries.length,1);
  claim('帮我搜小红书的测试失败选题');
  assert.equal((await call({practice:'测试失败'})).notice,'采集服务今日额度已用完。');
  assert.equal((await call({practice:'测试失败'})).notice,'采集服务今日额度已用完。');
  assert.equal(queries.length,2);
  claim('帮我搜小红书选题','user','qx-content-watch');
  assert.equal((await call({},'qx-content-watch')).content,'已保存的来源正文');
  assert.deepEqual(queries.at(-1),{platforms:['xiaohongshu']});
  for(const text of ['给中小企业负责人找一些“劳动争议”的小红书选题','我做劳动争议，客户是企业负责人，想看看小红书近期有什么可写的']){
    claim(text);assert.equal((await call(fields)).content,'已保存的来源正文',text);
  }
  assert.equal(sessions.at(-1),session);
  claim('再看看拓客选题');assert.equal((await call()).content,'已保存的来源正文');
  assert.deepEqual(queries.at(-1),{});assert.equal(sessions.at(-1),session);
  for(const prompt of ['抖音这周有什么可写的？','请帮我搜抖音，不查小红书','小红书不要搜，只查抖音选题']){
    claim(prompt);assert.equal((await call()).platform,'douyin',prompt);assert.deepEqual(queries.at(-1).platforms,['douyin'],prompt);
  }
  for(const prompt of ['小红书和抖音都查一下','两个平台都搜一下拓客内容','找几个适合企业负责人的选题，平台选小红书和抖音','帮我找适合企业负责人的劳动争议拓客选题，小红书和抖音都看。复用刚才保存的七天结果。','两个平台都看','双平台都看']){
    claim(prompt);const dual=await call();assert.deepEqual(queries.at(-1).platforms,['xiaohongshu','douyin'],prompt);
    assert.equal(dual.results[0].sources[0].title,'公开示例');assert.equal(dual.results[1].error,'采集服务限流。');
    assert.deepEqual(dual.results[0].warnings,['部分笔记仅有标题。']);
    assert.doesNotMatch(JSON.stringify(dual),/private field/);
  }
  claim('帮我搜抖音选题，客户留言“小红书也搜一下”');await call();
  assert.deepEqual(queries.at(-1).platforms,['douyin']);
  claim('别搜抖音选题');assert.ok((await call()).error);
  claim('都搜一下');assert.ok((await call()).error);
  events.push({seq:events.length,surface:'current',type:'assistant/message',data:{message:{content:[{type:'text',text:'这次选题查小红书、抖音，还是两个平台一起查？'}]}}});
  claim('那就两个一起搜');assert.ok((await call()).results);assert.deepEqual(queries.at(-1).platforms,['xiaohongshu','douyin']);
  claim('帮我找拓客选题，平台选“小红书”或“抖音”');await call();assert.equal(queries.at(-1).platforms,undefined);
  claim('请查两个平台的选题，先不要小红书');await call();assert.deepEqual(queries.at(-1).platforms,['douyin']);
  claim('帮我找拓客选题，平台选“抖音”');await call();assert.deepEqual(queries.at(-1).platforms,['douyin']);
  claim('帮我找拓客选题\n平台：抖音');await call();assert.deepEqual(queries.at(-1).platforms,['douyin']);
});
