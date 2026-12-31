import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { config } from './config.ts';
import { pool, transaction } from './db.ts';
import { DomainError, terminal } from './domain.ts';
import type { Change, Job, JobTiming, Project, Result, SourceFile, State, Task, Template, Trace } from './domain.ts';
import { samples } from './samples.ts';

type StoredTask = Task & { base_revision: number; approved_snapshot: SourceFile[] | null };
type Claim = Job & { status: string };
export const localWorkspace = '00000000-0000-4000-8000-000000000001';
const publicTaskColumns = 'id,project_id,instruction,state,recipe,summary,proposal,result,iteration,retries,error,created_at,updated_at,completed_at';
const maxAttempts = 3;

export async function record(client: PoolClient, task: string, kind: string, message: string) {
  await client.query('INSERT INTO task_events(task_id, kind, message) VALUES ($1,$2,$3)', [task, kind, message]);
}

export async function changeState(client: PoolClient, task: string, state: State, message: string, error: string | null = null) {
  await client.query(
    'UPDATE tasks SET state=$2, updated_at=now(), error=$3, completed_at=CASE WHEN $4 THEN now() END WHERE id=$1',
    [task, state, error, terminal.includes(state)]
  );
  await record(client, task, 'state', message);
}

async function insertProject(client: PoolClient, workspace: string, template: Template, name: string) {
  const id = randomUUID();
  const { rows } = await client.query<Project>(
    'INSERT INTO projects(id,workspace_id,name,template) VALUES ($1,$2,$3,$4) RETURNING id,name,template,revision',
    [id, workspace, name, template]
  );
  for (const file of samples[template].files) {
    await client.query('INSERT INTO files(project_id,path,content) VALUES ($1,$2,$3)', [id, file.path, file.content]);
  }
  return rows[0];
}

export async function openWorkspace(existing?: string) {
  const id = config.APP_MODE === 'local' ? localWorkspace : existing;
  if (id && (config.APP_MODE === 'local' || id !== localWorkspace)) {
    const { rowCount } = await pool.query('SELECT 1 FROM workspaces WHERE id=$1', [id]);
    if (rowCount) return id;
  }
  const workspace = config.APP_MODE === 'local' ? localWorkspace : randomUUID();
  await transaction(async client => {
    const { rowCount } = await client.query('INSERT INTO workspaces(id) VALUES ($1) ON CONFLICT DO NOTHING', [workspace]);
    if (rowCount) {
      for (const template of ['typescript', 'python'] as const) {
        await insertProject(client, workspace, template, samples[template].name);
      }
    }
  });
  return workspace;
}

export async function listProjects(workspace: string) {
  return (await pool.query<Project>(
    'SELECT id,name,template,revision FROM projects WHERE workspace_id=$1 ORDER BY created_at,id', [workspace]
  )).rows.sort((a, b) => a.template === b.template ? 0 : ['typescript', 'python', 'javascript'].indexOf(a.template) - ['typescript', 'python', 'javascript'].indexOf(b.template));
}

export async function createProject(workspace: string, template: Template, name: string) {
  return transaction(async client => {
    await client.query('SELECT id FROM workspaces WHERE id=$1 FOR UPDATE', [workspace]);
    const { rows } = await client.query<{ count: number }>('SELECT count(*)::int FROM projects WHERE workspace_id=$1', [workspace]);
    if (rows[0].count >= 8) throw new DomainError(409, 'This workspace has reached its eight-project limit.');
    return insertProject(client, workspace, template, name);
  });
}

async function getProject(workspace: string, id: string, client?: PoolClient) {
  const { rows } = await (client ?? pool).query<Project>(
    `SELECT id,name,template,revision FROM projects WHERE workspace_id=$1 AND id=$2 ${client ? 'FOR UPDATE' : ''}`,
    [workspace, id]
  );
  if (!rows[0]) throw new DomainError(404, 'Project not found.');
  return rows[0];
}

export async function getFiles(project: string, client?: PoolClient) {
  return (await (client ?? pool).query<SourceFile>(
    'SELECT path,content FROM files WHERE project_id=$1 ORDER BY path', [project]
  )).rows;
}

export async function projectFiles(workspace: string, project: string) {
  return transaction(async client => {
    const meta = await getProject(workspace, project, client);
    return { project: meta, files: await getFiles(project, client), recipe: recipeMetadata(meta.template) };
  });
}

function recipeMetadata(template: Template) {
  const { id, title, instruction, path } = samples[template].recipe;
  return { id, title, instruction, path };
}

