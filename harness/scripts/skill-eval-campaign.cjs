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
 return boundedCampaign(root, 'contract-payment-evaluation');
}

function specialtyEvaluationPaths(root, selected, env=process.env) {
 const ids = ['qx-litigation-drafting','qx-employment-review','qx-corporate-records','qx-compliance-work','qx-ip-register'];
 const skillFor = id => id.replace(/-recheck[0-9]*$/, '');
 if (!selected.some(id => ids.some(skill => id === skill || id.startsWith(skill + '-')))) return null;
 const exists = id => require('node:fs').existsSync(path.join(root, 'evals/practice-specialties', id + '.json'));
 if (new Set(selected.map(skillFor)).size !== selected.length || !selected.every(id => ids.includes(skillFor(id)) && exists(id)) ||
     env.QX_SKILL_EVAL_CAMPAIGN || env.QX_SKILL_EVAL_SNAPSHOT)
  throw Error('Run each specialty once per batch, separately from other campaigns');
 return boundedCampaign(root, 'practice-specialties-20261126');
}

function boundedCampaign(root, folder) {
 // All worktrees of the same checkout share one ledger, independent of run ID.
 const commonDir = require('node:child_process').execFileSync('git',
  ['rev-parse','--path-format=absolute','--git-common-dir'], {cwd:root,encoding:'utf8',windowsHide:true}).trim();
 const dir = path.join(path.dirname(commonDir),'harness','.local',folder);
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

module.exports={evaluationPaths,paymentEvaluationPaths,specialtyEvaluationPaths,lockPaymentEvaluation};
