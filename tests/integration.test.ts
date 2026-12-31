import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../apps/server/src/api.ts';
import { config } from '../apps/server/src/config.ts';
import { pool } from '../apps/server/src/db.ts';
import type { Project, Task, Trace } from '../apps/server/src/domain.ts';
import { migrate } from '../apps/server/src/migrate.ts';
import { claim, decide, failJob, heartbeat, listProjects, openWorkspace, projectFiles, recover, saveFile, submitTask } from '../apps/server/src/store.ts';
import { runJob } from '../apps/server/src/worker.ts';

let app: Awaited<ReturnType<typeof createApi>>;
let cookie: string;
let owner: string;
let project: Project;
const worker = randomUUID();
const signal = new AbortController().signal;
const postgres = { host: `127.0.0.1:${config.PORT}` };
let address: string;

async function freshTask(request = randomUUID()) {
  return (await submitTask(owner, project.id, request, 'sample', 'empty-ledger')).task;
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL || config.APP_MODE !== 'demo') throw new Error('Set DATABASE_URL to an isolated test database and APP_MODE=demo.');
  await migrate();
  await migrate();
  app = await createApi({ logger: false });
  address = await app.listen({ host: '127.0.0.1', port: 0 });
  const session = await app.inject({ method: 'POST', url: '/api/session', headers: postgres });
  cookie = String(session.headers['set-cookie']).split(';')[0];
  owner = cookie.split('=')[1];
  project = (await listProjects(owner)).find(item => item.template === 'typescript')!;
}, 25_000);

afterAll(async () => {
  app?.server.closeAllConnections();
  await app?.close();
  if (owner) await pool.query('DELETE FROM workspaces WHERE id=$1', [owner]);
  await pool.end();
});

