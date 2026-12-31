import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const origin = new URL(process.env.APP_ORIGIN || process.env.RENDER_EXTERNAL_URL || '');
if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
  throw new Error('Set APP_ORIGIN to the public HTTPS origin.');
}

const env = {
  ...process.env,
  APP_ORIGIN: origin.origin,
  APP_MODE: 'demo',
  EXECUTION_MODE: 'simulated',
  BIND_HOST: '0.0.0.0'
};
const children = ['api', 'worker'].map(role => spawn(process.execPath, [
  '--import', 'tsx', fileURLToPath(new URL(`../apps/server/src/${role}.ts`, import.meta.url))
], { env, stdio: 'inherit' }));

let stopping = false;
function shutdown(exitCode) {
  if (stopping) return;
  stopping = true;
  process.exitCode = exitCode;
  for (const child of children) {
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  }
  const deadline = setTimeout(() => {
    for (const child of children) {
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  }, 8000);
  deadline.unref();
}

for (const child of children) {
  child.on('error', error => {
    console.error(error);
    shutdown(1);
  });
  child.on('exit', code => shutdown(code || 1));
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => shutdown(0));
