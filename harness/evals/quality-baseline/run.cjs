const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process'),{randomUUID}=require('node:crypto');
const root=path.resolve(__dirname,'../..'),args=process.argv.slice(2),live=args.includes('--live');
const legal=args.includes('--legal-knowledge');
const withAmendment=args.includes('--with-amendment');
const selected=args.filter(a=>a.startsWith('--case=')).map(a=>a.slice(7));
if(withAmendment&&(!legal||selected.length!==1||!['law-kb-amendment','law-kb-amendment-repeat'].includes(selected[0])))
 throw Error('--with-amendment requires a single selected legal amendment case.');
if(args.some(a=>!['--live','--legal-knowledge','--with-amendment'].includes(a)&&!a.startsWith('--case='))||
 selected.some(id=>!legal||!require('./legal-knowledge/campaign.cjs').cases.some(c=>c.id===id))||
 new Set(selected).size!==selected.length)throw Error('Use --legal-knowledge [--live] [--case=<known legal case id>].');
const cap=legal?process.env.QX_LEGAL_KB_BUDGET_CNY:process.env.QX_EVAL_BUDGET_CNY;
if(legal&&live&&!cap)throw Error('Legal knowledge live evaluation requires its own QX_LEGAL_KB_BUDGET_CNY. No calls made.');
if(live&&(process.env.QX_REAL_MODEL_TEST!=='1'||!cap||!process.env.DEEPSEEK_API_KEY))throw Error('Live evaluation needs explicit QX_REAL_MODEL_TEST=1, QX_EVAL_BUDGET_CNY and DEEPSEEK_API_KEY. No calls made.');
const budgetLedger=legal&&(live||process.env.QX_LEGAL_KB_BUDGET_GROUP)
 ?require('./provider.cjs').legalLedgerName(process.env.QX_LEGAL_KB_BUDGET_GROUP):undefined;
const runId=new Date().toISOString().replaceAll(/[:.]/g,'-')+'-'+randomUUID().slice(0,8);
const directory=path.join(root,'.local/quality-baseline',runId);fs.mkdirSync(directory,{recursive:true});
const sources=['run.cjs','network-policy.cjs','preload.cjs','guarded-python.py','cases.cjs','provider.cjs','kernel.mjs','relay.py','checks.cjs','assertions.js','promptfooconfig.cjs','live.mjs','package-lock.json'].map(f=>path.join(__dirname,f));
if(legal)for(const name of ['campaign.cjs','legal_review_fixture.py','scenarios.json','amendment-scripted.cjs','amendment-audit.mjs','amendment-assertion.cjs'])sources.push(path.join(__dirname,'legal-knowledge',name));
for(const name of ['authority-check','case-comparison','issue-memo','lecture-source-pack'])sources.push(path.join(root,'config/skills/qx-'+name+'/SKILL.md'));
sources.push(path.join(root,'workspace-seed/legal-library/workbench/legal-research.md'));
fs.writeFileSync(path.join(directory,'manifest.json'),JSON.stringify({startedAt:new Date().toISOString(),mode:live?'live':'scripted',node:process.version,
 qualityStatus:'not_reviewed',suite:legal?'legal-knowledge':'workflow',selectedCases:selected.length?selected:null,budgetLedger,syntheticOnly:!legal,publicLawAndSyntheticOnly:legal,...(legal&&{lawCorpus:withAmendment?'two-laws-and-amendment-xii':'two-laws'}),sourceHashes:sources.map(file=>({path:path.relative(root,file).replaceAll('\\','/'),sha256:require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex')}))},null,2)+'\n');
const env={...process.env,QX_EVAL_RUN_ID:runId,QX_EVAL_BUDGET_CNY:cap||'',QX_EVAL_SUITE:legal?'legal-knowledge':'workflow',QX_EVAL_MODE:live?'live':'scripted',
 QX_EVAL_WITH_AMENDMENT:withAmendment?'1':'0',
 PROMPTFOO_DISABLE_TELEMETRY:'1',PROMPTFOO_DISABLE_UPDATE:'1',PROMPTFOO_DISABLE_REMOTE_GENERATION:'true',
 PROMPTFOO_DISABLE_REDTEAM_REMOTE_GENERATION:'true',PROMPTFOO_DISABLE_SHARING:'1',PROMPTFOO_DISABLE_SHARE_EMAIL_REQUEST:'1',
 NODE_OPTIONS:'',QX_EVAL_NETWORK_LOG:path.join(directory,'network.jsonl'),
 PROMPTFOO_CONFIG_DIR:path.join(directory,'promptfoo'),PYTHONIOENCODING:'utf-8'};
if(!live)for(const key of ['DEEPSEEK_API_KEY','OPENAI_API_KEY','ANTHROPIC_API_KEY'])env[key]='';
const cli=path.join(__dirname,'node_modules/promptfoo/dist/src/main.js');
if(!fs.existsSync(cli))throw Error('Install the isolated development dependencies: cd evals/quality-baseline; npm ci.');
const result=spawnSync(process.execPath,['--require',path.join(__dirname,'preload.cjs'),cli,'eval','--config',path.join(__dirname,'promptfooconfig.cjs'),
 '--no-cache','--no-progress-bar','--max-concurrency','1',...(selected.length?['--filter-pattern','^(?:'+selected.join('|')+')$']:[]),
 '--output',path.join(directory,'promptfoo.json')],{cwd:__dirname,env,stdio:'inherit',windowsHide:true});
console.log('Evidence: '+directory+'; mode '+env.QX_EVAL_MODE+'; legal quality: not reviewed');
if(result.error)console.error(result.error.message);process.exitCode=result.status??1;
if(legal)for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
 if(!entry.isDirectory()||!entry.name.startsWith('law-kb-amendment-'))continue;
 const file=path.join(directory,entry.name,'result.json');
 if(fs.existsSync(file)){
  const {id,amendmentAudit:a}=JSON.parse(fs.readFileSync(file,'utf8'));
  console.log(id+' 同一回答依据覆盖'+(a?.passed?'通过':'未通过')+'，'+(a?.missing?.length?'缺项 '+a.missing.join('、')+'。':'')+'详情见 '+file);
 }
}
try{
 const network=require('./network-policy.cjs').summarize(env.QX_EVAL_NETWORK_LOG);
 network.passed=network.passed&&network.telemetryPatched&&network.configProbePatched&&network.guardedProcesses.some(p=>p.runtime==='node')
  &&network.guardedProcesses.some(p=>p.runtime==='python')&&(live||network.modelRequests===0);
 fs.writeFileSync(path.join(directory,'network-summary.json'),JSON.stringify(network,null,2)+'\n');
 if(!network.passed){console.error('Evaluation network policy failed; inspect network-summary.json');process.exitCode=1;}
}catch(error){console.error('Network audit missing or invalid: '+error.message);process.exitCode=1;}
