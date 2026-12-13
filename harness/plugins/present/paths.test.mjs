import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createDeliveryPaths, presentWithCaseScope} from './paths.mjs';

test('flat reports require a confirmed generating session even for absolute present paths',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qx-legacy-present-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(path.join(root,'drafts'));
  const scope={project:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',revision:1};
  for(const ext of ['docx','html']){
    const file=path.join(root,'drafts','合成意见.'+ext);
    await fs.writeFile(file,'已存意见 60%');
    const result={files:[{path:file}]};
    await assert.rejects(presentWithCaseScope(root,()=>scope,()=>result),/生成|核对/);
    assert.equal(await presentWithCaseScope(root,()=>scope,()=>result,
      async target=>{assert.equal(target,file);return async()=>{};}),result);
  }
});

for (const producer of ['generate_judge_dossier', 'save_source_bound_register', 'save_employment_review'])
test(producer+' resolves only from its producing session, including after reopening', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qx-present-receipt-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const dossier = producer === 'generate_judge_dossier', case_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const relative = dossier ? 'drafts/虚构法官提纲.docx' : 'drafts/'+case_id+'/合成核对稿.docx';
  const target = path.resolve(root, relative);
  await fs.mkdir(path.dirname(target), {recursive: true});
  await fs.writeFile(target, 'synthetic document');
  const name = 'mcp__qx_legal__'+producer;
  const message = {toolCallId: 'generate', content: [{type: 'text', text: JSON.stringify({
    structuredContent: dossier ? {status: 'draft', path: target, relative_path: relative}
      : {delivery: {version: 1, case_id, documents: [{path: target}]}},
  })}]};
  const history = [
    {type: 'tool/call', data: {name, callId: 'generate'}},
    {type: 'tool/result', data: {message}},
  ];
  const file = {path: relative, description: '合成草稿'};
  let onResult;
  const ctx = {
    on(event, callback) { assert.equal(event, 'tools/result'); onResult = callback; },
    sessionQuery: {
      listEvents: async id => id === 'reopened' ? history.map((event, seq) => ({...event, surface: 'current', seq})) : [],
      readEvent: async ({seq}) => ({target: history[seq]}),
    },
    workingDirectory: {ensure: async () => path.join(root, 'session')},
    fs: {lstat: async () => undefined},
  };
  const resolveFiles = createDeliveryPaths(ctx, root);
  const exec = id => ({agent: {session: {id}}, signal: new AbortController().signal});
  const live = exec('live');
  onResult({...live, name}, message);
  for (const viewer of [live, exec('reopened')]) {
    assert.deepEqual(await resolveFiles([file], viewer), [{...file, path: target}]);
  }
  assert.deepEqual(await resolveFiles([file], exec('unrelated')), [file]);
});

test('case Word output in a shared workspace can only be presented while its case stays bound', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qx-case-word-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const a = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', b = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const target = path.join(root, 'drafts', a, 'test.docx');
  await fs.mkdir(path.dirname(target), {recursive: true}); await fs.writeFile(target, 'synthetic');
  const result = {turn: 1, files: [{path: target}]};
  let scope = {project: a, revision: 1};
  const show = run => presentWithCaseScope(root, () => scope, run);
  assert.equal(await show(() => result), result);
  await assert.rejects(show(() => { scope = {project: a, revision: 2}; return result; }), /当前案件/);
  for (const project of [b, 'inbox']) {
    scope = {project, revision: 3};
    await assert.rejects(show(() => result), /当前案件/);
  }
});
