import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('../runtime/credential-helper', import.meta.url));

export function macProtector(provider) {
  function run(action, value) {
    return new Promise((resolve, reject) => {
      const failure = () => reject(new Error('Mac 钥匙串不可用，请解锁后重试。'));
      const child = execFile(helper, [action, provider], {timeout: 30000, maxBuffer: 32768, encoding: 'utf8'},
        (error, output) => error ? failure() : resolve(output));
      child.stdin.on('error', failure);
      child.stdin.end(value, 'utf8');
    });
  }
  return {available: true, prefix: 'keychain:', protect: value => run('seal', value), reveal: value => run('open', value)};
}
