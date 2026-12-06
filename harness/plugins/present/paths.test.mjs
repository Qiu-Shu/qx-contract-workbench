import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createDeliveryPaths, presentWithCaseScope} from './paths.mjs';

test('a dossier receipt resolves from its producing session, including after reopening', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qx-present-dossier-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const relative = 'drafts/虚构法官提纲.docx', target = path.resolve(root, relative);
  await fs.mkdir(path.dirname(target));
  await fs.writeFile(target, 'synthetic document');
  const name = 'mcp__qx_legal__generate_judge_dossier';
  const message = {toolCallId: 'generate', content: [{type: 'text', text: JSON.stringify({
    structuredContent: {status: 'draft', path: target, relative_path: relative},
  })}]};
  const history = [
    {type: 'tool/call', data: {name, callId: 'generate'}},
    {type: 'tool/result', data: {message}},
  ];
  const file = {path: relative, description: '合成开庭提纲'};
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
