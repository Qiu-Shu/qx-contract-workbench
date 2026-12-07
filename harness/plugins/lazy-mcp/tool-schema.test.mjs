import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {apply} from './index.mjs';

test('model receives the same law tool contract without repeated generated field labels',async()=>{
  const definitions=new Map();
  const ctx={inject(){},on(){},effect(fn,label){if(label==='qx-lazy-mcp.tools')fn()},
    tools:{register(tool){definitions.set(tool.name,tool.parameters);return ()=>{}}}};
  await apply(ctx,{serverName:'qx_knowledge',transport:'stdio'});
  const {tools}=JSON.parse(await readFile(new URL('./catalogs/qx_knowledge.json',import.meta.url)));
  const original=tools.find(t=>t.name==='search_law').inputSchema;
  const actual=definitions.get('mcp__qx_knowledge__search_law');
  assert.equal(actual.title,undefined);
  assert.equal(actual.properties.query.title,undefined);
  assert.deepEqual(actual.required,original.required);
  assert.deepEqual(Object.keys(actual.properties),Object.keys(original.properties));
  for(const [name,property] of Object.entries(original.properties)){
    const {title,...contract}=property;
    assert.deepEqual(actual.properties[name],contract);
  }
});
