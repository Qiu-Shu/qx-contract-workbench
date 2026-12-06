import test from 'node:test';
import assert from 'node:assert/strict';
import {checkContextAccess} from './history.mjs';

const session='synthetic-law-context', law='mcp__qx_knowledge__read_law', doc='11111111-1111-1111-1111-111111111111';
function fixture(){
  const events=[],saved=new Map(),cache=new WeakMap();
let binding={project:'A',revision:1},live,visible=true,onRead,inheritedEventCount=0;
  const append=(type,data,params={})=>{const e={seq:events.length,type,data,...params};events.push(e);return e;};
const snapshot=()=>({session:{id:session},inheritedEventCount,events:structuredClone(events)});
  const query={readSession:async()=>{onRead?.();return snapshot();},readSurface:async()=>snapshot(),
    listEvents:async()=>events.map(({seq,type})=>({seq,type})),readEvent:async({seq})=>({target:events[seq]})};
  const check=(messages,options={})=>checkContextAccess({query,resolveScope:async()=>({...binding}),
    activeReadScope:async()=>live,loadAnswer:async(s,seq)=>saved.get(seq),
    checkDocuments:async(p,ids)=>p==='A'&&visible&&ids.includes(doc),checkEntries:async()=>false,checkpointCache:cache},
    {sessionId:session,messages,...options},!options.scope);
  function turn(n,{closed=true,notice='A',store,read=true,id=n}={}){
    append('turn/start',{turn:n});
    const user={role:'user',id:'prompt-'+id,source:{kind:'user'},content:[{type:'text',text:'2024-02-12行为如何适用？'}]};
    append('user/message',user);
    const callId='call-'+id;
    const assistant={id:'model-'+id,role:'assistant',source:{kind:'model'},content:[{type:'tool-call',id:callId,
      name:read?law:'calendar',arguments:'{}'}]};
    append('assistant/message',{turn:n,step:1,message:assistant});
    const call=append('tool/call',{turn:n,step:1,callId,name:read?law:'calendar',arguments:'{}'});
    const result={id:'result-'+id,role:'tool',source:{kind:'tool',callId},toolCallId:callId,
      content:[{type:'text',text:JSON.stringify(read?{receipt:{kind:'law'},context:{behavior_date:'2024-02-12'}}:{ok:true})}]};
    append('tool/result',{turn:n,step:1,message:result},{sourceEventSeqs:[call.seq]});
    if(notice)append('user/message',{id:'notice-'+id,role:'user',source:{kind:'qx-knowledge-budget',form:'notice',binding:{project:notice,revision:1}},content:[]});
    const answer={id:'answer-'+id,role:'assistant',source:{kind:'model'},content:[{type:'text',text:'由上述日期核对本案经过。'}]};
    const final=append('assistant/message',{turn:n,step:2,message:answer});
    if(store)saved.set(final.seq,{session,turn:n,answer:answer.id,messageSeq:final.seq,project:store});
    if(closed)append('turn/end',{turn:n,reason:{kind:'completed'}});
    return {user,assistant,result,answer};
  }
  function checkpoint(){
    const m={id:'cp-'+events.length,role:'user',source:{kind:'compact-checkpoint',compactionId:'compacted-'+events.length},
      content:[{type:'text',text:'上一轮案件资料摘要'}]};append('user/message',m);return m;
  }
return {check,turn,checkpoint,append,inherit:()=>{inheritedEventCount=events.length;},setBinding:(project,revision)=>{binding={project,revision};},
    setLive:(project,revision)=>{live={project,revision};},setVisible:v=>{visible=v;},onRead:fn=>{onRead=fn;}};
}

test('raw LAW tool, plain derived answer, original question and cached compact summary follow their originating case',async()=>{
  const f=fixture(),t=f.turn(1),c=f.checkpoint(),messages=[t.assistant,t.result,t.answer,t.user,c];
  for(const m of messages)assert.equal(await f.check([m]),true);
  f.setBinding('B',2);for(const m of messages)assert.equal(await f.check([m]),false,m.id);
  f.setBinding('A',3);for(const m of messages)assert.equal(await f.check([m]),true,m.id);
  f.setBinding('B',4);assert.equal(await f.check([{role:'assistant',content:t.answer.content}]),false,'a projected message may retain text without its native id');
  const unrelated=f.turn(2,{notice:'B',read:false});
  f.setBinding('B',4);assert.equal(await f.check([unrelated.answer]),true);
  assert.equal(await f.check([unrelated.answer,t.answer]),false);
});

test('saved ownership, unknown origin, in-flight verification and checkpoint boundaries',async()=>{
  const f=fixture(),old=f.turn(1,{notice:null,store:'A'}),cp=f.checkpoint();
  assert.equal(await f.check([old.answer]),true);
  const unknown=f.turn(2,{notice:null});f.setLive('A',1);
  assert.equal(await f.check([unknown.answer]),false,'current activity cannot stamp an ended turn');
  assert.equal(await f.check([cp]),true,'a later unknown turn did not contribute to this checkpoint');
  const mixed=f.checkpoint();assert.equal(await f.check([mixed]),false);
  const active=f.turn(3,{notice:null,closed:false});
  assert.equal(await f.check([active.result]),true);
  f.setBinding('A',3);assert.equal(await f.check([active.result]),false,'active pin belongs to revision 1');
  f.setBinding('A',1);f.onRead(()=>f.setBinding('B',2));
  assert.equal(await f.check([old.answer]),false);
});

test('a fork cannot relabel inherited law events with a local turn numbered the same',async()=>{
  const f=fixture(),inherited=f.turn(1,{notice:'A'});f.inherit();
  const local=f.turn(1,{notice:'B',id:'local'});f.setBinding('B',1);
  assert.equal(await f.check([local.answer]),true);
  assert.equal(await f.check([inherited.answer]),false);
  assert.equal(await f.check([f.checkpoint()]),false);
});

test('a mixed context requires both the original law case and live KB access',async()=>{
  const f=fixture(),t=f.turn(1);
  const kb=[{role:'assistant',content:[{type:'tool-call',id:'k',name:'mcp__qx_knowledge__search_knowledge'}]},
    {role:'tool',toolCallId:'k',source:{kind:'tool',callId:'k'},content:[{type:'text',text:JSON.stringify({matches:[{document_id:doc}]})}]}];
  assert.equal(await f.check([...kb,t.answer]),true);
  f.setVisible(false);assert.equal(await f.check([...kb,t.answer]),false);
  f.setBinding('B',2);assert.equal(await f.check([t.answer]),false);
});
