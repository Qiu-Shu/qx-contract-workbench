const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {verifyCandidate} = require('./verify-candidate.cjs');
const digest = text => createHash('sha256').update(text).digest('hex');

test('preserved binaries trace to the approved commit and refuse unsigned promotion', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'candidate-proof-'));
  t.after(() => fs.rm(directory, {recursive:true, force:true}));
  const file = 'Qunxing-Workbench-0.2.21-Setup.exe';
  const commit = 'a'.repeat(40);
  const evidence = {schema:1, version:'0.2.21', os:'win32', arch:'x64', source:{commit,clean:true},
    installer:{file,bytes:3,sha256:digest('exe')}, sourceManifestSha256:digest('{}'), updateManifestSigned:false};
  const writeEvidence = () => fs.writeFile(path.join(directory, 'release-evidence.json'), JSON.stringify(evidence));
  await fs.writeFile(path.join(directory, file), 'exe');
  await fs.writeFile(path.join(directory, 'source-manifest.json'), '{}');
  await writeEvidence();
  assert.equal(await verifyCandidate(directory, commit), digest('exe'));
  await assert.rejects(verifyCandidate(directory, 'b'.repeat(40)), /source commit/);
  await assert.rejects(verifyCandidate(directory, commit, '0'.repeat(40)), /production signatures/);
  evidence.updateManifestSigned = true;
  await writeEvidence();
  await assert.rejects(verifyCandidate(directory, commit), /latest.yml/);
  evidence.updateManifestSigned = false;
  evidence.source.clean = false;
  await writeEvidence();
  await assert.rejects(verifyCandidate(directory, commit), /source commit/);
  evidence.source.clean = true;
  await writeEvidence();
  await fs.writeFile(path.join(directory, 'source-manifest.json'), '[]');
  await assert.rejects(verifyCandidate(directory, commit), /manifest differs/);
  await fs.writeFile(path.join(directory, file), 'EXE');
  await assert.rejects(verifyCandidate(directory, commit), /Installer differs/);
});
