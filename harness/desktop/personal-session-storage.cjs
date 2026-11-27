const { execFile } = require('node:child_process');
const path = require('node:path');

const failure = () => new Error('PERSONAL_SESSION_CRYPTO_FAILED');
const maxCipherBytes = 48 * 1024;
const powershellScript = method => [
  "$ErrorActionPreference='Stop'",
  "try {",
  "  Add-Type -AssemblyName System.Security",
  "  $inputBytes=[Convert]::FromBase64String([Console]::In.ReadToEnd())",
  "  $purpose=[Text.Encoding]::UTF8.GetBytes('cn.tingxu.lawyer.personal-session.v1')",
  "  $scope=[System.Security.Cryptography.DataProtectionScope]::CurrentUser",
  "  $result=[System.Security.Cryptography.ProtectedData]::" + method + "($inputBytes,$purpose,$scope)",
  "  [Console]::Out.Write([Convert]::ToBase64String($result))",
  "} catch { exit 1 }",
].join('\n');

function dpapi(method, input) {
  const windows = process.env.SystemRoot;
  if (!windows || !path.isAbsolute(windows)) throw failure();
  const executable = path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => {
    // No shell interpolation. Both plaintext and ciphertext travel only through private pipes.
    const child = execFile(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', powershellScript(method)],
      {windowsHide: true, timeout: 15000, maxBuffer: 128 * 1024, encoding: 'ascii',
        env: {SystemRoot: windows, WINDIR: windows}},
      (err, output) => {
        if (err || !/^[A-Za-z0-9+/]+=*$/.test(output)) return reject(failure());
        resolve(Buffer.from(output, 'base64'));
      });
    child.stdin.on('error', () => reject(failure()));
    child.stdin.end(input.toString('base64'));
  });
}

function createSessionCipher(safeStorage, platform = process.platform) {
  async function availableMac() {
    if (platform !== 'darwin' || !await safeStorage?.isAsyncEncryptionAvailable()) throw failure();
  }
  return {
    async seal(cookie) {
      if (typeof cookie !== 'string' || !cookie.length || Buffer.byteLength(cookie) > 32 * 1024) throw failure();
      try {
        if (platform === 'win32') return await dpapi('Protect', Buffer.from(cookie));
        await availableMac();
        const encrypted = await safeStorage.encryptStringAsync(cookie);
        if (!Buffer.isBuffer(encrypted) || !encrypted.length || encrypted.length > maxCipherBytes) throw failure();
        return encrypted;
      } catch { throw failure(); }
    },
    async unseal(ciphertext) {
      if (!Buffer.isBuffer(ciphertext) || !ciphertext.length || ciphertext.length > maxCipherBytes) throw failure();
      try {
        if (platform === 'win32') return (await dpapi('Unprotect', ciphertext)).toString('utf8');
        await availableMac();
        const {result} = await safeStorage.decryptStringAsync(ciphertext);
        if (typeof result !== 'string' || !result) throw failure();
        return result;
      } catch { throw failure(); }
    }
  };
}
module.exports = { createSessionCipher };
