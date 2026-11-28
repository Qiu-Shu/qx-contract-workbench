import type { Pool } from 'pg';
import { openPool } from './db.ts';

export async function closeAccount(db: Pool, id: string, action: 'disable' | 'request' | 'purge-request',
  audit?: {op:string;operator:string;reason:string;subject:string}) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    if (audit) {
      const inserted = await client.query(`INSERT INTO platform_account_event(operation,subject,action,actor,reason)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(operation) DO NOTHING`,[audit.op,audit.subject,action,audit.operator,audit.reason]);
      if (!inserted.rowCount) {
        const old = (await client.query('SELECT * FROM platform_account_event WHERE operation=$1',[audit.op])).rows[0];
        if (old.subject!==audit.subject || old.action!==action || old.actor!==audit.operator || old.reason!==audit.reason)
          throw new Error('管理操作编号已用于其他动作');
        await client.query('COMMIT');
        return;
      }
    }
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
  const args = process.argv.slice(2);
  if (args[0]!=='disable' && args[0]!=='purge-request') throw new Error('需要 disable 或 purge-request、user_id、操作 UUID、操作者及原因代码');
  const db = openPool('ACCOUNT_ADMIN_DATABASE_URL');
  try { const {administer}=await import('./platform-admin.ts'); await administer(db,args); }
  catch { console.error('账号管理操作未完成，请核对操作记录、权限及待结算额度。'); process.exitCode=1; }
  finally { await db.end(); }
}
