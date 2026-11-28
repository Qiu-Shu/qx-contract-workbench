import Fastify from 'fastify';
import { fromNodeHeaders } from 'better-auth/node';
import { readFile } from 'node:fs/promises';
import { createAuth, desktopScheme, type Options } from './auth.ts';
import { closeAccount } from './account.ts';
import { modelRoutes } from './model-gateway.ts';
import { expireUnfinished, summary } from './usage-ledger.ts';
import { validateOptions } from './platform-policy.ts';

export function buildApp(options: Options) {
  const app = Fastify({ logger: false, bodyLimit: 32 * 1024, trustProxy: options.trustedProxy || false });
  const auth = createAuth(options);
  const platform = options.platform && validateOptions(options.platform);
  if (platform) {
    let timer: NodeJS.Timeout;
    app.addHook('onReady', async () => {
      await expireUnfinished(options.db);
      timer = setInterval(() => { void expireUnfinished(options.db).catch(()=>{}); }, 30000);
      timer.unref();
    });
    app.addHook('onClose', async () => clearInterval(timer));
  }
  const trusted = new Set([options.origin, desktopScheme + ':/']);
  app.addHook('onRequest', (req, reply, done) => {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer')
      .header('x-content-type-options', 'nosniff');
    const origin = req.headers.origin;
    if (origin && !trusted.has(origin)) { reply.code(403).send({ code: 'ORIGIN_DENIED' }); return; }
    done();
  });
  app.addHook('onResponse', async (req, reply) => {
    options.diagnostic?.({ requestId: req.id, route: req.routeOptions.url || 'unknown',
      status: reply.statusCode, ms: Math.round(reply.elapsedTime) });
  });
  app.setErrorHandler((error, _req, reply) => {
    const status = (error as {statusCode?: number}).statusCode || 500;
    reply.code(status).send({ code: status >= 500 ? 'SERVICE_ERROR' : 'INVALID_REQUEST' });
  });

  app.route({
    method: ['GET', 'POST'], url: '/api/auth/*',
    handler: async (req, reply) => {
      const headers = fromNodeHeaders(req.headers);
      headers.set('x-tingxu-client-ip', req.ip);
      if (req.method === 'POST' && !headers.get('content-type')?.startsWith('application/json')) {
        return reply.code(415).send({ code: 'JSON_REQUIRED' });
      }
      const response = await auth.handler(new Request(options.origin + req.url, {
        method: req.method, headers, body: req.method === 'POST' ? JSON.stringify(req.body ?? {}) : undefined
      }));
      response.headers.forEach((value, key) => { if (key !== 'set-cookie') reply.header(key, value); });
      const cookies = response.headers.getSetCookie();
      if (cookies.length) reply.header('set-cookie', cookies);
      return reply.code(response.status).send(await response.text());
    }
  });

  app.get('/api/me', async (req, reply) => {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session) return reply.code(401).send({ code: 'SESSION_REQUIRED' });
    const enabled = Boolean(platform && await summary(options.db,session.user.id));
    return { status: 'authenticated', user: { id: session.user.id, displayName: session.user.name },
      platformModelEnabled: enabled, ...(enabled && {platformModel:platform!.model}) };
  });
  app.post('/api/account/deletion-request', {
    schema: { body: {type:'object', required:['confirm'], properties:{confirm:{const:true}}, additionalProperties:false} }
  }, async (req, reply) => {
    if (req.headers.origin !== options.origin) return reply.code(403).send({ code: 'ORIGIN_DENIED' });
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session) return reply.code(401).send({ code: 'SESSION_REQUIRED' });
    if (Date.now() - session.session.createdAt.getTime() > 5 * 60_000) {
      return reply.code(403).send({ code: 'FRESH_LOGIN_REQUIRED' });
    }
    await closeAccount(options.db, session.user.id, 'request');
    return reply.code(202).send({ status: 'deletion_requested' });
  });
  app.post('/v1/chat/completions', (_req, reply) => reply.code(503).send({ code: 'PLATFORM_MODEL_DISABLED' }));
  modelRoutes(app, options.db, platform, async req => (await auth.api.getSession({headers:fromNodeHeaders(req.headers)}))?.user.id);

  for (const path of ['/', '/sign-in', '/reset']) {
    app.get(path, async (_req, reply) => reply
      .header('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
      .type('text/html; charset=utf-8').send(await readFile(new URL('../web/index.html', import.meta.url))));
  }
  app.get('/account.css', async (_req, reply) => reply.type('text/css').send(await readFile(new URL('../web/account.css', import.meta.url))));
  app.get('/account.js', async (_req, reply) => reply.type('application/javascript').send(await readFile(new URL('../dist/account-web.js', import.meta.url))));
  return app;
}
