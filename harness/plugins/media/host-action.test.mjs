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
