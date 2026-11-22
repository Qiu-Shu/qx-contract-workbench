import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import test from 'node:test';
import {createWorkerClient} from './worker-client.mjs';

function fakeChild() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => {};
  return child;
}

test('late_close_cannot_reject_new_worker_request', async () => {
  const children = [];
  const client = createWorkerClient({spawnWorker() {
    const child = fakeChild();
    children.push(child);
    return child;
  }});
  const old = client.request('list', {});
  const oldAgain = client.request('status', {});
  const rejected = Promise.all([assert.rejects(old), assert.rejects(oldAgain)]);
  children[0].stdout.write('invalid\n');
  await rejected;
  const next = client.request('list', {});
  const id = JSON.parse(children[1].stdin.read()).id;
  children[0].emit('close');
  children[1].stdout.write(JSON.stringify({id, ok:true, result:['new']}) + '\n');
  assert.deepEqual(await next, ['new']);
  const disposed = client.dispose();
  children[1].emit('close');
  await disposed;
});

test('timeout_reconciles_without_resending_business_request', async () => {
  const child = fakeChild();
  const client = createWorkerClient({spawnWorker:() => child, timeoutMs:10});
  const pending = client.request('submit', {request_id:'business-id'});
  const frame = JSON.parse(child.stdin.read());
  assert.notEqual(frame.id, frame.args.request_id);
  await assert.rejects(pending, error => error.detail.retry_class === 'reconcile'
    && error.detail.correlation_id === frame.id && error.status === 504);
  child.stdout.write(JSON.stringify({id:frame.id, ok:true, result:{}}) + '\n');
  assert.equal(child.stdin.read(), null);
  const lookup = client.request('job_by_request', {request_id:'business-id'});
  const read = JSON.parse(child.stdin.read());
  assert.equal(read.args.request_id, frame.args.request_id);
  child.stdout.write(JSON.stringify({id:read.id, ok:true, result:{state:'queued'}}) + '\n');
  assert.deepEqual(await lookup, {state:'queued'});
  const disposed = client.dispose();
  child.emit('close');
  await disposed;
});

test('local_profile_save_and_status_work_without_credential_service', {
  skip:!process.env.QX_TEST_PYTHON && 'set QX_TEST_PYTHON to the packaged media Python',
}, async t => {
  const {mkdtemp, rm} = await import('node:fs/promises');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const {apply} = await import('./index.mjs');
  const workspace = await mkdtemp(join(tmpdir(),'qx-media-fixture-'));
  const routes = new Map();
  let dispose;
  let lookups = 0;
  apply({
    connection:{fetch:{register(route){routes.set(route.path,route);}}},
    credentials:{resolve(){ lookups++; throw Error('sk-fixture PRIVATE-INPUT'); }},
    effect(register){ dispose = register(); },
  },{workspace,python:process.env.QX_TEST_PYTHON});
  t.after(async () => {await dispose(); await rm(workspace,{recursive:true,force:true});});
  async function call(action,args) {
    const response = await routes.get('/api/qx-media/action').fetch(new Request('http://localhost/api/qx-media/action', {
      method:'POST', headers:{'content-type':'application/json','x-qx-media':'1'},
      body:JSON.stringify({action,args}),
    }));
    return response.json();
  }
  assert.equal((await call('status',{})).ok,true);
  const profile = {regions:['fixture'],primary_business:'fixture',audience:'fixture',style:'fixture'};
  assert.equal((await call('save_profile',{value:profile,expected_revision:0})).ok,true);
  assert.equal((await call('list',{kind:'profile'})).result.length,1);
  assert.equal(lookups,0);
  const invalid = await call('save_profile',{value:{style:'PRIVATE-INPUT'},expected_revision:0});
  assert.equal(invalid.detail.code,'INVALID_REQUEST');
  assert.match(invalid.detail.correlation_id,/^[0-9a-f-]{36}$/);
  assert.doesNotMatch(JSON.stringify(invalid),/PRIVATE-INPUT/);
  const external = await call('submit',{kind:'interview',model_authorized:true});
  assert.equal(lookups,1);
  assert.doesNotMatch(JSON.stringify(external),/sk-fixture|PRIVATE-INPUT/);
});

test('old_worker_cannot_deliver_a_delayed_credential_to_new_worker', async () => {
  const children = [];
  let release;
  const client = createWorkerClient({
    spawnWorker(){const child = fakeChild(); children.push(child); return child;},
    resolveCredential(){return new Promise(resolve => {release = resolve;});},
  });
  const first = client.request('status',{});
  children[0].stdin.read();
  const id = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  children[0].stdout.write(JSON.stringify({id,control:'resolve_credential'})+'\n');
  await new Promise(setImmediate);
  const rejected = assert.rejects(first);
  children[0].emit('close');
  await rejected;
  const next = client.request('status',{});
  const frame = JSON.parse(children[1].stdin.read());
  release('fixture-key');
  await new Promise(setImmediate);
  assert.equal(children[0].stdin.read(),null);
  assert.equal(children[1].stdin.read(),null);
  children[1].stdout.write(JSON.stringify({id:frame.id,ok:true,result:{}})+'\n');
  await next;
  const disposed=client.dispose();
  children[1].emit('close');
  await disposed;
});
