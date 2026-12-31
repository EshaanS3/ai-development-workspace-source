import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../apps/server/src/api.ts';
import { config } from '../apps/server/src/config.ts';
import { pool } from '../apps/server/src/db.ts';
import type { Project, Task } from '../apps/server/src/domain.ts';
import { dockerTests } from '../apps/server/src/execution.ts';
import { migrate } from '../apps/server/src/migrate.ts';
import { samples } from '../apps/server/src/samples.ts';
import { claim } from '../apps/server/src/store.ts';
import { runJob } from '../apps/server/src/worker.ts';

const headers = { host: `127.0.0.1:${config.PORT}` };
const signal = new AbortController().signal;
const worker = randomUUID();
const createdProjects: string[] = [];
let app: Awaited<ReturnType<typeof createApi>>;

beforeAll(async () => {
  if (!process.env.DATABASE_URL || config.APP_MODE !== 'local' || config.EXECUTION_MODE !== 'docker') {
    throw new Error('Set DATABASE_URL to an isolated test database, APP_MODE=local, and EXECUTION_MODE=docker.');
  }
  await migrate();
  app = await createApi({ logger: false });
}, 20_000);

afterAll(async () => {
  await app?.close();
  if (createdProjects.length) await pool.query('DELETE FROM projects WHERE id=ANY($1::uuid[])', [createdProjects]);
  await pool.end();
});

describe.sequential('local Docker verification', () => {
  it.each([
    ['typescript', 'returns zero for an empty ledger'],
    ['javascript', 'returns zero for an empty ledger'],
    ['python', 'test_whitespace']
  ] as const)('runs the approved %s snapshot and persists actual test output', async (template, outputMarker) => {
    const created = await app.inject({
      method: 'POST', url: '/api/projects', headers, payload: { name: `Docker verification (${template})`, template }
    });
    expect(created.statusCode).toBe(201);
    const project = created.json<Project>();
    createdProjects.push(project.id);

    const { recipe } = samples[template];
    const submitted = await app.inject({
      method: 'POST', url: `/api/projects/${project.id}/tasks`, headers,
      payload: { requestId: randomUUID(), instruction: recipe.instruction, recipe: recipe.id }
    });
    expect(submitted.statusCode).toBe(201);
    const task = submitted.json<Task>();
    const proposalJob = await claim(worker);
    expect(proposalJob).toMatchObject({ task_id: task.id, kind: 'propose' });
    await runJob(proposalJob!, signal);

    const approved = await app.inject({ method: 'POST', url: `/api/tasks/${task.id}/approve`, headers });
    expect(approved.statusCode).toBe(200);
    const testJob = await claim(worker);
    expect(testJob).toMatchObject({ task_id: task.id, kind: 'test' });
    await runJob(testJob!, signal);

    const final = await app.inject({ url: `/api/tasks/${task.id}`, headers });
    expect(final.json()).toMatchObject({
      state: 'COMPLETED', result: { mode: 'docker', passed: true, output: expect.stringContaining(outputMarker) }
    });
    const { rows } = await pool.query<{ message: string }>(
      "SELECT message FROM task_events WHERE task_id=$1 AND kind='log' ORDER BY id", [task.id]
    );
    expect(rows.some(event => event.message.includes(outputMarker))).toBe(true);
  }, 45_000);

  it('reports a failed suite rather than simulated success on the unpatched snapshot', async () => {
    const result = await dockerTests('typescript', samples.typescript.files, async () => {}, signal);
    expect(result).toMatchObject({ mode: 'docker', passed: false, detail: 'The Docker test suite exited with code 1.' });
    expect(result.output).toContain('not ok 2');
  }, 45_000);
});
