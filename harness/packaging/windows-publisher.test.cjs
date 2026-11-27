const test = require('node:test');
const assert = require('node:assert/strict');
const {publisher} = require('./windows-publisher.cjs');

test('internal candidates need no publisher and production requires both signing mechanisms', () => {
  assert.equal(publisher({}),undefined);
  assert.throws(()=>publisher({QX_RELEASE_CHANNEL:'production'}),/Production requires/);
  assert.throws(()=>publisher({QX_WINDOWS_CERT_SHA1:'bad'}),/thumbprint/);
  const thumbprint = 'ab'.repeat(20);
  assert.throws(()=>publisher({QX_RELEASE_CHANNEL:'production',QX_WINDOWS_CERT_SHA1:thumbprint}),/Production requires/);
  assert.equal(publisher({QX_RELEASE_CHANNEL:'production',QX_WINDOWS_CERT_SHA1:thumbprint,QX_UPDATE_SIGNING_KEY:'fixture'}),thumbprint.toUpperCase());
});
