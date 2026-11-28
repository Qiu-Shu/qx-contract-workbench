import { spawnSync } from 'node:child_process';
import { mkdtemp, rmdir, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
let scratch;
let alias;
try {
  // Native Windows initdb interpolates its binary path in UTF-8 bootstrap SQL.
  // A temporary junction avoids mis-decoding non-ASCII checkout names.
  if (process.platform === 'win32' && /[^\x00-\x7f]/.test(root)) {
    scratch = await mkdtemp(join(tmpdir(), 'tingxu-pg-path-'));
    alias = join(scratch, 'checkout');
    await symlink(root, alias, 'junction');
  }
  const scripts = { electron:'electron.test.mjs', schema:'generate-schema.mjs', browser:'browser.test.mjs', restore:'restore.test.mjs', personal:'personal.test.mjs',
    platform:'platform.test.mjs', platformRestore:'platform-restore.test.mjs', 'desktop-platform':'desktop-platform.test.mjs',
    deploy:'deploy.test.mjs' };
  const script = scripts[process.argv[2] || 'personal'];
  if (!script) throw new Error('未知测试入口');
  const args = alias ? ['--preserve-symlinks', '--preserve-symlinks-main'] : [];
  if (script.endsWith('.test.mjs')) args.push('--test');
  const result = spawnSync(process.execPath, [...args, join(alias || root, 'test', script)], {stdio: 'inherit'});
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  if (alias) await unlink(alias);
  if (scratch) await rmdir(scratch);
}
