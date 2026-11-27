import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {copyFile, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {installContractComparison} from './contract-compare-api.mjs';

const reader = 'mcp__qx_materials__read_material';
const location = n => 'word/document.xml:body/p[' + n + ']:chars:0-9';
const chunks = [7, 8].map((n, i) => ({
  ordinal: n - 1, location: location(n), page: null, text: '付款比例：' + [60, 50][i] + '%。'
}));

test('a saved chat citation opens only its read receipt, current bytes and authorized original', async t => {
  const parent = await mkdtemp(join(tmpdir(), 'qx-chat-source-'));
  t.after(() => rm(parent, {recursive: true, force: true}));
  const workspace = join(parent, 'materials'), cwd = join(parent, 'session-cwd');
  await Promise.all([mkdir(workspace), mkdir(cwd)]);
  const file = join(workspace, '虚构采购订单.docx');
  await copyFile(new URL('../../../tests/fixtures/acceptance/synthetic/sales-dev-1.docx', import.meta.url), file);
  const sha256 = createHash('sha256').update(await readFile(file)).digest('hex');
  const receipt = {path:'虚构采购订单.docx', sha256, warnings:['DOCX 修订视图：original'], chunks};
  function readPair(id, value, seq, tool = reader, turn = 1) {
    return [
      {seq, type:'assistant/message', data:{turn, message:{content:[{type:'tool-call', name:tool, id}]}}},
      {seq:seq+1, type:'tool/result', data:{turn, message:{role:'tool', toolCallId:id, content:[{type:'text', text:JSON.stringify(value)}]}}}
    ];
  }
  const calls = readPair('read', receipt, 3);
  const message = {seq:12, type:'assistant/message', data:{turn:1, message:{id:'reply',
    content:[{type:'text', text:'来源 ' + [7,8,9].map(location).join('、')}]}}};
  let events = [...calls, message], paths = [file];
  const routes = new Map();
  installContractComparison({
    sessions:{get:id => id==='here' ? {header:{id,cwd}} : undefined},
    sessionQuery:{listSessions:async()=>[], readSurface:async()=>({events})},
    serial:async()=>({project:'',revision:0,paths}),
    workspaceFiles:{stat:async()=>assert.fail('The attached original is outside the chat cwd')},
    connection:{fetch:{register:route=>routes.set(route.path,route)}},tools:{register(){}}
  }, {materialWorkspace:workspace});
  const endpoint = routes.get('/api/qx-compare/message-source');
  assert.ok(endpoint, 'missing citation lookup for existing contract replies');
  const open = (n, sessionId='here', citationContext) => endpoint.fetch(new Request('http://localhost/api/qx-compare/message-source',{
    method:'POST',headers:{'content-type':'application/json','x-qx-compare':'1'},
    body:JSON.stringify({sessionId,messageSeq:12,location:location(n),citationContext})
  }));
  for (const n of [7,8]) {
    const response = await open(n);
    assert.equal(response.status,200);
    const data = await response.json();
    assert.equal(data.absolutePath,file);
    assert.deepEqual(data.context.filter(row=>row.selected).map(row=>row.text),[chunks[n-7].text]);
    assert.equal(data.reference.sha256, sha256);
    assert.equal(data.reference.location, location(n));
  }
  for(const mode of ['original','accepted_view']){
    const tracked={...receipt,warnings:['DOCX 修订视图：'+mode,'DOCX 包含修订记录']};
    events=[...readPair('tracked',tracked,3),message];
    const response=await open(7);
    assert.equal(response.status,200);
    const data=await response.json();
    assert.equal(data.reference.revision_mode,mode);
    assert.equal(data.absolutePath,undefined,'the physical Word view cannot establish either tracked view');
  }
  events=[...calls,message];
  assert.equal((await open(9)).status,409, 'invented location');
  assert.equal((await open(7,'another')).status,404, 'different session');
  events=[...readPair('other',receipt,3,'unrelated_tool'),message];
  assert.equal((await open(7)).status,409, 'unrelated tool result');
  events=[...readPair('other',receipt,3,reader,0),message];
  assert.equal((await open(7)).status,409,'a bare repeated address cannot borrow a different turn');
  const followup={...message,data:{...message.data,message:{id:'reply',content:[{type:'text',text:'“付款比例：60%。” '+location(7)}]}}};
  events=[...readPair('earlier',receipt,3,reader,0),followup];
  assert.equal((await open(7)).status,200,'a follow-up can reuse the uniquely quoted passage without reading the file again');
  events=[...calls,...readPair('again',receipt,6),message];
  assert.equal((await open(7)).status,200,'repeated read of the same source');
  events=[...calls,...readPair('second',{...receipt,path:'其他订单.docx'},6),message];
  assert.equal((await open(7)).status,409,'indistinguishable locations in different originals');
  const secondFile = join(workspace, '补充协议.docx');
  await copyFile(file, secondFile);
  const amended = {...receipt, path:'补充协议.docx', chunks:[{...chunks[0], text:'付款比例：40%。'}]};
  const lines = [chunks[0].text, amended.chunks[0].text].map(text => text + ' ' + location(7));
  events = [...calls, ...readPair('amendment', amended, 6), {...message, data:{...message.data,
    message:{content:[{type:'text', text:lines.join('\n')}]}}}];
  paths = [file, secondFile];
  for (const [index, expected] of [file, secondFile].entries()) {
    const selected = await open(7, 'here', lines[index]);
    assert.equal(selected.status, 200, 'the clicked passage identifies the document');
    assert.equal((await selected.json()).absolutePath, expected);
  }
  assert.equal((await open(7, 'here', '无关文字')).status, 409);
  const partial = '补充协议另有约定 ' + location(7);
  events = [...readPair('original', receipt, 3, reader, 0), ...readPair('amendment', amended, 6, reader, 0),
    {...message, data:{...message.data, message:{content:[{type:'text', text:lines[0]+'\n'+partial}]}}}];
  assert.equal((await open(7, 'here', partial)).status, 409, 'a partial citation cannot borrow a full quotation from a sibling line');
  const sameClause = {...amended, chunks:receipt.chunks};
  const citeFile = path => path + '：' + chunks[0].text + ' `' + location(7) + '`';
  const replyFor = labels => ({...message, data:{...message.data, message:{content:[
    {type:'text', text:labels.map(path => '- ' + citeFile(path)).join('\n')}
  ]}}});
  events = [...calls, ...readPair('same-clause', sameClause, 6), replyFor([receipt.path, sameClause.path])];
  for (const [path, expected] of [[receipt.path, file], [sameClause.path, secondFile]]) {
    const selected = await open(7, 'here', citeFile(path).replaceAll('`', ''));
    assert.equal(selected.status, 200, 'the saved file label distinguishes identical clauses');
    assert.equal((await selected.json()).absolutePath, expected);
  }
  assert.equal((await open(7, 'here', citeFile('其他' + receipt.path))).status,409,'filename substrings are not evidence');
  events = [...calls, ...readPair('same-clause', sameClause, 6), replyFor([receipt.path])];
  assert.equal((await open(7, 'here', citeFile(sameClause.path))).status,409,'the clicked file must also be named in the saved answer');
  events = [...calls, replyFor([sameClause.path])];
  assert.equal((await open(7, 'here', citeFile(sameClause.path))).status,409,'a lone receipt for another file must not satisfy an explicit label');
  for (const formatted of [
    '> ' + citeFile(receipt.path),
    '| ' + citeFile(receipt.path) + ' |',
    '| ' + receipt.path + '：' + chunks[0].text + ' | `' + location(7) + '` |',
    '| ' + citeFile(receipt.path) + ' | ' + citeFile(sameClause.path) + ' |',
  ]) {
    events = [...calls, ...readPair('same-clause', sameClause, 6), {...message, data:{...message.data,
      message:{content:[{type:'text', text:formatted}]}}}];
    assert.equal((await open(7, 'here', citeFile(receipt.path))).status,200,formatted);
  }
  const short = receipt.path + '：60% `' + location(7) + '`';
  events = [...calls, {...message, data:{...message.data, message:{content:[{type:'text', text:'> '+short}]}}}];
  assert.equal((await open(7, 'here', short)).status,200,'a unique same-turn locator still works with a short quote');
  const shortAmendment = amended.path + '：40% `' + location(7) + '`';
  const mixedReply = line => ({...message, data:{...message.data, message:{content:[
    {type:'text', text: citeFile(receipt.path) + '\n' + line}
  ]}}});
  events = [...calls, ...readPair('amendment', amended, 6), mixedReply(shortAmendment)];
  const mixed = await open(7, 'here', shortAmendment.replaceAll('`', ''));
  assert.equal(mixed.status,200,'a full quote in a sibling document does not suppress a verifiable short quote');
  assert.equal((await mixed.json()).absolutePath,secondFile);
  for (const [saved, displayed] of [['“40%”','“40%”'], ['**40%**','40%']]) {
    events = [...calls, ...readPair('amendment', amended, 6), mixedReply(shortAmendment.replace('40%', saved))];
    assert.equal((await open(7, 'here', shortAmendment.replace('40%', displayed))).status,200,'a marked short quotation still identifies its source');
  }
  const wrongRate = shortAmendment.replace('40%', '70%');
  events = [...readPair('amendment', amended, 6), mixedReply(wrongRate)];
  assert.equal((await open(7, 'here', wrongRate)).status,409,'a named short quote must occur in the actual document');
  for (const [value, excerpt, expected] of [
    ['140%', '40%', 409], ['负40%', '40%', 409], ['− 40%', '40%', 409],
    ['40‰', '40', 409], ['40 ‱', '40', 409], ['0.40%', '40%', 409],
    ['负40%', '负40%', 200], ['− 40%', '− 40%', 200], ['40‰', '40‰', 200],
    ['140%或40%', '40%', 200],
  ]) {
    const source = {...amended, chunks:[{...chunks[0], text:'调整为' + value + '。'}]};
    const line = shortAmendment.replace('40%', excerpt);
    events = [...readPair('amendment', source, 6), mixedReply(line)];
    assert.equal((await open(7, 'here', line)).status, expected, value + ' quoted as ' + excerpt);
  }
  events = [...calls, ...readPair('amendment', amended, 6, reader, 0), mixedReply(shortAmendment)];
  assert.equal((await open(7, 'here', shortAmendment)).status,409,'short excerpts do not borrow an earlier turn receipt');
  events = [...calls, ...readPair('other-folder', {...receipt, path:'附件/'+receipt.path}, 6), replyFor([receipt.path])];
  assert.equal((await open(7, 'here', citeFile(receipt.path))).status,409,'same filename in different folders');
  const nestedPath = '附件/' + receipt.path, nestedFile = join(workspace, nestedPath);
  await mkdir(join(workspace, '附件'));
  await copyFile(file, nestedFile);
  paths.push(nestedFile);
  events = [...calls, ...readPair('other-folder', {...receipt, path:nestedPath}, 6), replyFor([nestedPath])];
  const nested = await open(7, 'here', citeFile(nestedPath));
  assert.equal(nested.status,200,'an exact relative path resolves files with the same name');
  assert.equal((await nested.json()).absolutePath,nestedFile);
  events = [...calls, ...readPair('old-version', {...receipt, sha256:'f'.repeat(64)}, 6), replyFor([receipt.path])];
  assert.equal((await open(7, 'here', citeFile(receipt.path))).status,409,'same file in two versions');
  events=[...calls,message];paths=[];
  assert.equal((await open(7)).status,403,'an upload outside the chat workspace must still be associated');
  paths=[file];await writeFile(file,'变更后的文件');
  assert.equal((await open(7)).status,409,'changed original');
  await rm(file);
  assert.equal((await open(8)).status,404,'removed original');
});
