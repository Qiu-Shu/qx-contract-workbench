const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createModelCredentialStore } = require('./model-credentials.cjs');

for (const platform of ['win32', 'darwin']) {
  test(platform + ' stores only ciphertext and uses the system provider after reopening', async t => {
    const dataParent = fs.mkdtempSync(path.join(os.tmpdir(), 'qx-byok-'));
    t.after(() => fs.rmSync(dataParent, {recursive:true, force:true}));
    const secret = 'synthetic-key-used-only-in-this-test';
    const cipher = Buffer.from([123, 98, 42]);
    let available = true;
    const safeStorage = {
      isAsyncEncryptionAvailable: async () => available,
      encryptStringAsync: async text => { assert.equal(text, secret); return cipher; },
      decryptStringAsync: async bytes => { assert.deepEqual(bytes, cipher); return {result:secret, shouldReEncrypt:false}; },
    };
    const open = () => createModelCredentialStore({platform, dataParent, safeStorage});
    assert.equal((await open().save(secret)).status, 'saved');
    assert.deepEqual(fs.readFileSync(path.join(dataParent, 'model-credentials/deepseek.bin')), cipher);
    assert.equal((await open().withSecret(text => assert.equal(text, secret))).status, 'saved');
    available = false;
    assert.equal((await open().save(secret)).status, 'unavailable');
    assert.equal((await open().status()).status, 'unavailable');
    assert.equal((await open().remove()).status, 'empty');
  });
}
