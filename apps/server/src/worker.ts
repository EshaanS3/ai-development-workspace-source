import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { deterministic, openAICompatible } from './agent.ts';
import { config } from './config.ts';
import { pool } from './db.ts';
import { DomainError } from './domain.ts';
import type { Job } from './domain.ts';
import { dockerTests, simulatedTests } from './execution.ts';
import { migrate } from './migrate.ts';
import { claim, failJob, heartbeat, jobInput, logJob, publishProposal, publishTests, recover, touchWorker } from './store.ts';

export async function runJob(job: Job, stopping: AbortSignal) {
  const lease = new AbortController();
  const signal = AbortSignal.any([lease.signal, stopping]);
  let pulsing = false;
  const pulse = setInterval(async () => {
    if (pulsing || signal.aborted) return;
    pulsing = true;
    try {
      if (!await heartbeat(job)) lease.abort();
    } catch (error) {
      console.error(JSON.stringify({ event: 'heartbeat_error', job: job.id, code: error instanceof Error ? error.name : 'unknown' }));
      lease.abort();
    } finally {
      pulsing = false;
    }
  }, 1000);
  const log = (kind: string, message: string) => logJob(job, kind, message);
  try {
    const input = await jobInput(job);
    if (!input) return;
    const { project, task, files } = input;
    if (job.kind === 'propose') {
      const model = config.AGENT_ENDPOINT && !task.recipe;
      const provider = model ? openAICompatible : deterministic;
      await log('tool', `Inspect repository · ${files.length} files at revision ${project.revision}.`);
      const keywords = task.instruction.toLowerCase().match(/[a-z]{4,}/g) ?? [];
      const hits = files.filter(file => keywords.some(word => file.content.toLowerCase().includes(word))).map(file => file.path);
      await log('tool', `Search repository · ${hits.join(', ') || 'No keyword matches'}.`);
      await log('tool', model ? 'Request structured edits from the configured model.' : 'Generate edits with the deterministic sample provider.');
      await delay(240, undefined, { signal });
      const proposal = await provider.propose({ template: project.template, files, instruction: task.instruction, sample: Boolean(task.recipe), prior: task.result }, signal);
      await publishProposal(job, project.revision, proposal.summary, proposal.changes);
    } else {
      const execute = config.EXECUTION_MODE === 'docker' ? dockerTests : simulatedTests;
      const result = await execute(project.template, files, message => log('log', message), signal);
      await publishTests(job, result, Boolean(config.AGENT_ENDPOINT && !task.recipe && result.mode === 'docker'));
    }
  } catch (error) {
    if (signal.aborted) return;
    const permanent = error instanceof DomainError;
    if (!permanent) console.error(JSON.stringify({ event: 'job_error', job: job.id, code: error instanceof Error ? error.name : 'unknown' }));
    await failJob(job, permanent ? error.message : `The ${job.kind} job encountered an infrastructure error.`, !permanent);
  } finally {
    clearInterval(pulse);
  }
}

async function runWorker() {
  await migrate();
  const id = randomUUID();
  const shutdown = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM'] as const) process.once(name, () => shutdown.abort());
  console.log(JSON.stringify({ event: 'worker_started', id, concurrency: config.WORKER_CONCURRENCY }));
  const active = new Set<Promise<void>>();
  let lastPulse = 0;
  let lastCleanup = 0;
  try {
    while (!shutdown.signal.aborted) {
      try {
        if (Date.now() - lastPulse >= 2000) {
          await touchWorker(id);
          await recover();
          lastPulse = Date.now();
        }
        if (Date.now() - lastCleanup >= 600_000) {
          if (config.APP_MODE === 'demo') {
            await pool.query(`DELETE FROM workspaces WHERE id IN (
              SELECT id FROM workspaces WHERE created_at<now()-interval '7 days' AND id <> '00000000-0000-4000-8000-000000000001'
              LIMIT 50
            )`);
          }
          await pool.query("DELETE FROM workers WHERE last_seen<now()-interval '1 day'");
          lastCleanup = Date.now();
        }
        while (active.size < config.WORKER_CONCURRENCY && !shutdown.signal.aborted) {
          const job = await claim(id);
          if (!job) break;
          const work = runJob(job, shutdown.signal)
            .catch(error => console.error(JSON.stringify({ event: 'worker_job_error', job: job.id, code: error instanceof Error ? error.name : 'unknown' })))
            .finally(() => active.delete(work));
          active.add(work);
        }
      } catch (error) {
        console.error(JSON.stringify({ event: 'worker_poll_error', code: error instanceof Error ? error.name : 'unknown' }));
        await delay(1500);
      }
      await delay(300);
    }
  } finally {
    await Promise.allSettled(active);
    await pool.query('DELETE FROM workers WHERE id=$1', [id]).catch(error => console.error(error.name));
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runWorker();
}
