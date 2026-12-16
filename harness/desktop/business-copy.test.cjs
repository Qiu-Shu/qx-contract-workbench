const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const {createRequire}=require('node:module');
const dsh=createRequire(require.resolve('@deepseek-ai/dsh/package.json'));
const web=createRequire(dsh.resolve('@deepseek-ai/dsh-web-app/package.json'));
const source=fs.readFileSync(web.resolve('@deepseek-ai/dsh-client-ui-chat/client'),'utf8');
const start=source.indexOf('function assistantText('),end=source.indexOf('var TurnTailNodeView_module_css_default',start);
assert.ok(start>=0&&end>start);
const copied=vm.runInNewContext(source.slice(start,end)+';assistantText');
test('native copy excludes internal notes even when model adds a preamble',()=>{
  const text='好的，下面可直接发送：\n【可发送回复】\n您好，请发来合同。\n【律师参考】\n内部策略，请勿发给客户。';
  assert.equal(copied([{kind:'reasoning',text:'思考过程'},{kind:'text',text}]),'您好，请发来合同。');
});
test('ordinary legal answers and incomplete markers keep their original text',()=>{
  for(const text of ['普通法律分析。','【可发送回复】格式不完整'])assert.equal(copied([{kind:'text',text}]),text);
});
const law='LAW:'+'a'.repeat(64),other='LAW:'+'b'.repeat(64);
const header='**本轮独立核验的读取记录**\n\n以下为本轮已读原文节选。对正文断言的支持范围及法律适用仍待核对。';
const original='**适用条件待核**　请核对责任主体。\n\n□ 保管原件。';
const response=[original,header,'※ 法效待核。请确认版本。','《合成法》 ※','「第十条 原句。」 '+law,'「第二段。」 '+law,
  '《合成法》','「第十一条 原句。」 '+other,'原文另有限制，仍需核对。'].join('\n\n');
test('native copy drops technical IDs and generated excerpts but keeps warnings, including trailing notes',()=>{
  const out=copied([{kind:'text',text:response.slice(0,60)},{kind:'text',text:response.slice(60)}]);
  assert.doesNotMatch(out,/LAW:|独立核验|原句|第二段/);
  assert.match(out,/请核对责任主体。[\s\S]*保管原件。[\s\S]*法效待核[\s\S]*原文另有限制/);
  for(const link of [law,'['+law+'](/api/qx-knowledge/citation?reference='+encodeURIComponent(law)+')',
     '[第十条](https://example.invalid/api/qx-knowledge/citation?reference='+encodeURIComponent(law)+')']){
    const clean=copied([{kind:'text',text:'主张　'+link+'，仍需核实。'}]);
    assert.doesNotMatch(clean,/LAW(?::|%3A)|aaaa|qx-knowledge/);
    assert.match(clean,/仍需核实/);
  }
  assert.equal(copied([{kind:'text',text:original+'\n\n'+header+'\n\n还有重要正文。'}]),original+'\n\n'+header+'\n\n还有重要正文。');
});
test('article list deduplicates receipt identity without merging versions and keeps visible qualifications',()=>{
  const layout=require('./integration/citation-layout.cjs');
  const result=layout.lawAnswer(response);
  assert.deepEqual(result.records.map(r=>r.reference),[law,law,other]);
  assert.equal(result.body,copied([{kind:'text',text:response}]));
  assert.match(result.body,/适用条件待核/);
  assert.ok(!layout.lawAnswer(original+'\n\n'+header+'\n\n「摘录」 抄写内容。').records.length);
});
