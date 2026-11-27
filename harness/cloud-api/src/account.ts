import type { Pool } from 'pg';
import { openPool } from './db.ts';

export async function closeAccount(db: Pool, id: string, action: 'disable' | 'request' | 'purge-request') {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query('SELECT "accountStatus" FROM "user" WHERE id=$1 FOR UPDATE', [id]);
    if (!result.rowCount) throw new Error('找不到个人账号');
    if (action === 'purge-request') {
      if (result.rows[0].accountStatus !== 'deletion_requested') throw new Error('缺少本人的注销请求');
      await client.query('DELETE FROM "user" WHERE id=$1', [id]);
    } else {
      const state = action === 'request' || result.rows[0].accountStatus === 'deletion_requested'
        ? 'deletion_requested' : 'disabled';
      await client.query('UPDATE "user" SET "accountStatus"=$2, "updatedAt"=now() WHERE id=$1', [id, state]);
      await client.query('DELETE FROM "session" WHERE "userId"=$1', [id]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

if (import.meta.main) {
  const [, , action, id] = process.argv;
  if (!id || (action !== 'disable' && action !== 'purge-request')) throw new Error('需要 disable 或 purge-request 及 user_id');
  const db = openPool('ACCOUNT_ADMIN_DATABASE_URL');
  try { await closeAccount(db, id, action); } finally { await db.end(); }
}
