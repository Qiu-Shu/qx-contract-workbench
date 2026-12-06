import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.mjs';

test('the derived-history gate accepts a concurrent capture of the identical source version on lawyer follow-up',async()=>{
  const f=fixture();
  let release;
  try {
    f.add('a');
    await f.call('knowledge_start',{query:'合同'},'a');
    const project=f.store.binding('a'),entry=f.store.list(project)[0];
    f.sessions.get('a').messages.push({seq:2,role:'user',text:'核对流水后，补充已收本金。'});
    let entered;
    const reading=new Promise(resolve=>{entered=resolve;});
    const gate=new Promise(resolve=>{release=resolve;});
    const librarySources=f.service.runner.librarySources.bind(f.service.runner);
    let first=true;
    f.service.runner.librarySources=async(...args)=>{
      if(first){first=false;entered();await gate;}
      return librarySources(...args);
    };
    const access=f.listeners.get('qx/knowledge/derived-history-access');
    const pending=access({project,entries:[entry.id]});
    await reading;
    const report=await f.service.runner.run({incremental:true});
    assert.equal(report.failed,0);
    release();
    assert.equal(await pending,true);
    assert.equal(await access({project:'other',entries:[entry.id]}),false);
    assert.equal(f.store.db.prepare('SELECT version FROM origins WHERE session=?').get('a').version,await f.source.current('a'));
    f.sessions.get('a').messages[0].text='律师已经更正原交代。';
    await f.service.runner.run({incremental:true});
    assert.equal(await access({project,entries:[entry.id]}),false);
  } finally {release?.();f.service.dispose();}
});

test('late source metadata cannot invalidate a newer accepted generation',async()=>{
  const f=fixture();let release;
  try{
    f.add('a');await f.call('knowledge_start',{query:'合同'},'a');const project=f.store.binding('a'),original=f.store.list(project)[0];
    f.store.review(original.id,{project,revision:original.revision,action:'confirm'});
    const describe=f.source.describe;let enter,delay=true;const gate=new Promise(resolve=>release=resolve),ready=new Promise(resolve=>enter=resolve);
    f.source.describe=async session=>{const snapshot=await describe(session);if(delay){delay=false;enter();await gate;}return snapshot;};
    const late=f.service.runner.syncMaterials('a').catch(error=>error);await ready;
    f.sessions.get('a').messages.push({seq:2,role:'user',text:'新的合成补充，原确认保持有效。'});
    await f.service.runner.run({incremental:true});
    assert.equal(f.store.entry(original.id,project).state,'confirmed');
    release();await late;
    assert.equal(f.store.entry(original.id,project).state,'confirmed','out-of-order source snapshots must not revoke newer validated records');
    assert.equal(f.store.db.prepare('SELECT version FROM origins WHERE session=?').get('a').version,await f.source.current('a'));
  }finally{release?.();f.service.dispose();}
});

test('a late fresh snapshot cannot invalidate a newer accepted generation',async()=>{
  const f=fixture();let release;
  try{
    f.add('a');await f.call('knowledge_start',{query:'合同'},'a');const project=f.store.binding('a'),original=f.store.list(project)[0];
    f.store.review(original.id,{project,revision:original.revision,action:'confirm'});
    f.sessions.get('a').messages.push({seq:2,role:'user',text:'第一次合成补充。'});
    const describe=f.source.describe;let enter,delay=true;const gate=new Promise(resolve=>release=resolve),ready=new Promise(resolve=>enter=resolve);
    f.source.describe=async session=>{const snapshot=await describe(session);if(delay){delay=false;enter();await gate;}return snapshot;};
    const late=f.service.runner.fresh('a').catch(error=>error);await ready;
    f.sessions.get('a').messages.push({seq:3,role:'user',text:'第二次合成补充，原确认保持有效。'});
    await f.service.runner.run({incremental:true});
    assert.equal(f.store.entry(original.id,project).state,'confirmed');
    release();const result=await late;
    assert.equal(result.status,409);
    assert.equal(f.store.entry(original.id,project).state,'confirmed','late freshness checks must not revoke newer validated records');
    assert.equal(f.store.db.prepare('SELECT version FROM origins WHERE session=?').get('a').version,await f.source.current('a'));
  }finally{release?.();f.service.dispose();}
});
