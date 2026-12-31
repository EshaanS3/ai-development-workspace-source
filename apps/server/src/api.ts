import { createReadStream, existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from './config.ts';
import { pool } from './db.ts';
import { DomainError, states, templates } from './domain.ts';
import { content, editablePath } from './validation.ts';
import { migrate } from './migrate.ts';
import { createProject, decide, getTask, listProjects, listTasks, localWorkspace, openWorkspace, projectFiles, readEvents, readJobs, saveFile, status, submitTask } from './store.ts';

const uuid = z.uuid();
const ident = z.object({ id: uuid });
const cursorSchema = z.string().regex(/^\d{1,19}$/).refine(value => BigInt(value) <= 9223372036854775807n);
const browserPort = config.PORT === 5173 ? '5174' : '5173';
const localOrigins = new Set(['127.0.0.1', 'localhost', '[::1]'].flatMap(host =>
  [String(config.PORT), browserPort].flatMap(port => [`http://${host}:${port}`, `https://${host}:${port}`])
));
const webRoot = fileURLToPath(new URL('../../web/dist/', import.meta.url));

function sessionCookie(request: FastifyRequest): string | undefined {
  const raw = /(?:^|;\s*)workspace_session=([^;]+)/.exec(request.headers.cookie ?? '')?.[1];
  const value = uuid.safeParse(raw);
  return value.success ? value.data : undefined;
}

async function workspace(request: FastifyRequest) {
  if (config.APP_MODE === 'local') return openWorkspace();
  const session = sessionCookie(request);
  if (!session || session === localWorkspace || !(await pool.query('SELECT 1 FROM workspaces WHERE id=$1', [session])).rowCount) {
    throw new DomainError(401, 'Open a workspace session first.');
  }
  return session;
}

export async function createApi(options: { logger?: boolean } = {}) {
  const app = Fastify({
    logger: options.logger ?? true, bodyLimit: 160_000, requestTimeout: 15_000,
    genReqId: () => crypto.randomUUID()
  });
  await app.register(rateLimit, { max: 240, timeWindow: '1 minute' });
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    if (request.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
    const origin = request.headers.origin;
    const host = request.headers.host ?? '';
    const configured = config.APP_ORIGIN && new URL(config.APP_ORIGIN).origin;
    if (config.APP_MODE === 'local' && !localOrigins.has(`http://${host}`)) {
      throw new DomainError(403, 'Local mode only accepts loopback requests.');
    }
    if (origin && origin !== configured && !localOrigins.has(origin)) {
      throw new DomainError(403, 'Cross-origin requests are disabled.');
    }
    if (request.headers['sec-fetch-site'] === 'cross-site') {
      const loadingPublicPage = request.method === 'GET'
        && request.routeOptions.url === '/'
        && request.headers['sec-fetch-mode'] === 'navigate'
        && request.headers['sec-fetch-dest'] === 'document';
      if (!loadingPublicPage) throw new DomainError(403, 'Cross-site requests are disabled.');
    }
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof DomainError) return reply.code(error.status).send({ error: error.message, requestId: request.id });
    if (error instanceof z.ZodError) {
      const detail = error.issues[0];
      return reply.code(400).send({ error: `Invalid input${detail.path.length ? ` (${detail.path.join('.')})` : ''}: ${detail.message}`, requestId: request.id });
    }
    const statusCode = (error as { statusCode?: number }).statusCode;
    if (statusCode && statusCode < 500) return reply.code(statusCode).send({ error: error instanceof Error ? error.message : 'Request rejected.', requestId: request.id });
    request.log.error({ code: (error as { code?: string }).code ?? (error instanceof Error ? error.name : 'unknown') }, 'Request failed');
    return reply.code(503).send({ error: 'The workspace service could not complete this request.', requestId: request.id });
  });

  app.get('/health', async () => ({ status: 'ok' }));
  app.get('/ready', async () => {
    const ready = await pool.query("SELECT 1 FROM migrations WHERE name='002_worker_mode.sql'");
    if (!ready.rowCount) throw new DomainError(503, 'Database migration is pending.');
    return { status: 'ready' };
  });
  app.post('/api/session', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
    const id = await openWorkspace(sessionCookie(request));
    const secure = config.APP_ORIGIN?.startsWith('https://') ? '; Secure' : '';
    reply.header('set-cookie', `workspace_session=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800${secure}`);
    return { mode: config.APP_MODE, execution: config.EXECUTION_MODE, provider: config.AGENT_ENDPOINT ? 'model' : 'deterministic' };
  });
  app.get('/api/projects', async request => listProjects(await workspace(request)));
  app.post('/api/projects', async (request, reply) => {
    const body = z.object({ name: z.string().trim().min(1).max(60), template: z.enum(templates) }).strict().parse(request.body);
    return reply.code(201).send(await createProject(await workspace(request), body.template, body.name));
  });
  app.get('/api/projects/:id/files', async request => projectFiles(await workspace(request), ident.parse(request.params).id));
  app.put('/api/projects/:id/files', async request => {
    const { path, content: text, revision } = z.object({ path: editablePath, content, revision: z.number().int().min(1).max(2_147_483_646) }).strict().parse(request.body);
    return saveFile(await workspace(request), ident.parse(request.params).id, { path, content: text }, revision);
  });
  app.get('/api/tasks', async request => {
    const { project, state } = z.object({ project: uuid.optional(), state: z.enum(states).optional() }).parse(request.query);
    return listTasks(await workspace(request), project, state);
  });
  app.post('/api/projects/:id/tasks', async (request, reply) => {
    const body = z.object({ requestId: uuid, instruction: z.string().trim().min(1).max(1800), recipe: z.string().max(60).optional() }).strict().parse(request.body);
    const outcome = await submitTask(await workspace(request), ident.parse(request.params).id, body.requestId, body.instruction, body.recipe);
    return reply.code(outcome.created ? 201 : 200).send(outcome.task);
  });
  app.get('/api/tasks/:id', async request => getTask(await workspace(request), ident.parse(request.params).id));
  app.get('/api/tasks/:id/jobs', async request => {
    const { id } = ident.parse(request.params);
    await getTask(await workspace(request), id);
    return readJobs(id);
  });
  app.post('/api/tasks/:id/:action', async request => {
    const { id, action } = ident.extend({ action: z.enum(['approve', 'reject', 'cancel']) }).parse(request.params);
    return decide(await workspace(request), id, action);
  });
  app.get('/api/status', async request => status(await workspace(request)));

  const streams = new Set<AbortController>();
  const byWorkspace = new Map<string, number>();
  app.addHook('preClose', async () => { for (const stream of streams) stream.abort(); });
  app.get('/api/tasks/:id/events', async (request, reply) => {
    const owner = await workspace(request);
    const { id } = ident.parse(request.params);
    const { after } = z.object({ after: cursorSchema.optional() }).parse(request.query);
    let cursor = cursorSchema.parse(request.headers['last-event-id'] || after || '0');
    await getTask(owner, id);
    const sessions = byWorkspace.get(owner) ?? 0;
    if (sessions >= 3 || streams.size >= 48) throw new DomainError(429, 'Too many open event streams.');
    const controller = new AbortController();
    streams.add(controller);
    byWorkspace.set(owner, sessions + 1);
    const { signal } = controller;
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no', 'x-request-id': request.id
    });
    reply.raw.once('close', () => controller.abort());
    reply.raw.write('retry: 1500\n: connected\n\n');
    const end = Date.now() + 60_000;
    let keepalive = 0;
    try {
      while (!signal.aborted && Date.now() < end) {
        const events = await readEvents(id, cursor);
        for (const event of events) {
          if (signal.aborted) break;
          const written = reply.raw.write(`id: ${event.id}\nevent: trace\ndata: ${JSON.stringify(event)}\n\n`);
          if (!written) {
            controller.abort();
            break;
          }
          cursor = event.id;
        }
        if (!signal.aborted && Date.now() - keepalive > 12_000) {
          reply.raw.write(': heartbeat\n\n');
          keepalive = Date.now();
        }
        if (!signal.aborted && events.length < 250) await delay(350, undefined, { signal });
      }
    } catch (error) {
      if (!signal.aborted) request.log.error({ code: error instanceof Error ? error.name : 'unknown' }, 'Event stream interrupted');
    } finally {
      streams.delete(controller);
      const remaining = (byWorkspace.get(owner) ?? 1) - 1;
      if (remaining) byWorkspace.set(owner, remaining);
      else byWorkspace.delete(owner);
      reply.raw.end();
    }
  });

  if (existsSync(join(webRoot, 'index.html'))) {
    const types: Record<string, string> = {
      '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
      '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml'
    };
    const directory = join(webRoot, 'assets');
    const assets = new Set((await readdir(directory, { withFileTypes: true })).filter(file => file.isFile()).map(file => file.name));
    app.get('/assets/:asset', { config: { rateLimit: false } }, async (request, reply) => {
      const { asset } = z.object({ asset: z.string() }).parse(request.params);
      const type = types[extname(asset)];
      if (!assets.has(asset) || !type) throw new DomainError(404, 'Asset not found.');
      return reply.type(type).header('cache-control', 'public, max-age=31536000, immutable').send(createReadStream(join(directory, asset)));
    });
    app.get('/', async (_request, reply) => {
      reply.header('content-security-policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'");
      return reply.type('text/html; charset=utf-8').header('cache-control', 'no-cache').send(createReadStream(join(webRoot, 'index.html')));
    });
  }
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await migrate();
  const app = await createApi();
  await app.listen({ host: config.BIND_HOST, port: config.PORT });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, async () => {
      await app.close();
      await pool.end();
    });
  }
}
