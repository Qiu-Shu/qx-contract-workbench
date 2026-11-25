const path=require('node:path');
function evaluationPaths(root,env=process.env){
 const campaign=env.QX_SKILL_EVAL_CAMPAIGN;
 if(campaign&&campaign!=='skill-resume-20261105')throw Error('Unknown authorized campaign');
 const snapshot=env.QX_SKILL_EVAL_SNAPSHOT;
 if(snapshot&&(!campaign||!['v2','v4','v5','v6'].includes(snapshot)))throw Error('Unknown evaluation snapshot');
 const modelRoot=path.join(root,'docs/checks/skills-quality/model');
 const reportRoot=path.join(root,'docs/checks',campaign||'skills-quality');
 return {campaign,reportRoot,lockFile:path.join(modelRoot,'run.lock'),
  budgetFile:campaign?path.join(reportRoot,'budget.json'):path.join(modelRoot,'budget.json'),
  candidateRoot:campaign?path.join(root,'.local',campaign,snapshot?'candidate-'+snapshot:'candidate-skills'):null};
}
function paymentEvaluationPaths(root, selected, env=process.env) {
 const ids = require('./contract-payment-cases.json').map(row => row.id);
 if (!selected.some(id => id.startsWith('contract-payment-'))) return null;
 if (!selected.every(id => ids.includes(id)) || env.QX_SKILL_EVAL_CAMPAIGN || env.QX_SKILL_EVAL_SNAPSHOT)
  throw Error('Run the three payment scenarios separately from other evaluation campaigns');
 // All worktrees of the same checkout share one ledger, independent of run ID.
 const commonDir = require('node:child_process').execFileSync('git',
  ['rev-parse','--path-format=absolute','--git-common-dir'], {cwd:root,encoding:'utf8',windowsHide:true}).trim();
 const dir = path.join(path.dirname(commonDir),'harness','.local','contract-payment-evaluation');
 return {budgetFile:path.join(dir,'budget.json'),cap:5,candidateRoot:null};
}

async function lockPaymentEvaluation(budgetFile) {
 // Windows named pipes close when their owning process exits, including on a crash.
 const key = require('node:crypto').createHash('sha256').update(path.resolve(budgetFile).toLowerCase()).digest('hex').slice(0,32);
 const pipe = process.platform === 'win32' ? '\\\\.\\pipe\\qx-payment-' + key
  : process.platform === 'linux' ? '\0qx-payment-' + key : path.join(require('node:os').tmpdir(),'qx-payment-'+key+'.sock');
 const server = require('node:net').createServer(socket => socket.destroy());
 await new Promise((resolve,reject) => {server.once('error',reject);server.listen(pipe,resolve);});
 return () => server.close();
}

module.exports={evaluationPaths,paymentEvaluationPaths,lockPaymentEvaluation};