export async function saveFile(workspace: string, id: string, file: SourceFile, revision: number) {
  return transaction(async client => {
    const project = await getProject(workspace, id, client);
    if (project.revision !== revision) throw new DomainError(409, 'The project changed. Reload to get the latest version.');
    const { rowCount } = await client.query('UPDATE files SET content=$3 WHERE project_id=$1 AND path=$2', [id, file.path, file.content]);
    if (!rowCount) throw new DomainError(404, 'File not found.');
    await client.query('UPDATE projects SET revision=revision+1 WHERE id=$1', [id]);
    return { revision: revision + 1 };
  });
}

async function enqueue(client: PoolClient, task: string, kind: Job['kind']) {
  await client.query('INSERT INTO jobs(id,task_id,kind) VALUES ($1,$2,$3)', [randomUUID(), task, kind]);
}

export async function submitTask(workspace: string, projectId: string, request: string, instruction: string, recipe?: string) {
  return transaction(async client => {
    await client.query('SELECT id FROM workspaces WHERE id=$1 FOR UPDATE', [workspace]);
    const project = await getProject(workspace, projectId, client);
    if (recipe && samples[project.template].recipe.id !== recipe) throw new DomainError(400, 'Unknown sample task.');
    if (recipe) instruction = samples[project.template].recipe.instruction;
    const existing = await client.query<Task>(
      `SELECT ${publicTaskColumns} FROM tasks WHERE project_id=$1 AND request_id=$2`, [projectId, request]
    );
    if (existing.rows[0]) {
      const task = existing.rows[0];
      if (task.instruction !== instruction || task.recipe !== (recipe ?? null)) {
        throw new DomainError(409, 'This request ID was already used for a different task.');
      }
      return { task, created: false };
    }
    if (config.APP_MODE === 'demo' && !recipe) throw new DomainError(400, 'Choose the sample task for this project.');
    const { rows: counts } = await client.query<{ total: number; active: number }>(
      `SELECT count(*)::int total, count(*) FILTER (WHERE state <> ALL($2::text[]))::int active
       FROM tasks JOIN projects ON projects.id=tasks.project_id WHERE workspace_id=$1`, [workspace, terminal]
    );
    if (counts[0].total >= 50 || counts[0].active >= 5) {
      throw new DomainError(409, 'Workspace task limit reached. Finish or cancel active tasks before trying again.');
    }
    const id = randomUUID();
    const { rows } = await client.query<Task>(
      `INSERT INTO tasks(id,project_id,request_id,instruction,recipe) VALUES ($1,$2,$3,$4,$5) RETURNING ${publicTaskColumns}`,
      [id, projectId, request, recipe ? samples[project.template].recipe.instruction : instruction, recipe ?? null]
    );
    await enqueue(client, id, 'propose');
    await record(client, id, 'state', 'Task saved and added to the proposal queue.');
    return { task: rows[0], created: true };
  });
}

export async function listTasks(workspace: string, project: string | undefined, state: State | undefined) {
  return (await pool.query<Task>(
    `SELECT ${publicTaskColumns.split(',').map(column => `t.${column}`).join(',')}
     FROM tasks t JOIN projects p ON p.id=t.project_id
     WHERE p.workspace_id=$1 AND ($2::uuid IS NULL OR t.project_id=$2) AND ($3::text IS NULL OR t.state=$3)
     ORDER BY t.created_at DESC LIMIT 50`, [workspace, project ?? null, state ?? null]
  )).rows;
}

export async function getTask(workspace: string, id: string, client?: PoolClient) {
  const columns = client ? 't.*' : publicTaskColumns.split(',').map(column => `t.${column}`).join(',');
  const { rows } = await (client ?? pool).query<StoredTask>(
    `SELECT ${columns} FROM tasks t JOIN projects p ON p.id=t.project_id
     WHERE p.workspace_id=$1 AND t.id=$2 ${client ? 'FOR UPDATE OF t' : ''}`, [workspace, id]
  );
  if (!rows[0]) throw new DomainError(404, 'Task not found.');
  return rows[0];
}

export async function readEvents(id: string, cursor: string) {
  return (await pool.query<Trace>(
    'SELECT id,kind,message,created_at FROM task_events WHERE task_id=$1 AND id>$2 ORDER BY id LIMIT 250', [id, cursor]
  )).rows;
}

export async function readJobs(id: string) {
  return (await pool.query<JobTiming>(
    'SELECT id,kind,status,attempt,available_at,started_at,finished_at FROM jobs WHERE task_id=$1 ORDER BY available_at,id', [id]
  )).rows;
}

