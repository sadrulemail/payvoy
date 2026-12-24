import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { createChainGateway } from './chain/index.js';
import { loadConfig } from './config.js';
import { createDatabase } from './db/client.js';
import { migrate } from './db/migrate.js';
import { requestForLog } from './lib/log.js';
import { createSettingsStore } from './lib/settings.js';
import { assertDemoComplete, isDatabaseEmpty, seedDemoData } from './seed/demo.js';

// Local development reads the repository's .env; containers get their environment from compose.
const envFile = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const config = loadConfig();

function loggerOptions() {
  const options = { level: config.logLevel, serializers: { req: requestForLog } };
  if (config.env !== 'development') return options;
  return {
    ...options,
    transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } },
  };
}

const db = await createDatabase(config.database);
const applied = await migrate(db);
await assertDemoComplete(db);
const chain = await createChainGateway(config, createSettingsStore(db), {
  info: (message) => process.stdout.write(`${message}\n`),
});
const { app, services } = await buildApp({ config, db, chain, logger: loggerOptions() });

if (applied.length) app.log.info({ migrations: applied }, 'Applied database migrations');
app.log.info(
  { database: db.kind, chain: chain.info.network, contracts: chain.info.contracts },
  'Payvoy API starting',
);

if (config.seedDemoData && (await isDatabaseEmpty(db))) {
  app.log.info('Empty database and SEED_DEMO_DATA=true: loading the demo network');
  await seedDemoData(services, app.log);
}
try {
  await services.indexer.sync();
  await chain.catchUp();
} catch (error) {
  // The API still starts: it answers every request with the reason, so that people see it.
  if (!chain.halted) throw error;
}

services.keeper.start();
services.history.start();
services.webhooks.start();
await app.listen({ host: config.host, port: config.port });
app.log.info(`API docs at http://localhost:${config.port}/docs`);

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  app.log.info({ signal }, 'Shutting down');
  await services.keeper.stop();
  await services.history.stop();
  await services.webhooks.stop();
  await app.close();
  await db.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
