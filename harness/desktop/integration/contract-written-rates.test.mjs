import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compareContracts} from './contract-compare.mjs';

test('written Chinese payment rates compare by exact value and in clause order',async t=>{
  const root=await mkdtemp(join(tmpdir(),'qx-written-rates-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  for(const [before,after,changed] of [
    ['百分之六十','百分之五十',true],['百分之六十','60%',false],
    ['百分之零点零五','0.05%',false],['百分之零点零五','百分之零点零六',true],
    ['百分之一百零五','105%',false],['负百分之二点五','−2.50%',false],
    ['百分之负二点五','2.5%',true],['千分之五','0.5%',false],
    ['万分之五','0.05%',false],['百分之六十、40%','60%、百分之四十',false],
    ['百分之六十、40%','40%、百分之六十',true],['百分之陆拾','60%',false],
    ['百分之百','100%',false],['百分之一百一十','110%',false],
    ['千分之一千零五','1005‰',false],['百分之玖拾玖点玖伍','99.95%',false],
    ['百分之一百二','102%',true],['百分之一百二','百分之一百三',true],
    ['壹元整','贰元整',false],['一百件中六十件','一百件中五十件',false],
  ]){
    await writeFile(join(root,'a.txt'),'应付比例为'+before+'。');
    await writeFile(join(root,'b.txt'),'应付比例为'+after+'。');
    const result=await compareContracts({root,sessionId:'s'},'a.txt','b.txt');
    assert.equal(result.changes[0].facets.includes('ratio'),changed,before+' → '+after);
  }
});
