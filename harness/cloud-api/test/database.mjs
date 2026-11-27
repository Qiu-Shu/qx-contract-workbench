import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

export async function testDatabase() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const password = randomBytes(24).toString('hex');
  const config = {port, host:'127.0.0.1', user:'testing', password, database:'postgres'};
  const cluster = new EmbeddedPostgres({
    databaseDir: await mkdtemp(join(tmpdir(), 'tingxu-db-')), port,
    user: config.user, password, persistent: false, authMethod: 'scram-sha-256',
    initdbFlags: ['--locale=C', '--encoding=UTF8'],
    postgresFlags: ['-c', 'listen_addresses=127.0.0.1'], onLog() {}, onError() {}
  });
  await cluster.initialise();
  await cluster.start();
  const owner = new pg.Pool(config);
  return { owner, config, async close() { await owner.end(); await cluster.stop(); } };
}
