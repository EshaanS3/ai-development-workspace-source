import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

const port = Number(process.env.EMBEDDED_DB_PORT ?? 5435);
const directory = resolve(process.env.EMBEDDED_DB_DIR ?? '.local-db');
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid EMBEDDED_DB_PORT.');
const db = await PGlite.create(directory);
const server = new PGLiteSocketServer({ db, host: '127.0.0.1', port, maxConnections: 24 });
await server.start();
console.log(`Development database on 127.0.0.1:${port}`);
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  await server.stop();
  await db.close();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void shutdown());
