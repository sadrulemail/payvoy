// Starts a local Anvil node for development (chain id 31337, instant mining).
//
// A new chain begins half a year ago, so the demo data can tell its story with real dates. The API brings the chain to
// the present, with or without the demo.
//
// The chain is kept next to the API's embedded database, so both survive a restart; to begin again, delete the folder
// apps/api/data. Anvil could save itself every few seconds, but it would rewrite the whole file each time, whether
// something happened or not. This script saves after new blocks only, and never leaves half a file behind.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { foundryBin } from './foundry.mjs';

const START_DAYS_AGO = 176;
const SAVE_EVERY_MS = 3000;
const port = process.env.ANVIL_PORT ?? '8554';
const file =
  process.env.ANVIL_STATE ?? fileURLToPath(new URL('../apps/api/data/anvil-state.json', import.meta.url));
mkdirSync(dirname(file), { recursive: true });

// Without --prune-history Anvil keeps the state after every block on disk: 750 MB for the demo, never cleaned up.
const args = ['--chain-id', '31337', '--port', port, '--prune-history'];
if (existsSync(file)) args.push('--load-state', file);
else args.push('--timestamp', String(Math.floor(Date.now() / 1000) - START_DAYS_AGO * 86_400));

console.log(`anvil ${args.join(' ')}`);
const child = spawn(foundryBin('anvil'), args, { stdio: 'inherit' });
child.on('error', (error) => {
  console.error(`Could not start anvil (${error.message}). Install Foundry: https://getfoundry.sh`);
  process.exit(1);
});
child.on('exit', (code) => process.exit(code ?? 0));

async function rpc(method) {
  const response = await fetch(`http://127.0.0.1:${port}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [] }),
  });
  return (await response.json()).result;
}

let savedBlock = null;
async function save() {
  const block = await rpc('eth_blockNumber');
  if (block === savedBlock) return;
  const dump = await rpc('anvil_dumpState');
  writeFileSync(`${file}.new`, gunzipSync(Buffer.from(dump.slice(2), 'hex')));
  renameSync(`${file}.new`, file);
  savedBlock = block;
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => void save().finally(() => child.kill(signal)));
}
for (;;) {
  await sleep(SAVE_EVERY_MS);
  // The node may still be starting, or be busy with the demo data.
  await save().catch(() => undefined);
}
