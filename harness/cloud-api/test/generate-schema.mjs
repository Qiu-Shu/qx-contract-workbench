import { randomBytes } from 'node:crypto';
import { getMigrations } from 'better-auth/db/migration';
import { createAuth } from '../src/auth.ts';
import { testDatabase } from './database.mjs';

// Write the locked library's SQL to stdout for review; existing migrations stay immutable.
const cluster = await testDatabase();
try {
  const auth = createAuth({ db: cluster.owner, origin: 'http://localhost:4100',
    secret: randomBytes(32).toString('hex'), invited: new Set(), sendMail: async () => {} });
  const { compileMigrations } = await getMigrations(auth.options);
  process.stdout.write(await compileMigrations() + '\n');
} finally { await cluster.close(); }
