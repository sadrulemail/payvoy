// Creates .env from .env.example with freshly generated secrets. Never overwrites an existing .env.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const target = `${root}.env`;

if (existsSync(target)) {
  console.log('.env already exists: left unchanged.');
  process.exit(0);
}

const env = readFileSync(`${root}.env.example`, 'utf8')
  .replace(/^JWT_SECRET=.*$/m, `JWT_SECRET=${randomBytes(48).toString('base64url')}`)
  .replace(/^KEY_ENCRYPTION_KEY=.*$/m, `KEY_ENCRYPTION_KEY=${randomBytes(32).toString('hex')}`)
  .replace(/^POSTGRES_PASSWORD=.*$/m, `POSTGRES_PASSWORD=${randomBytes(18).toString('base64url')}`);

writeFileSync(target, env, { mode: 0o600 });
console.log(
  'Created .env with a random JWT_SECRET, KEY_ENCRYPTION_KEY and POSTGRES_PASSWORD. Back up KEY_ENCRYPTION_KEY.',
);
