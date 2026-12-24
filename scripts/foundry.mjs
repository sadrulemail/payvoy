// Resolves a Foundry binary: ~/.foundry/bin (where foundryup installs it) first, then PATH.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function foundryBin(name) {
  const file = process.platform === 'win32' ? `${name}.exe` : name;
  const installed = join(homedir(), '.foundry', 'bin', file);
  return existsSync(installed) ? installed : name;
}
