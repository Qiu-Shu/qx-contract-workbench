const test = require('node:test');
const assert = require('node:assert/strict');
const { createSessionCipher } = require('./personal-session-storage.cjs');

test('Windows CurrentUser session survives separate Electron profiles and rejects damaged ciphertext', { skip: process.platform !== 'win32' }, async () => {
  const a = createSessionCipher(null);
  const b = createSessionCipher(null);
  const cookie = 'better-auth.session_token=synthetic-session-dpapi';
  const ciphertext = await a.seal(cookie);
  assert.ok(Buffer.isBuffer(ciphertext));
  assert.equal(ciphertext.includes(Buffer.from(cookie)), false);
  assert.equal(await b.unseal(ciphertext), cookie);
  const broken = Buffer.from(ciphertext);
  broken[broken.length - 2] ^= 1;
  await assert.rejects(() => b.unseal(broken), /^Error: PERSONAL_SESSION_CRYPTO_FAILED$/);
});

test('Mac adapter delegates to asynchronous Electron key storage and fails closed', async () => {
  const calls = [];
  const mock = { isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async text => { calls.push(text); return Buffer.from('opaque'); },
    decryptStringAsync: async data => { calls.push(data.toString()); return {result:'synthetic'}; } };
  const cipher = createSessionCipher(mock, 'darwin');
  assert.equal(await cipher.unseal(await cipher.seal('synthetic')), 'synthetic');
  assert.deepEqual(calls, ['synthetic','opaque']);
  mock.isAsyncEncryptionAvailable = async () => false;
  await assert.rejects(() => cipher.seal('synthetic'), /PERSONAL_SESSION_CRYPTO_FAILED/);
  await assert.rejects(() => createSessionCipher(null,'linux').seal('synthetic'), /PERSONAL_SESSION_CRYPTO_FAILED/);
});
