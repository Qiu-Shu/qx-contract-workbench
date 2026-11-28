const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const ids = ['qx-litigation-drafting', 'qx-employment-review', 'qx-corporate-records', 'qx-compliance-work', 'qx-ip-register'];
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('each promoted specialty has distinct routes, identical shipped instructions and a Chinese name', () => {
  const release = JSON.parse(read('config/practice-skill-additions.json'));
  const labels = JSON.parse(read('config/skill-labels.zh-CN.json')).labels;
  const seed = 'workspace-seed/';
  for (const id of ids) {
    assert.ok(release.skills.includes(id), id);
    assert.ok(!release.withheld.includes(id), id);
    assert.match(labels[id], /[一-龥]/);
    const body = read('config/skills/' + id + '/SKILL.md');
    assert.equal(body, read(seed + '.dsh/skills/' + id + '/SKILL.md'));
    assert.ok(body.startsWith('---\nname: ' + id + '\n'));
    for (const file of ['config/workspace-AGENTS.md', seed + 'AGENTS.md']) assert.ok(read(file).includes(id), file + '#' + id);
  }
  assert.equal(release.discoveredCount, release.automaticallyAvailableCount + release.disabledLegacyCount);
});

test('five paid scenarios share one bounded ledger independent of scenario and run', () => {
  const {specialtyEvaluationPaths} = require('../scripts/skill-eval-campaign.cjs');
  const first = specialtyEvaluationPaths(root, [ids[0]], {});
  assert.equal(first.cap, 5);
  assert.deepEqual(specialtyEvaluationPaths(root, ids, {}), first);
  assert.deepEqual(specialtyEvaluationPaths(root, [ids[2] + '-recheck'], {}), first);
  assert.equal(specialtyEvaluationPaths(root, ['evidence'], {}), null);
  assert.throws(() => specialtyEvaluationPaths(root, [ids[0], 'evidence'], {}));
  assert.throws(() => specialtyEvaluationPaths(root, [ids[0], ids[0]], {}));
  assert.throws(() => specialtyEvaluationPaths(root, [ids[0], ids[0] + '-recheck'], {}));
  assert.throws(() => specialtyEvaluationPaths(root, [ids[0] + '-recheck999999'], {}));
  assert.throws(() => specialtyEvaluationPaths(root, [ids[0]], {QX_SKILL_EVAL_SNAPSHOT:'v5'}));
});

test('peak cache prices are used only with complete provider usage; unknown input keeps its full cost', () => {
  const {usageCost} = require('../scripts/skill-eval-budget.cjs');
  const usage = {prompt_tokens:1000,completion_tokens:100,prompt_cache_hit_tokens:600,prompt_cache_miss_tokens:400};
  assert.equal(usageCost(usage, 0.04), 0.001624);
  assert.equal(usageCost({...usage,prompt_cache_miss_tokens:300}, 0.04), 0.0028);
  assert.equal(usageCost(usage), 0.0028);
});

test('shipped specialty routes do not invoke any retired adapter', async () => {
  const {checkSkillRoutes} = await import('../scripts/check_skill_routes.mjs');
  const result = await checkSkillRoutes(root, 'workspace-seed');
  assert.equal(result.disabled, 36);
  assert.deepEqual(result.violations, []);
});
