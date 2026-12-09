import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {fixture} from './helpers.mjs';
import {apply} from '../plugins/knowledge/index.mjs';
test('real library upload classifies, links, indexes and preserves saved files when linking changes',async()=>{
  const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
  const workspace=await mkdtemp(join(tmpdir(),'qx-library-upload-'));
  const f=fixture(),routes=new Map(),cleanup=[];f.add('upload');let rejectLink=false;
  const oldLegacy=process.env.QX_LEGACY_ROOT;process.env.QX_LEGACY_ROOT=join(root,'legacy');
  apply({connection:{fetch:{register:r=>routes.set(r.path,r)}},serial:async(name,data)=>{if(rejectLink&&name==='qx/knowledge/document')throw Error('simulated scope changed');return f.listeners.get(name)?.(data);},effect:fn=>cleanup.push(fn())},{workspace,python:process.env.QX_TEST_PYTHON||(process.platform==='win32'?'python':'python3')});
  const call=async(route,body,scope,signal)=>routes.get('/api/qx-knowledge/'+route).fetch(new Request('http://localhost/api/qx-knowledge/'+route,{method:body?'POST':'GET',headers:{'x-qx-knowledge':'1','x-qx-session':'upload','x-qx-filename':encodeURIComponent('虚构采购合同.txt'),...(scope?{'x-qx-upload-scope':scope}:{})},signal,...(body?{body,duplex:'half'}:{})}));
  const settled=async()=>{for(let i=0;i<60;i++){const result=await(await call('documents')).json();if(result.documents.length&&!result.documents.some(d=>d.busy))return result;await new Promise(r=>setTimeout(r,100));}throw Error('document indexing did not settle');};
  try{
    const originalScope=(await(await call('documents')).json()).uploadScope;
    assert.ok(originalScope);
    const upload=await call('upload','独立虚构测试：验收期限七日，不含任何真实客户资料。',originalScope);assert.equal(upload.status,201);const saved=await upload.json();assert.equal(saved.linkWarning,undefined);
    const list=await settled();assert.equal(list.documents[0].category,'合同与协议');assert.equal(list.documents[0].state,'ready');
    const project=f.store.binding('upload');assert.equal(f.store.resources(project)[0].document,saved.id);
    rejectLink=true;const second=await(await call('upload','第二版独立虚构测试材料。')).json();assert.match(second.linkWarning,/无需重复上传/);const both=await settled();assert.equal(both.total,2);assert.equal(f.store.resources(project).length,1);
    const directory=join(workspace,'knowledge','documents'),before=await readdir(directory);
    const cancel=new AbortController();
    const stream=new ReadableStream({start(controller){controller.enqueue(new Uint8Array([97]));}});
    const interrupted=call('upload',stream,originalScope,cancel.signal);
    for(let i=0;i<100&&(await readdir(directory)).length===before.length;i++)await new Promise(resolve=>setTimeout(resolve,10));
    cancel.abort();assert.notEqual((await interrupted).status,201);
    assert.deepEqual((await readdir(directory)).sort(),before.sort());
    f.add('other');f.store.ensureSession('other',{title:'另一虚构工作'});f.store.bind('upload',f.store.binding('other'));
    const changed=(await(await call('documents')).json()).uploadScope;
    assert.ok(changed);assert.notEqual(changed,originalScope);
    const rejected=await call('upload','不可错归的虚构资料',originalScope);assert.equal(rejected.status,409);
    assert.deepEqual((await readdir(directory)).sort(),before.sort());
  }finally{for(const close of cleanup)close();f.service.dispose();if(oldLegacy===undefined)delete process.env.QX_LEGACY_ROOT;else process.env.QX_LEGACY_ROOT=oldLegacy;await rm(workspace,{recursive:true,force:true,maxRetries:3});}
});
