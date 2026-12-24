// Loads the demo network into an empty database: `pnpm seed`.
// With the embedded database (no DATABASE_URL), stop the API first: PGlite allows one process per data directory.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createChainGateway } from '../chain/index.js';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/client.js';
import { migrate } from '../db/migrate.js';
import { createSettingsStore } from '../lib/settings.js';
import { isDatabaseEmpty, seedDemoData } from '../seed/demo.js';
import { createServices } from '../services/index.js';

const envFile = fileURLToPath(new URL('../../../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const config = loadConfig();
const db = await createDatabase(config.database);
try {
  await migrate(db);
  if (!(await isDatabaseEmpty(db))) {
    console.log('The database already has data; nothing to do. Use a new one to reload the demo.');
  } else {
    const chain = await createChainGateway(config, createSettingsStore(db), console);
    await seedDemoData(createServices({ config, db, chain, log: console }), console);
  }
} finally {
  await db.close();
}
