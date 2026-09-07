import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import staticFiles from '@fastify/static';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { NotebookStore, DomainError, mutationSchema } from './store.js';

export async function createApp(store: NotebookStore, origin = 'http://127.0.0.1:5181') {
  const app = Fastify({ logger: false, bodyLimit: 48000 });
  await app.register(rateLimit, { max: 180, timeWindow: '1 minute' });
  app.addHook('onRequest', async (request, reply) => {
    reply
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .header('X-Frame-Options', 'DENY');
    if (request.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const source = request.headers.origin;
      if (
        (source && ![origin, 'http://127.0.0.1:5182'].includes(source)) ||
        request.headers['sec-fetch-site'] === 'cross-site'
      )
        return reply.code(403).send({ message: 'This notebook does not accept cross-site edits.' });
      if (!request.headers['content-type']?.startsWith('application/json'))
        return reply.code(415).send({ message: 'Send this edit as JSON.' });
    }
  });
  const owner = (key: unknown) => {
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key))
      throw new DomainError(401, 'A valid notebook key is required.');
    return createHash('sha256').update(key).digest('hex');
  };
  app.get('/api/health', async () => ({ ok: true }));
  app.get('/api/notes', async (request) => ({
    records: store.snapshot(owner(request.headers['x-notebook-key'])),
  }));
  app.post('/api/edits', async (request) =>
    store.apply(owner(request.headers['x-notebook-key']), mutationSchema.parse(request.body)),
  );
  app.post('/api/demo/other-device', async (request) => {
    const tenant = owner(request.headers['x-notebook-key']);
    const body = z
      .object({ id: z.uuid(), expectedVersion: z.number().int().min(1), operationId: z.uuid() })
      .strict()
      .parse(request.body);
    return store.demoEdit(tenant, body.id, body.expectedVersion, body.operationId);
  });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof DomainError)
      return reply.code(error.status).send({ message: error.message, current: error.current });
    if (error instanceof z.ZodError)
      return reply
        .code(400)
        .send({ message: 'Check the note fields. Title: 1–100 characters. Body: up to 10,000.' });
    const status = (error as { statusCode?: number }).statusCode;
    return reply.code(status && status < 500 ? status : 503).send({
      message:
        status === 413
          ? 'That edit is too large.'
          : 'The notebook could not complete that request. Your device copy stays put.',
    });
  });
  const root = resolve('dist/client');
  if (existsSync(root)) {
    await app.register(staticFiles, {
      root,
      setHeaders: (res, path) => {
        res.header(
          'Cache-Control',
          path.endsWith('sw.js') || path.endsWith('index.html')
            ? 'no-cache'
            : 'public, max-age=3600',
        );
        res.header(
          'Content-Security-Policy',
          "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
        );
      },
    });
  }
  return app;
}
