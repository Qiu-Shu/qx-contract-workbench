const {test} = require('node:test');
const assert = require('node:assert/strict');
const {PassThrough} = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {observeHarnessOutput, diagnosticReport, createEventLog} = require('./host-recovery.cjs');

test('a split ready line reaches the supervisor while arbitrary stdout and stderr stay out of diagnostics', () => {
  const child = {stdout:new PassThrough(), stderr:new PassThrough()};
  const ready = [], events = [];
  observeHarnessOutput(child, 3080, url => ready.push(url), event => events.push(event));
  child.stdout.write('synthetic-case PRIVATE\n' + 'X'.repeat(70000));
  child.stdout.write('\ndsh web: http://127.0.0.1:3080/?to');
  child.stdout.write('ken=synthetic-token\r\n');
  child.stderr.write('private-secret'); child.stderr.write(' more');
  assert.deepEqual(ready, ['http://127.0.0.1:3080/?token=synthetic-token']);
  assert.deepEqual(events, ['child_stderr']);
});

test('support export reads only known metadata from bounded desktop and host logs', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qx-diag-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const log = createEventLog(root, 'host');
  log('startup_timeout', {elapsedMs:120000, errorName:'SYNTHETICSECRET', message:'SYNTHETICCASE'});
  log('child_ready', {childPid:123});
  fs.writeFileSync(path.join(root, '.local/host.log'), 'SYNTHETICCASE raw stdout');
  const events = path.join(root, '.local/host-events.jsonl');
  fs.appendFileSync(events, JSON.stringify({time:new Date().toISOString(), event:'SYNTHETICCASE', url:'SYNTHETICTOKEN'})+'\n');
  const r = diagnosticReport(root, '0.2.20');
  assert.deepEqual(r.events.map(e => e.event), ['startup_timeout','child_ready']);
  assert.equal(r.events[0].elapsedMs, 120000);
  assert.equal(r.appVersion,'0.2.20');
  assert.doesNotMatch(JSON.stringify(r), /SYNTHETIC|qx-diag-|host\.log/);
});
