const test=require('node:test');
const assert=require('node:assert/strict');
const {lawToolMentions}=require('./citation-layout.cjs');

test('law tool checklist rows retain their exact bounds, keyword, order and repeated calls',()=>{
  const text=[
    '本次使用的工具', '1. `qx_knowledge.search_law`（民法典 第二百三十五条 返还原物）——成功',
    '2. `qx_knowledge.read_law`（民法典 §235）——成功',
    '- mcp__qx_knowledge__read_law（刑法§271）——成功',
    '* **`qx_knowledge.read_law`**（《中华人民共和国公司法》第一百八十九条）——成功',
    '> - `qx_knowledge.read_law` (公司法 第三十五条) ——成功',
    '- `qx_knowledge.read_law`（公司法 第三十五条）——成功',
  ].join('\r\n');
  const rows=lawToolMentions(text);
  assert.deepEqual(rows.map(r=>[r.action,r.title,r.article]),[
    ['search_law','民法典','第二百三十五条'],['read_law','民法典','第235条'],
    ['read_law','刑法','第271条'],['read_law','中华人民共和国公司法','第一百八十九条'],
    ['read_law','公司法','第三十五条'],['read_law','公司法','第三十五条'],
  ]);
  assert.equal(text.slice(rows[0].at,rows[0].toolEnd),'`qx_knowledge.search_law`');
  assert.equal(text.slice(rows[0].toolEnd,rows[0].end),'（民法典 第二百三十五条 返还原物）');
  assert.equal(text.slice(rows[3].at,rows[3].toolEnd),'**`qx_knowledge.read_law`**');
  assert.equal(rows[0].extra,'返还原物');
  assert.equal(rows[1].label,'《民法典》第二百三十五条');
  assert.ok(rows.every(r=>r.outcome==='success'));
  for(const row of rows)assert.match(text.slice(row.end),/^\s*——成功/);
});

test('a reported failed or keyword-only search does not acquire an article from the preceding row',()=>{
  const rows=lawToolMentions('2. `qx_knowledge.search_law`（“公司法 第一百八十九条 股东代表诉讼”）——**工具执行失败**，返回错误。\n'+
    '3. `qx_knowledge.search_law`（“公司法 法定代表人”）——**同上失败**，**0 候选**。');
  assert.deepEqual(rows.map(r=>[r.label,r.article,r.extra,r.outcome]),[
    ['《公司法》第一百八十九条','第一百八十九条','股东代表诉讼','failed'],
    ['《公司法》','','法定代表人','failed']
  ]);
});

test('documented examples, executable code and neighboring lines cannot identify an article',()=>{
  const cmd='`qx_knowledge.read_law`（民法典 §235）——成功';
  const text=['示例：','- '+cmd,'- '+cmd,'','实际使用记录：',cmd,'',
    '```js',cmd,'```','    '+cmd,'<code>'+cmd+'</code>',
    '用法示例：'+cmd,'qx_knowledge.read_law({article:"民法典 第235条"})',
    '- `qx_knowledge.read_law`','（民法典 §235）', '同名字符串 '+cmd,
  ].join('\n');
  const rows=lawToolMentions(text);
  assert.equal(rows.length,1);
  assert.equal(rows[0].at,text.indexOf(cmd,text.indexOf('实际使用记录')));
});

test('a search can name just the law',()=>{
  const rows=lawToolMentions('- qx_knowledge.search_law（民法典）\n- qx_knowledge.search_law（《中华人民共和国公司法》）');
  assert.deepEqual(rows.map(r=>[r.title,r.label,r.article,r.extra,r.outcome]),[
    ['民法典','《民法典》','','',''],['中华人民共和国公司法','《中华人民共和国公司法》','','',''],
  ]);
});

test('preserves fenced list examples, inline examples spanning lines, and code in the query',()=>{
  const cmd='`qx_knowledge.read_law`（民法典 §235）';
  const text=['10. ```example','    '+cmd,'    ```','- ~~~',cmd,'  ~~~',
    '说明：``',cmd,'``','- `qx_knowledge.read_law`（民法典 §235 `示例`）',
    '- `qx_knowledge.read_law`（民法典 §235 <code>示例</code>）',cmd].join('\n');
  const rows=lawToolMentions(text);
  assert.equal(rows.length,1);
  assert.equal(rows[0].at,text.lastIndexOf(cmd));
  assert.equal(rows[0].outcome,'');
});
