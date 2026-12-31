import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { editablePath } from './validation.ts';
import type { Result, SourceFile, Template } from './domain.ts';
import { samples } from './samples.ts';

export async function simulatedTests(template: Template, files: SourceFile[], log: (message: string) => Promise<void>, signal: AbortSignal): Promise<Result> {
  const start = performance.now();
  const sample = samples[template];
  await log('Simulated sample verification started. Repository code is treated as text.');
  const relevant = sample.files.filter(file => file.path === sample.recipe.path || file.path.startsWith('tests/'));
  const matched = relevant.every(file => {
    const expected = file.path === sample.recipe.path ? file.content.replace(sample.recipe.before, sample.recipe.after) : file.content;
    return files.find(candidate => candidate.path === file.path)?.content === expected;
  });
  for (const check of sample.recipe.checks) {
    await delay(275, undefined, { signal });
    await log(`${matched ? 'PASS' : 'UNVERIFIED'} · ${check} (simulated)`);
  }
  return {
    mode: 'simulated', passed: matched, duration: Math.round(performance.now() - start),
    detail: matched ? `${sample.recipe.checks.length} simulated checks passed against the expected sample snapshot.`
      : 'The files differ from the expected sample snapshot. Simulated checks could not verify these edits.'
  };
}

interface ProcessResult { code: number | null; output: string; stop: 'timeout' | 'cancelled' | 'output' | null }
export function boundedProcess(program: string, args: string[], options: {
  timeout: number;
  limit: number;
  signal?: AbortSignal;
  onLine?: (line: string) => void;
}): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    options.signal?.throwIfAborted();
    const child = spawn(program, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let pending = '';
    let bytes = 0;
    let stop: ProcessResult['stop'] = null;
    const terminate = (reason: NonNullable<ProcessResult['stop']>) => {
      if (stop) return;
      stop = reason;
      child.kill('SIGKILL');
    };
    const abort = () => terminate('cancelled');
    const timer = setTimeout(() => terminate('timeout'), options.timeout);
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) abort();
    const consume = (chunk: Buffer) => {
      if (stop) return;
      const available = options.limit - bytes;
      const text = chunk.subarray(0, available).toString('utf8');
      bytes += Math.min(available, chunk.length);
      output += text;
      const lines = (pending + text).split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) options.onLine?.(line);
      if (chunk.length > available) terminate('output');
    };
    child.stdout.on('data', consume);
    child.stderr.on('data', consume);
    child.once('error', reject);
    child.once('close', code => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      if (pending) options.onLine?.(pending);
      resolve({ code, output, stop });
    });
  });
}

export async function dockerTests(template: Template, files: SourceFile[], log: (message: string) => Promise<void>, signal: AbortSignal): Promise<Result> {
  const start = performance.now();
  const sample = samples[template];
  const directory = await mkdtemp(join(tmpdir(), 'ai-dev-run-'));
  const name = `ai-dev-test-${randomUUID()}`;
  let createAttempted = false;
  let created = false;
  try {
    for (const file of files) {
      const path = join(directory, editablePath.parse(file.path));
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, file.content, { flag: 'wx', mode: 0o644 });
    }
    // Docker's daemon needs to traverse this snapshot. Files are mounted read-only.
    const { chmod } = await import('node:fs/promises');
    await chmod(directory, 0o755);
    if (directory.includes(',')) throw new Error('Docker workspace path contains a comma.');
    await log(`Starting fixed ${template} suite in a constrained Docker container.`);
    createAttempted = true;
    const create = await boundedProcess('docker', [
      'create', '--name', name, '--rm', '--pull=never', '--network=none', '--user=65534:65534',
      '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--init',
      '--pids-limit=64', '--cpus=0.5', '--memory=192m', '--memory-swap=192m',
      '--log-driver=none', '--tmpfs=/tmp:rw,noexec,nosuid,size=16m',
      '--mount', `type=bind,source=${directory},target=/workspace,readonly`, '--workdir=/workspace',
      '--entrypoint=/bin/sh', sample.image, '-c', 'exec timeout -s KILL 25 "$@"', 'runner', ...sample.command
    ], { timeout: 8000, limit: 4096, signal });
    if (create.code !== 0) {
      await log('Docker could not create the test container. Verify the daemon and pre-pulled sample images.');
      throw new Error('Docker setup failed.');
    }
    created = true;
    const logs: string[] = [];
    const running = boundedProcess('docker', ['start', '--attach', name], {
      timeout: 30_000, limit: 24_000, signal,
      onLine: line => { if (logs.length < 150) logs.push(line.slice(0, 800)); }
    });
    const flush = async () => {
      while (logs.length) {
        const batch = logs.splice(0, 12).join('\n');
        await log(batch);
      }
    };
    // Keep the process promise handled while persisting its output.
    const ended = running.then(value => ({ value }), error => ({ error }));
    let outcome: Awaited<typeof ended> | undefined;
    while (!outcome) {
      outcome = await Promise.race([ended, delay(250, undefined)]);
      await flush();
    }
    if ('error' in outcome) throw outcome.error;
    const run = outcome.value;
    signal.throwIfAborted();
    const passed = run.code === 0 && !run.stop;
    const detail = passed ? 'The Docker test suite passed.'
      : run.stop === 'output' ? 'Test execution exceeded the output limit.'
      : run.stop === 'timeout' || run.code === 137 || run.code === 124 ? 'Test execution exceeded a time or memory limit.'
      : `The Docker test suite exited with code ${run.code ?? 'unknown'}.`;
    return { mode: 'docker', passed, duration: Math.round(performance.now() - start), detail, output: run.output.slice(-4000) };
  } finally {
    try {
      if (createAttempted) {
        const cleanup = await boundedProcess('docker', ['rm', '-f', name], { timeout: 5000, limit: 2048 });
        if (cleanup.code !== 0 && !/No such container/.test(cleanup.output) && created) {
          await log('Container cleanup could not be confirmed. Check the Docker daemon.');
        }
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
