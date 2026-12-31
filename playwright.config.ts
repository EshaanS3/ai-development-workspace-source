import { defineConfig } from '@playwright/test';

const deployedUrl = process.env.E2E_BASE_URL;
const url = deployedUrl ?? 'http://127.0.0.1:4011';
const useDocker = process.env.E2E_DOCKER === '1';
const runtime = {
  APP_MODE: useDocker ? 'local' : 'demo',
  EXECUTION_MODE: useDocker ? 'docker' : 'simulated',
  BIND_HOST: '127.0.0.1',
  AGENT_ENDPOINT: '',
  AGENT_MODEL: '',
  AGENT_API_KEY: ''
};
if (deployedUrl && (new URL(deployedUrl).protocol !== 'https:' || useDocker)) {
  throw new Error('E2E_BASE_URL requires HTTPS and public demo mode.');
}
if (!deployedUrl && !process.env.DATABASE_URL) {
  throw new Error('Set DATABASE_URL to an isolated test database or E2E_BASE_URL to the deployed public demo.');
}

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 40_000,
  use: {
    baseURL: url,
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    launchOptions: {
      ...(process.env.E2E_SINGLE_PROCESS === '1' ? { args: ['--single-process', '--in-process-gpu', '--disable-gpu'] } : {})
    }
  },
  webServer: deployedUrl ? undefined : [
    { command: 'pnpm start', stdout: 'pipe', url: `${url}/ready`, env: { ...runtime, PORT: '4011' }, timeout: 30_000 },
    { command: 'pnpm worker', wait: { stdout: /worker_started/ }, env: runtime, timeout: 30_000 }
  ]
});
