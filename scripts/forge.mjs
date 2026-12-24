// Runs forge inside contracts/ with the arguments given, e.g. `node scripts/forge.mjs test -vv`.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { foundryBin } from './foundry.mjs';

const cwd = fileURLToPath(new URL('../contracts/', import.meta.url));
const child = spawn(foundryBin('forge'), process.argv.slice(2), { cwd, stdio: 'inherit' });
child.on('error', (error) => {
  console.error(`Could not start forge (${error.message}). Install Foundry: https://getfoundry.sh`);
  process.exit(1);
});
child.on('exit', (code) => process.exit(code ?? 1));
