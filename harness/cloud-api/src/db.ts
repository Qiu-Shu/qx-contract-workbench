import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { Pool } from 'pg';

export function openPool(variable: string) {
  const url = process.env[variable];
  if (!url) throw new Error('缺少 ' + variable);
  return new Pool({ connectionString: url, connectionTimeoutMillis: 5000 });
}

export async function migrate(db: Pool) {
  const dir = new URL('../migrations/', import.meta.url);
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [20261128]);
    await client.query('CREATE TABLE IF NOT EXISTS personal_migrations (name text PRIMARY KEY, sha256 text NOT NULL)');
    for (const name of (await readdir(dir)).filter(n => /^\d+[-\w]*\.sql$/.test(n)).sort()) {
      const sql = await readFile(new URL(name, dir), 'utf8');
      const hash = createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');
      const old = await client.query('SELECT sha256 FROM personal_migrations WHERE name=$1', [name]);
      if (old.rowCount) {
        if (old.rows[0].sha256 !== hash) throw new Error('已执行迁移的内容发生变化');
        continue;
      }
      await client.query(sql);
      await client.query('INSERT INTO personal_migrations VALUES ($1, $2)', [name, hash]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

if (import.meta.main && process.argv[2] === 'migrate') {
  const pool = openPool('MIGRATION_DATABASE_URL');
  try { await migrate(pool); } finally { await pool.end(); }
}
