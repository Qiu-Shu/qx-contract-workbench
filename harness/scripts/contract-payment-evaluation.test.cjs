const { test } = require('node:test');
const assert = require('node:assert/strict');
const cases = require('./contract-payment-cases.json');
const { assessFunctional } = require('./practice-e2e-checks.cjs');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const {paymentEvaluationPaths, lockPaymentEvaluation} = require('./skill-eval-campaign.cjs');
const {createBudget} = require('./skill-eval-budget.cjs');

function observation(scenario) {
  const expected = scenario.payment_expectation;
  const location = index => 'word/document.xml:body/p[' + (index + 1) + ']:chars:0-30';
  const citations = expected.clauses.map(([path, index]) => ({
    path, chunk: index, version: 1, status: 'matched', sha256: 'abc',
    quote: scenario.materials[path][index]
  }));
  const response = ['条款关系：' + expected.relationship, '适用比例：' + expected.rate,
    ...citations.map(c => c.path + '：' + c.quote + ' `' + location(c.chunk) + '`')].join('\n');
  const success = (name, result) => ({name, result: {executed: true, is_error: false, result}});
  const reads = Object.entries(scenario.materials).map(([path, body]) => success('read_case_material', {
    path, case_id: 'case', material_version: 1, sha256: 'abc', total_chunks: body.length,
    chunks: body.map((text, ordinal) => ({text, ordinal, location:location(ordinal)}))
  }));
  const source_hashes = Object.fromEntries(Object.keys(scenario.materials).map(path => [path,'abc']));
  const materials = Object.keys(scenario.materials).map(path => ({path, version:1, sha256:'abc'}));
  return { scenario, completed: true, response, actual: {finalized: true, source_unchanged: true, source_hashes,
    notes_complete: true, case: {case:{id:'case'}, materials, notes: [{id: 'note', kind: 'contract_review', verification:'matched', content: response, citations}]}},
    rounds: [{toolResults: [...reads, success('record_case_note', {id: 'note'})]}] };
}

