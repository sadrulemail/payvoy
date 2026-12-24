import { readFileSync } from 'node:fs';

/**
 * The API's release version, read from its package.json so the OpenAPI document and /v1/meta never
 * drift from it. Both src/lib/ and the built dist/lib/ sit two levels below package.json.
 */
export const API_VERSION: string = (
  JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }
).version;