describe.sequential('persistent workspace and scheduler', () => {
  it('applies migrations once and reads seeded repositories through another API instance', async () => {
    const migration = await pool.query("SELECT name FROM migrations WHERE name='001_initial.sql'");
    expect(migration.rowCount).toBe(1);
    const secondApi = await createApi({ logger: false });
    const response = await secondApi.inject({ url: '/api/projects', headers: { ...postgres, cookie } });
    expect(response.json().map((item: Project) => item.template)).toEqual(['typescript', 'python']);
    await secondApi.close();
  });

  it('validates payloads and prevents cross-session access', async () => {
    const url = `/api/projects/${project.id}/tasks`;
    const invalid = await app.inject({ method: 'POST', url, headers: { ...postgres, cookie }, payload: { instruction: [], requestId: 'bad' } });
    expect(invalid.statusCode).toBe(400);
    const unsigned = await app.inject({ url: `/api/projects/${project.id}/files` });
    expect(unsigned.statusCode).toBe(401);
    const localCookie = await app.inject({ url: '/api/projects', headers: { cookie: 'workspace_session=00000000-0000-4000-8000-000000000001' } });
    expect(localCookie.statusCode).toBe(401);
    const other = await openWorkspace();
    try {
      const response = await app.inject({ url: `/api/projects/${project.id}/files`, headers: { cookie: `workspace_session=${other}` } });
      expect(response.statusCode).toBe(404);
    } finally { await pool.query('DELETE FROM workspaces WHERE id=$1', [other]); }
    const cross = await app.inject({ method: 'POST', url: '/api/session', headers: { origin: 'https://somewhere.example' } });
    expect(cross.statusCode).toBe(403);
  });

  it('persists edits, rejects stale revisions, and rejects invalid paths', async () => {
    const data = await projectFiles(owner, project.id);
    const file = { path: 'README.md', content: '# Updated ledger\n' };
    const { revision } = await saveFile(owner, project.id, file, data.project.revision);
    expect(revision).toBe(data.project.revision + 1);
    await expect(saveFile(owner, project.id, file, data.project.revision)).rejects.toMatchObject({ status: 409 });
    expect((await projectFiles(owner, project.id)).files).toContainEqual(file);
    const response = await app.inject({ method: 'PUT', url: `/api/projects/${project.id}/files`, headers: { cookie }, payload: { ...file, path: '../outside.txt', revision } });
    expect(response.statusCode).toBe(400);
  });

  it('deduplicates simultaneous submissions and grants one claim', async () => {
    const request = randomUUID();
    const [a, b] = await Promise.all([freshTask(request), freshTask(request)]);
    expect(a.id).toBe(b.id);
    const claims = await Promise.all([claim(worker), claim(randomUUID()), claim(randomUUID())]);
    const claimed = claims.filter(job => job?.task_id === a.id);
    expect(claimed).toHaveLength(1);
    await decide(owner, a.id, 'cancel');
    expect(await heartbeat(claimed[0]!)).toBe(false);
    await recover();
    const jobs = await pool.query('SELECT status FROM jobs WHERE task_id=$1', [a.id]);
    expect(jobs.rows).toEqual([{ status: 'cancelled' }]);
  });

  it.runIf(process.env.NATIVE_POSTGRES === '1')('skips a job locked by another PostgreSQL backend', async () => {
    const oldest = await freshTask();
    const next = await freshTask();
    await pool.query("UPDATE jobs SET available_at=now()-interval '1 minute' WHERE task_id=$1", [oldest.id]);

    const locker = await pool.connect();
    try {
      await locker.query('BEGIN');
      const { rows: [locked] } = await locker.query<{ backend: number }>(
        'SELECT pg_backend_pid() AS backend FROM jobs WHERE task_id=$1 FOR UPDATE', [oldest.id]
      );
      const { rows: [unlocked] } = await pool.query<{ backend: number }>('SELECT pg_backend_pid() AS backend');
      expect(unlocked.backend).not.toBe(locked.backend);
      expect(await claim(worker)).toMatchObject({ task_id: next.id });
      expect(await claim(randomUUID())).toBeUndefined();
    } finally {
      try {
        await locker.query('ROLLBACK');
      } finally {
        locker.release();
      }
    }

    expect(await claim(randomUUID())).toMatchObject({ task_id: oldest.id });
    await decide(owner, oldest.id, 'cancel');
    await decide(owner, next.id, 'cancel');
    await recover();
  }, 15_000);

  it('recovers a lost worker, fences its lease, backs off, and dead-letters after three attempts', async () => {
    const task = await freshTask();
    const first = (await claim(worker))!;
    expect(await heartbeat(first)).toBe(true);
    await pool.query("UPDATE jobs SET lease_until=now()-interval '1 second' WHERE id=$1", [first.id]);
    await recover();
    expect(await heartbeat(first)).toBe(false);
    await expect(runJob(first, signal)).resolves.toBeUndefined();
    expect(await claim(worker)).toBeUndefined();
    for (const attempt of [2, 3]) {
      await pool.query("UPDATE jobs SET available_at=now()-interval '1 second' WHERE id=$1", [first.id]);
      const next = (await claim(worker))!;
      expect(next.attempt).toBe(attempt);
      expect(next.claim_token).not.toBe(first.claim_token);
      await failJob(next, 'Test infrastructure failure.', true);
    }
    const outcome = await pool.query('SELECT state,retries,error FROM tasks WHERE id=$1', [task.id]);
    expect(outcome.rows).toEqual([{ state: 'FAILED', retries: 2, error: 'Test infrastructure failure.' }]);
    expect((await pool.query('SELECT status FROM jobs WHERE id=$1', [first.id])).rows).toEqual([{ status: 'dead' }]);
  });

  it('rejects a proposal and blocks a concurrent stale approval', async () => {
    const rejected = await freshTask();
    await runJob((await claim(worker))!, signal);
    expect((await decide(owner, rejected.id, 'reject')).state).toBe('REJECTED');
    const stale = await freshTask();
    await runJob((await claim(worker))!, signal);
    const data = await projectFiles(owner, project.id);
    await saveFile(owner, project.id, { path: 'README.md', content: '# Review notes' }, data.project.revision);
    await expect(decide(owner, stale.id, 'approve')).rejects.toMatchObject({ status: 409 });
    await decide(owner, stale.id, 'cancel');
  });

  it('applies an approved proposal once, preserves an immutable snapshot and resumes SSE by event ID', async () => {
    const task = await freshTask();
    await runJob((await claim(worker))!, signal);
    const approval = await Promise.allSettled([decide(owner, task.id, 'approve'), decide(owner, task.id, 'approve')]);
    expect(approval.filter(item => item.status === 'fulfilled')).toHaveLength(1);
    const data = await projectFiles(owner, project.id);
    expect(data.files.find(file => file.path === 'src/ledger.ts')?.content).toContain('sum + amount, 0');
    await saveFile(owner, project.id, { path: 'src/ledger.ts', content: '// Edited after approval' }, data.project.revision);
    await runJob((await claim(worker))!, signal);
    const result = await app.inject({ url: `/api/tasks/${task.id}`, headers: { cookie } });
    expect(result.json<Task>()).toMatchObject({ state: 'COMPLETED', result: { mode: 'simulated', passed: true } });
    expect(result.body).not.toContain('approved_snapshot');
    const jobs = await app.inject({ url: `/api/tasks/${task.id}/jobs`, headers: { cookie } });
    expect(jobs.json()).toEqual([
      expect.objectContaining({ kind: 'propose', status: 'done', attempt: 1 }),
      expect.objectContaining({ kind: 'test', status: 'done', attempt: 1 })
    ]);

    async function nextEvent(last?: string) {
      const controller = new AbortController();
      const response = await fetch(`${address}/api/tasks/${task.id}/events`, {
        headers: { cookie, ...(last ? { 'last-event-id': last } : {}) },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)])
      });
      try {
        expect(response.headers.get('content-type')).toContain('text/event-stream');
        const reader = response.body!.getReader();
        let pending = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) throw new Error('Stream ended before the first event.');
          pending += Buffer.from(value).toString('utf8');
          const event = /data: (.+)\n\n/.exec(pending);
          if (event) return JSON.parse(event[1]) as Trace;
        }
      } finally { controller.abort(); }
    }
    const initial = await nextEvent();
    const resumed = await nextEvent(initial.id);
    expect(initial.message).toContain('added to the proposal queue');
    expect(BigInt(resumed.id)).toBeGreaterThan(BigInt(initial.id));
    expect(resumed.message).toContain('picked up');
  });
});