export async function decide(workspace: string, taskId: string, action: 'approve' | 'reject' | 'cancel') {
  await transaction(async client => {
    const task = await getTask(workspace, taskId, client);
    if (action === 'cancel') {
      if (terminal.includes(task.state)) throw new DomainError(409, 'This task has already ended.');
      await changeState(client, task.id, 'CANCELLED', 'Cancelled by the user.');
      return;
    }
    if (task.state !== 'AWAITING_APPROVAL' || !task.proposal) throw new DomainError(409, 'This task has no proposal awaiting review.');
    if (action === 'reject') {
      await changeState(client, task.id, 'REJECTED', 'Proposal rejected. Files were left as they were.');
      return;
    }
    const project = await getProject(workspace, task.project_id, client);
    if (project.revision !== task.base_revision) throw new DomainError(409, 'Files changed since this proposal. Run a new task against the latest revision.');
    for (const change of task.proposal) {
      const updated = await client.query('UPDATE files SET content=$3 WHERE project_id=$1 AND path=$2 AND content=$4',
        [project.id, change.path, change.after, change.before]);
      if (!updated.rowCount) throw new DomainError(409, 'A proposed file changed. Run a fresh task.');
    }
    await client.query('UPDATE projects SET revision=revision+1 WHERE id=$1', [project.id]);
    const snapshot = await getFiles(project.id, client);
    await client.query('UPDATE tasks SET approved_snapshot=$2 WHERE id=$1', [task.id, JSON.stringify(snapshot)]);
    await record(client, task.id, 'tool', `Applied ${task.proposal.length} approved file edit(s) at revision ${project.revision + 1}.`);
    await changeState(client, task.id, 'TESTING', 'Approved changes applied. Verification queued.');
    await enqueue(client, task.id, 'test');
  });
  return getTask(workspace, taskId);
}

export async function claim(workerId: string): Promise<Job | undefined> {
  return transaction(async client => {
    const { rows } = await client.query<Job>(
      `WITH next AS (
        SELECT j.id FROM jobs j JOIN tasks t ON t.id=j.task_id JOIN projects p ON p.id=t.project_id
        WHERE (p.workspace_id=$3) = $4 AND j.status='pending' AND j.available_at<=now() AND t.state IN ('QUEUED','TESTING')
        ORDER BY j.available_at,j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1
      )
      UPDATE jobs SET status='running', attempt=attempt+1, worker_id=$1, claim_token=$2,
        lease_until=now()+interval '12 seconds', deadline=now()+interval '65 seconds', started_at=now()
      FROM next WHERE jobs.id=next.id RETURNING jobs.*`, [workerId, randomUUID(), localWorkspace, config.APP_MODE === 'local']
    );
    const job = rows[0];
    if (!job) return;
    const task = await lockTask(client, job.task_id);
    if (task.state === 'CANCELLED') {
      await finishJob(client, job.id, 'cancelled');
      return;
    }
    if (job.kind === 'propose') await changeState(client, job.task_id, 'RUNNING', 'Agent picked up the task.');
    await record(client, job.task_id, 'queue', `Worker started ${job.kind} attempt ${job.attempt} of ${maxAttempts}.`);
    return job;
  });
}

async function lockTask(client: PoolClient, id: string) {
  const { rows } = await client.query<StoredTask>('SELECT * FROM tasks WHERE id=$1 FOR UPDATE', [id]);
  return rows[0];
}

async function finishJob(client: PoolClient, id: string, status: 'done' | 'dead' | 'cancelled') {
  await client.query(
    'UPDATE jobs SET status=$2, finished_at=now(), lease_until=NULL, claim_token=NULL WHERE id=$1', [id, status]
  );
}

export async function heartbeat(job: Job) {
  const { rowCount } = await pool.query(
    `UPDATE jobs j SET lease_until=LEAST(deadline,now()+interval '12 seconds')
     FROM tasks t WHERE j.task_id=t.id AND j.id=$1 AND j.claim_token=$2 AND j.status='running'
     AND j.lease_until>now() AND j.deadline>now() AND t.state <> 'CANCELLED'`,
    [job.id, job.claim_token]
  );
  return Boolean(rowCount);
}

async function fenced<T>(job: Job, commit: (client: PoolClient, task: StoredTask) => Promise<T>): Promise<T | undefined> {
  return transaction(async client => {
    const { rowCount } = await client.query(
      `SELECT id FROM jobs WHERE id=$1 AND claim_token=$2 AND status='running'
       AND lease_until>now() AND deadline>now() FOR UPDATE`, [job.id, job.claim_token]
    );
    if (!rowCount) return;
    const task = await lockTask(client, job.task_id);
    if (task.state === 'CANCELLED') {
      await finishJob(client, job.id, 'cancelled');
      return;
    }
    return commit(client, task);
  });
}

export async function logJob(job: Job, kind: string, message: string) {
  return fenced(job, async client => record(client, job.task_id, kind, message));
}

export async function jobInput(job: Job) {
  return fenced(job, async (client, task) => {
    const { rows } = await client.query<Project>('SELECT * FROM projects WHERE id=$1 FOR SHARE', [task.project_id]);
    return { task, project: rows[0], files: job.kind === 'test' ? task.approved_snapshot ?? [] : await getFiles(task.project_id, client) };
  });
}

