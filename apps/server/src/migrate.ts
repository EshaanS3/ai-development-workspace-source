import { readdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { pool, transaction } from './db.ts';

export async function migrate() {
  const directory = new URL('../migrations/', import.meta.url);
  const names = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort();
  await transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(86420261)');
    await client.query('CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY, applied_at timestamptz DEFAULT now())');
    const existing = await client.query<{ name: string }>('SELECT name FROM migrations');
    const applied = new Set(existing.rows.map(row => row.name));
    for (const name of names) {
      if (applied.has(name)) continue;
      await client.query(await readFile(new URL(name, directory), 'utf8'));
      await client.query('INSERT INTO migrations(name) VALUES ($1)', [name]);
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await migrate();
    console.log('Migrations ready');
  } finally {
    await pool.end();
  }
}
