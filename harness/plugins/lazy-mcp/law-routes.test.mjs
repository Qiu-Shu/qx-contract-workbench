import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {registerLawRoutes} from './law-routes.mjs';

test('desktop law routes use the public tools, reject cross-origin operations and verify file bytes',async()=>{
  const workspace=await mkdtemp(join(tmpdir(),'qx-law-routes-')), root=join(workspace,'.qx-law-library'), routes=new Map(), calls=[];
  const data=Buffer.from('official-original-fixture'), sha=createHash('sha256').update(data).digest('hex');
  const file=join(root,'supplements',sha+'.pdf');
  const connection={call:async(...args)=>{calls.push(args);return {structuredContent:{state:'ready'}}}};
  registerLawRoutes({connection:{fetch:{register:spec=>routes.set(spec.path,spec.fetch)}}},connection,{cwd:workspace,args:['knowledge_server.py','--workspace','.'],env:{QX_LAW_LIBRARY_ROOT:''}});
  const search=routes.get('/api/qx-law/search'), original=routes.get('/api/qx-law/original');
  const request=origin=>new Request('http://dsh.internal/api/qx-law/search',{method:'POST',headers:{host:'localhost:1234',origin,'x-qx-law':'1'},body:JSON.stringify({query:'示例法'})});
  const download=(hash,format)=>original(new Request('http://dsh.internal/api/qx-law/original?'+new URLSearchParams({sha256:hash,format})));
  try{
    assert.equal((await search(request('http://other.test'))).status,403);assert.equal(calls.length,0);
    assert.deepEqual(await (await search(request('http://localhost:1234'))).json(),{state:'ready'});
    assert.equal(calls[0][0],'search_law');assert.deepEqual(calls[0][1],{query:'示例法'});
    for(const [route,tool] of [['search','search_precedent'],['read','read_precedent']]){
      const endpoint=routes.get('/api/qx-law/precedents/'+route);
      assert.equal((await endpoint(request('http://other.test'))).status,403);
      await endpoint(request('http://localhost:1234'));assert.equal(calls.at(-1)[0],tool);
    }
    await mkdir(join(root,'supplements'),{recursive:true});await writeFile(file,data);
    const valid=await download(sha,'pdf');assert.equal(valid.status,200);assert.deepEqual(Buffer.from(await valid.arrayBuffer()),data);
    await writeFile(join(root,'supplements',sha+'.html'),data);
    const page=await download(sha,'html');assert.equal(page.headers.get('content-type'),'text/plain; charset=utf-8');
    assert.equal(page.headers.get('content-disposition'),'attachment; filename="official-'+sha.slice(0,12)+'.txt"');
    assert.equal(page.headers.get('x-content-type-options'),'nosniff');assert.deepEqual(Buffer.from(await page.arrayBuffer()),data);
    assert.equal((await download('../'+sha,'pdf')).status,400);assert.equal((await download(sha,'exe')).status,400);
    await writeFile(file,'wrong bytes');assert.equal((await download(sha,'pdf')).status,404);
  }finally{await rm(workspace,{recursive:true,force:true})}
});