export async function publishProposal(job: Job, revision: number, summary: string, changes: Change[]) {
  await fenced(job, async client => {
    await client.query('UPDATE tasks SET summary=$2, proposal=$3, base_revision=$4 WHERE id=$1',
      [job.task_id, summary, JSON.stringify(changes), revision]);
    await changeState(client, job.task_id, 'PROPOSAL_READY', 'Diff generated and stored.');
    await changeState(client, job.task_id, 'AWAITING_APPROVAL', 'Waiting for your review.');
    await finishJob(client, job.id, 'done');
  });
}

export async function publishTests(job: Job, result: Result, allowCorrection: boolean) {
  await fenced(job, async (client, task) => {
    await client.query('UPDATE tasks SET result=$2 WHERE id=$1', [task.id, JSON.stringify(result)]);
    await record(client, task.id, 'result', result.detail);
    if (!result.passed && allowCorrection && task.iteration === 0) {
      await client.query('UPDATE tasks SET iteration=iteration+1 WHERE id=$1', [task.id]);
      await changeState(client, task.id, 'QUEUED', 'Verification failed. One corrective proposal was queued for review.');
      await enqueue(client, task.id, 'propose');
    } else {
      await changeState(client, task.id, result.passed ? 'COMPLETED' : 'FAILED', result.passed ? 'Task completed.' : 'Task failed verification.', result.passed ? null : result.detail);
    }
    await finishJob(client, job.id, 'done');
  });
}

async function retry(client: PoolClient, job: Claim | Job, task: StoredTask, reason: string, retryable: boolean) {
  if (task.state === 'CANCELLED') {
    await finishJob(client, job.id, 'cancelled');
  } else if (retryable && job.attempt < maxAttempts) {
    const seconds = 2 ** job.attempt;
    await client.query(
      `UPDATE jobs SET status='pending', available_at=now()+($2::int * interval '1 second'),
       claim_token=NULL, lease_until=NULL, deadline=NULL, worker_id=NULL WHERE id=$1`, [job.id, seconds]
    );
    await client.query('UPDATE tasks SET retries=retries+1 WHERE id=$1', [task.id]);
    await changeState(client, task.id, job.kind === 'propose' ? 'QUEUED' : 'TESTING',
      `${reason} Retrying in ${seconds}s.`);
  } else {
    await finishJob(client, job.id, 'dead');
    await changeState(client, task.id, 'FAILED', reason, reason);
  }
}

export async function failJob(job: Job, reason: string, retryable: boolean) {
  await fenced(job, (client, task) => retry(client, job, task, reason, retryable));
}

export async function recover() {
  await transaction(async client => {
    const { rows } = await client.query<Claim>(
      `SELECT j.* FROM jobs j JOIN tasks t ON t.id=j.task_id
       WHERE (j.status='running' AND (j.lease_until<=now() OR j.deadline<=now()))
          OR (j.status IN ('pending','running') AND t.state='CANCELLED')
       ORDER BY j.id FOR UPDATE OF j SKIP LOCKED LIMIT 20`
    );
    for (const job of rows) {
      const task = await lockTask(client, job.task_id);
      await retry(client, job, task, 'Worker lease expired before completion.', true);
    }
  });
}

export async function touchWorker(id: string) {
  await pool.query('INSERT INTO workers(id,app_mode) VALUES ($1,$2) ON CONFLICT(id) DO UPDATE SET last_seen=now()', [id, config.APP_MODE]);
}

export async function status(workspace: string) {
  const { rows } = await pool.query<{
    workers: number; queued: number; running: number; completed: number; retries: number; average_ms: number | null
  }>(
    `SELECT
      (SELECT count(*)::int FROM workers WHERE last_seen>now()-interval '15 seconds' AND app_mode=$2) workers,
      count(*) FILTER (WHERE j.status='pending' AND t.state <> 'CANCELLED')::int queued,
      count(*) FILTER (WHERE j.status='running' AND t.state <> 'CANCELLED')::int running,
      count(*) FILTER (WHERE j.status='done' AND j.kind='test' AND t.state='COMPLETED')::int completed,
      coalesce(sum(GREATEST(j.attempt-1,0)),0)::int retries,
      round(avg(extract(epoch FROM (j.finished_at-j.started_at))*1000)
        FILTER (WHERE j.status='done' AND j.kind='test'))::int average_ms
     FROM jobs j JOIN tasks t ON t.id=j.task_id JOIN projects p ON p.id=t.project_id
     WHERE p.workspace_id=$1`, [workspace, config.APP_MODE]
  );
  return rows[0];
}