for (const scenario of cases) {
  test(scenario.id + ' checks the classification, applicable percentage and both sources', () => {
    const evaluate = mutate => {
      const obs = observation(scenario);
      if (mutate) mutate(obs);
      return assessFunctional(obs);
    };
    assert.equal(evaluate().functionalPassed, true);
    assert.equal(evaluate().qualityPassed, null);
    for (const change of [
      obs => {obs.response = obs.response.replace(scenario.payment_expectation.relationship, '未作判断');},
      obs => {obs.response = obs.response.replace(scenario.payment_expectation.rate, '100%');},
      obs => {obs.response += '\n条款关系：未作判断';},
      obs => {obs.response = obs.response.split('\n').slice(0, -1).join('\n');},
      obs => {obs.response = obs.response.replace(/`word[^`]+`/, '`word/document.xml:body/p[999]:chars:0-30`');},
      obs => {obs.response = obs.response.replaceAll('`', '');},
      obs => {obs.response = obs.response.split('\n').map((line,i) => i === 2 ? '~~~\n'+line : line).join('\n')+'\n~~~';},
      obs => {obs.actual.case.notes[0].citations.pop();},
      obs => {obs.actual.case.notes[0].citations[0].version++;},
      obs => {obs.actual.case.notes[0].citations[0].chunk++;},
      obs => {obs.actual.case.notes[0].citations[0].status = 'unverified';},
      obs => {obs.rounds[0].toolResults[0].result.result.case_id = 'another-case';},
      obs => {obs.actual.case.materials[0].version++;},
      obs => {obs.rounds[0].toolResults[0].result.result.chunks.shift();}
    ]) assert.equal(evaluate(change).functionalPassed, false, String(change));
  });
}

test('read coverage counts distinct paragraph positions, including repeated boilerplate', () => {
  const scenario = structuredClone(cases[0]);
  const [file, paragraphs] = Object.entries(scenario.materials)[0];
  paragraphs[4] = paragraphs[3];
  const obs = observation(scenario);
  const page = obs.rounds[0].toolResults[0].result.result;
  assert.equal(page.path, file);
  assert.equal(assessFunctional(obs).functionalPassed, true);
  page.chunks.splice(4, 1);
  assert.equal(assessFunctional(obs).functionalChecks.allSourceParagraphsRead, false);
});

test('the workflow’s Markdown citation list stays clickable and counts as evidence', () => {
  const obs = observation(cases[0]);
  obs.response = obs.response.split('\n').map((line, i) => i < 2 ? line : '- ' + line).join('\n');
  assert.equal(assessFunctional(obs).functionalPassed, true);
  const lines = obs.response.split('\n');
  obs.response = [...lines.slice(0,2), '- ~~~', ...lines.slice(2).map(line => '  ' + line), '  ~~~'].join('\n');
  assert.equal(assessFunctional(obs).functionalChecks.bothSourcesInReply, false);
});

test('a review carrying an additional unverified citation cannot pass citation verification', () => {
  const obs = observation(cases[0]);
  const note = obs.actual.case.notes[0];
  note.citations.push({...note.citations[0], status:'unverified', quote:'单方补入的约定'});
  note.verification = 'unverified';
  assert.equal(assessFunctional(obs).functionalChecks.matchedCitationsSaved, false);
});

test('all three scenarios share one five-yuan budget across retries', async t => {
  const paths = cases.map(row => paymentEvaluationPaths(__dirname, [row.id], {}));
  assert.equal(new Set(paths.map(p => p.budgetFile)).size, 1);
  assert.equal(paths[0].cap, 5);
  assert.throws(() => paymentEvaluationPaths(__dirname, [cases[0].id, 'corporate'], {}));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qx-payment-budget-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const budgetFile = path.join(dir, 'budget.json');
  const release = await lockPaymentEvaluation(budgetFile);
  try {
    await assert.rejects(lockPaymentEvaluation(budgetFile), {code: 'EADDRINUSE'});
    const budget = createBudget(budgetFile, paths[0].cap);
    budget.reserve('first-inflight', 2);
    budget.settle(budget.reserve('unknown-usage', 2), null);
  } finally { release(); }
  const retry = createBudget(budgetFile, paths[1].cap);
  assert.equal(retry.total(), 4);
  assert.throws(() => retry.reserve('over-cap', 1.01), /protection/);
});

for (const scenario of cases) {
  test(scenario.id + ' through real offline MCP', {skip: !process.env.QX_TEST_PYTHON, timeout: 90000}, async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(),'qx-payment-mcp-'));
    const harness = path.resolve(__dirname, '..');
    fs.cpSync(path.join(harness, 'bridge'), path.join(root, 'bridge'), {recursive:true});
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.copyFileSync(path.join(__dirname, 'contract-payment-cases.json'), path.join(root, 'scripts/contract-payment-cases.json'));
    t.after(() => fs.rmSync(root, {recursive:true, force:true, maxRetries:5, retryDelay:200}));
    const child = spawn(process.env.QX_TEST_PYTHON, ['-X','utf8',path.join(root,'bridge/practice_eval_session.py'),'offline',scenario.id], {
      windowsHide:true, signal:t.signal, stdio:['pipe','pipe','inherit'],
      env:{...process.env, PYTHONIOENCODING:'utf-8', QX_LEGACY_ROOT:path.join(harness,'legacy')}
    });
    const closed = new Promise((resolve,reject) => {child.once('error',reject);child.once('close',resolve);});
    const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
    const next = async () => JSON.parse((await lines.next()).value);
    const send = async command => {child.stdin.write(JSON.stringify(command)+'\n');return next();};
    try {
      const ready = await next();
      assert.deepEqual(ready.material_paths, Object.keys(scenario.materials));
      const toolResults = [];
      const call = async (name,args) => {
        const result = await send({name,arguments:{case_id:ready.case_id,...args}});
        assert.equal(result.is_error,false,JSON.stringify(result));
        toolResults.push({name,result});
        return result.result;
      };
      for (const path of ready.material_paths) {
        let start = 0;
        let pages = 0;
        do {
          start = (await call('read_case_material',{path,start,limit:2})).next_start;
          pages++;
        } while (start != null);
        if (scenario.materials[path].length > 2) assert.ok(pages > 1);
      }
      const {response: example, actual} = observation(scenario);
      const citations = actual.case.notes[0].citations.map(({path,quote}) => ({path,quote}));
      const response = [...example.split('\n').slice(0,2), ...citations.map(({path,quote}) => {
        const chunk = toolResults.filter(call => call.result.result.path === path)
          .flatMap(call => call.result.result.chunks).find(chunk => chunk.text === quote);
        return path + '：' + quote + ' `' + chunk.location + '`';
      })].join('\n');
      await call('record_case_note',{kind:'contract_review',content:response,citations});
      const saved = await send({op:'finalize'});
      const assessment = assessFunctional({scenario,response,completed:true,rounds:[{toolResults}],actual:saved});
      assert.equal(assessment.functionalPassed,true,JSON.stringify(assessment.functionalChecks));
    } finally {
      child.stdin.end();
      assert.equal(await closed,0);
    }
  });
}
