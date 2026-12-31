import { existsSync } from 'node:fs';
import { z } from 'zod';

if (existsSync('.env')) process.loadEnvFile('.env');
if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL) {
  throw new Error('Production requires an explicit DATABASE_URL.');
}

export const config = z.object({
  DATABASE_URL: z.string().min(1).default('postgres://workspace:workspace@127.0.0.1:5435/workspace'),
  APP_MODE: z.enum(['demo', 'local']).default('demo'),
  BIND_HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  APP_ORIGIN: z.url().optional(),
  EXECUTION_MODE: z.enum(['simulated', 'docker']).default('simulated'),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  AGENT_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
  AGENT_MODEL: z.string().min(1).optional(),
  AGENT_API_KEY: z.string().min(1).optional()
}).parse(Object.fromEntries(Object.entries(process.env).filter(([, value]) => value !== '')));

if (config.APP_MODE === 'local' && !['127.0.0.1', '::1'].includes(config.BIND_HOST)) {
  throw new Error('Local execution mode requires a loopback bind address.');
}
if (config.APP_MODE === 'demo' && (config.EXECUTION_MODE !== 'simulated' || config.AGENT_ENDPOINT)) {
  throw new Error('Demo mode requires simulated execution and the built-in provider.');
}
if (Boolean(config.AGENT_MODEL) !== Boolean(config.AGENT_ENDPOINT)) {
  throw new Error('Set AGENT_ENDPOINT and AGENT_MODEL together.');
}
