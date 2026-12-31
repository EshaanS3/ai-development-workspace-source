import { describe, expect, it } from 'vitest';
import { deterministic } from '../apps/server/src/agent.ts';
import { boundedProcess, simulatedTests } from '../apps/server/src/execution.ts';
import { samples } from '../apps/server/src/samples.ts';

const signal = () => new AbortController().signal;
const ignoreLog = async () => {};

describe('deterministic agent', () => {
  it.each(['typescript', 'javascript', 'python'] as const)('generates a targeted %s patch and verifies the expected snapshot', async template => {
    const sample = samples[template];
    const proposal = await deterministic.propose({
      template, instruction: sample.recipe.instruction, sample: true, files: sample.files, prior: null
    }, signal());
    expect(proposal.changes).toHaveLength(1);
    const [change] = proposal.changes;
    expect(change.path).toBe(sample.recipe.path);
    expect(change.patch).toContain('-' + sample.recipe.before);
    expect(change.patch).toContain('+' + sample.recipe.after);
    const applied = sample.files.map(file => file.path === change.path ? { ...file, content: change.after } : file);
    const log: string[] = [];
    const result = await simulatedTests(template, applied, async line => { log.push(line); }, signal());
    expect(result).toMatchObject({ mode: 'simulated', passed: true });
    expect(log).toContain(`PASS · ${sample.recipe.checks[0]} (simulated)`);
  });

  it('does not run arbitrary instructions or report success for an altered suite', async () => {
    const { files } = samples.python;
    await expect(deterministic.propose({
      template: 'python', instruction: 'Implement an unrelated feature', sample: false, files, prior: null
    }, signal())).rejects.toThrow('supports the suggested sample task');
    const result = await simulatedTests('python', files, ignoreLog, signal());
    expect(result.passed).toBe(false);
  });
});

describe('execution limits', () => {
  it('kills a process after the configured deadline', async () => {
    const result = await boundedProcess(process.execPath, ['-e', 'setInterval(()=>{},100)'], { timeout: 120, limit: 2000 });
    expect(result).toMatchObject({ code: null, stop: 'timeout' });
  });

  it('terminates execution when the output exceeds its byte budget', async () => {
    const result = await boundedProcess(process.execPath, ['-e', 'console.log("x".repeat(8192))'], { timeout: 3000, limit: 32 });
    expect(result.output).toHaveLength(32);
    expect(result.stop).toBe('output');
  });

  it('can be cancelled by the calling worker', async () => {
    const controller = new AbortController();
    const processResult = boundedProcess(process.execPath, ['-e', 'setInterval(()=>{},100)'], {
      timeout: 3000, limit: 1000, signal: controller.signal
    });
    controller.abort();
    expect((await processResult).stop).toBe('cancelled');
  });
});
