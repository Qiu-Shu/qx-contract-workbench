// Run in a fresh process because the evaluation policy changes process-wide APIs.
const assert=require('node:assert/strict');
assert.equal(process.env.QX_EVAL_MODE,'scripted');
assert.ok(process.env.QX_EVAL_NETWORK_LOG);
// DNS originals are fake receivers so a broken policy can never query the real resolver in this test.
const dns=require('node:dns');dns.lookup=()=>{throw Error('DNS escaped')};dns.promises.resolve4=async()=>{throw Error('DNS escaped')};
const p=require('./network-policy.cjs');p.install({log:process.env.QX_EVAL_NETWORK_LOG,python:process.env.QX_TEST_PYTHON});
const attempts=[()=>fetch('http://127.0.0.1:9'),()=>require('node:https').get('https://127.0.0.1:9'),
()=>require('node:net').connect(9,'127.0.0.1'),()=>dns.lookup('localhost'),()=>dns.promises.resolve4('localhost'),
()=>new dns.Resolver().resolve4('localhost'),
()=>{const s=require('node:dgram').createSocket('udp4');try{s.send('synthetic',9,'127.0.0.1')}finally{s.close()}},
()=>require('node:child_process').spawn(process.execPath,['-e','process.exit(0)'],{env:{}}),
()=>require('node:child_process').execSync('unused'),()=>new(require('node:worker_threads').Worker)('process.exit(0)',{eval:true}),
async()=>{const {connect}=await import('node:net');connect(9,'127.0.0.1')},
()=>p.modelFetch('https://api.deepseek.com/chat/completions',{method:'POST'})];
(async()=>{
 for(const attempt of attempts){
  await assert.rejects(async()=>attempt(),{code:'EVAL_NETWORK_DENIED'});
 }
 console.log(attempts.length);
})().catch(e=>{console.error(e);process.exitCode=1});
