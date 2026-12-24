import { CURRENCY_CODES, type Currency } from '@payvoy/core';
import { z } from 'zod';

/** Anvil's first test account: published in Foundry's docs, so anyone can spend from it. Local chains only. */
export const ANVIL_DEV_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
export const LOCAL_CHAIN_ID = 31337;

type Address = `0x${string}`;
const flag = z.enum(['true', 'false', '1', '0']).transform((value) => value === 'true' || value === '1');
const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, 'must be a 0x-prefixed address')
  .transform((value) => value.toLowerCase() as Address);
const json = <T extends z.ZodType>(schema: T) =>
  z
    .string()
    .transform((text, ctx) => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        ctx.addIssue({ code: 'custom', message: 'is not valid JSON' });
        return z.NEVER;
      }
    })
    .pipe(schema);

const coinsSchema = z.partialRecord(
  z.enum(CURRENCY_CODES as [Currency, ...Currency[]]),
  z.object({ address, feed: address }),
);
const contractsSchema = z.object({
  screening: address,
  fx: address,
  settlement: address,
  escrow: address,
  factory: address,
  anchor: address,
});
export type ContractAddresses = z.infer<typeof contractsSchema>;

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().optional(),
    PORT: z.coerce.number().int().min(1).max(65535).default(4800),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

    DATABASE_URL: z.string().optional(),
    PGLITE_DATA_DIR: z.string().default('./data/pglite'),

    JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
    JWT_TTL: z.string().default('8h'),
    KEY_ENCRYPTION_KEY: z
      .string()
      .regex(/^[0-9a-fA-F]{64}$/, 'must be 32 bytes, hex encoded (64 characters)'),
    /** Whether Payvoy may hold approval keys for people who have no passkey or wallet yet. */
    HOSTED_KEYS: flag.optional(),

    PUBLIC_URL: z.url().default('http://localhost:5873'),
    CORS_ORIGINS: z.string().default('http://localhost:5873'),
    // How many proxies stand in front. Trusting all of them would let a client invent its own address.
    TRUST_PROXY: z
      .union([flag.transform((on) => (on ? 1 : 0)), z.coerce.number().int().min(0).max(10)])
      .default(0),

    CHAIN_RPC_URL: z.url().default('http://127.0.0.1:8554'),
    CHAIN_ID: z.coerce.number().int().positive().default(LOCAL_CHAIN_ID),
    CHAIN_NAME: z.string().default('Payvoy Demo Chain'),
    CHAIN_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/, 'must be a 0x-prefixed 32-byte hex key'),
    CHAIN_AUTO_DEPLOY: flag.default(false),
    CHAIN_EXPLORER_URL: z.url().optional(),
    /** Blocks to wait before an event counts. 0 on a local chain, more where blocks can still be replaced. */
    CHAIN_CONFIRMATIONS: z.coerce.number().int().min(0).max(200).default(0),
    /** Block the contracts were deployed in, so the first look at a long chain does not start at zero. */
    CHAIN_START_BLOCK: z.coerce.number().int().min(0).default(0),
    /** Contracts that are already deployed, and existing coins with their price feeds, as JSON. */
    CONTRACTS: json(contractsSchema).optional(),
    COINS: json(coinsSchema).optional(),

    /** Fee on top of each payment, in hundredths of a per cent, and the most one payment can cost in dollars. */
    FEE_BPS: z.coerce.number().int().min(0).max(100).default(10),
    FEE_CAP_USD: z.coerce.number().min(0).max(10_000).default(25),
    /** The furthest a conversion may be from the reference rate. */
    FX_MAX_SPREAD_BPS: z.coerce.number().int().min(1).max(500).default(100),
    /** Use the European Central Bank's daily rates instead of simulated ones. */
    LIVE_RATES: flag.default(false),

    KEEPER_INTERVAL_SECONDS: z.coerce.number().int().min(0).default(5),
    ANCHOR_INTERVAL_SECONDS: z.coerce.number().int().min(0).default(60),
    ANCHOR_MAX_EVENTS: z.coerce.number().int().min(1).max(10_000).default(1000),
    WEBHOOK_INTERVAL_SECONDS: z.coerce.number().int().min(0).default(5),
    /** Lets webhooks reach this computer and its network. Off in production unless set. */
    WEBHOOK_ALLOW_INTERNAL: flag.optional(),
    RATE_LIMIT_LOGIN: z.coerce.number().int().min(1).default(10),
    RATE_LIMIT_PUBLIC: z.coerce.number().int().min(1).default(120),
    RATE_LIMIT_DEFAULT: z.coerce.number().int().min(1).default(600),

    SEED_DEMO_DATA: flag.default(false),
    /** The "watch a payment" button on the home page, and top-ups with demo money. */
    DEMO_MODE: flag.optional(),
  })
  .superRefine((env, ctx) => {
    const problem = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    if (!env.CHAIN_AUTO_DEPLOY && !env.CONTRACTS) {
      problem('CONTRACTS', 'is required unless CHAIN_AUTO_DEPLOY=true');
    }
    if (env.CONTRACTS && !env.COINS) problem('COINS', 'is required together with CONTRACTS');
    if (env.COINS && !env.COINS.USD)
      problem('COINS', 'needs a US dollar coin: limits are counted in dollars');
    if (env.NODE_ENV === 'production' && /change[-_]?me/i.test(env.JWT_SECRET)) {
      problem('JWT_SECRET', 'still holds the example value');
    }
    if (env.NODE_ENV === 'production' && /^0+$/.test(env.KEY_ENCRYPTION_KEY)) {
      problem('KEY_ENCRYPTION_KEY', 'still holds the example value');
    }
    if (env.CHAIN_PRIVATE_KEY.toLowerCase() === ANVIL_DEV_PRIVATE_KEY && env.CHAIN_ID !== LOCAL_CHAIN_ID) {
      problem(
        'CHAIN_PRIVATE_KEY',
        `is Anvil's public test key, which must never be used outside a local chain (CHAIN_ID ${LOCAL_CHAIN_ID})`,
      );
    }
    if (env.CHAIN_ID !== LOCAL_CHAIN_ID && env.SEED_DEMO_DATA) {
      problem('SEED_DEMO_DATA', 'works only on a local Anvil chain, because it moves the clock back');
    }
  });

export type Env = z.infer<typeof EnvSchema>;

export interface Config {
  env: Env['NODE_ENV'];
  host: string;
  port: number;
  logLevel: Env['LOG_LEVEL'];
  database: { url: string | undefined; pgliteDataDir: string };
  auth: { jwtSecret: string; jwtTtl: string };
  keyEncryptionKey: Buffer;
  hostedKeys: boolean;
  /** The origin people open: invoice links and passkeys belong to it. */
  publicUrl: string;
  corsOrigins: string[];
  /** Number of proxies in front of the API: the client address is read that many hops back. */
  trustProxy: number;
  chain: {
    rpcUrl: string;
    chainId: number;
    chainName: string;
    privateKey: Address;
    autoDeploy: boolean;
    explorerUrl: string | undefined;
    confirmations: number;
    startBlock: number;
    contracts: ContractAddresses | undefined;
    coins: Partial<Record<Currency, { address: Address; feed: Address }>> | undefined;
  };
  fees: { bps: number; capUsd: number };
  fx: { maxSpreadBps: number; liveRates: boolean };
  keeper: { intervalSeconds: number };
  anchor: { intervalSeconds: number; maxEvents: number };
  webhooks: { intervalSeconds: number; allowInternal: boolean };
  /** Requests per minute per client IP. */
  rateLimit: { login: number; public: number; default: number };
  seedDemoData: boolean;
  demoMode: boolean;
}

/** Validates the environment once at start-up; the process refuses to start on bad configuration. */
export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  // Treat `KEY=` lines in .env files as "not set".
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ''));
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  const env = parsed.data;
  const isProduction = env.NODE_ENV === 'production';
  return {
    env: env.NODE_ENV,
    // In a container the network decides who gets in. On a developer's computer, with public demo passwords, nobody does.
    host: env.HOST ?? (isProduction ? '0.0.0.0' : '127.0.0.1'),
    port: env.PORT,
    logLevel: env.LOG_LEVEL,
    database: { url: env.DATABASE_URL, pgliteDataDir: env.PGLITE_DATA_DIR },
    auth: { jwtSecret: env.JWT_SECRET, jwtTtl: env.JWT_TTL },
    keyEncryptionKey: Buffer.from(env.KEY_ENCRYPTION_KEY, 'hex'),
    hostedKeys: env.HOSTED_KEYS ?? !isProduction,
    publicUrl: env.PUBLIC_URL.replace(/\/+$/, ''),
    corsOrigins: env.CORS_ORIGINS.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    trustProxy: env.TRUST_PROXY,
    chain: {
      rpcUrl: env.CHAIN_RPC_URL,
      chainId: env.CHAIN_ID,
      chainName: env.CHAIN_NAME,
      privateKey: env.CHAIN_PRIVATE_KEY as Address,
      autoDeploy: env.CHAIN_AUTO_DEPLOY,
      explorerUrl: env.CHAIN_EXPLORER_URL?.replace(/\/+$/, ''),
      confirmations: env.CHAIN_CONFIRMATIONS,
      startBlock: env.CHAIN_START_BLOCK,
      contracts: env.CONTRACTS,
      coins: env.COINS,
    },
    fees: { bps: env.FEE_BPS, capUsd: env.FEE_CAP_USD },
    fx: { maxSpreadBps: env.FX_MAX_SPREAD_BPS, liveRates: env.LIVE_RATES },
    keeper: { intervalSeconds: env.KEEPER_INTERVAL_SECONDS },
    anchor: { intervalSeconds: env.ANCHOR_INTERVAL_SECONDS, maxEvents: env.ANCHOR_MAX_EVENTS },
    webhooks: {
      intervalSeconds: env.WEBHOOK_INTERVAL_SECONDS,
      allowInternal: env.WEBHOOK_ALLOW_INTERNAL ?? !isProduction,
    },
    rateLimit: {
      login: env.RATE_LIMIT_LOGIN,
      public: env.RATE_LIMIT_PUBLIC,
      default: env.RATE_LIMIT_DEFAULT,
    },
    seedDemoData: env.SEED_DEMO_DATA,
    demoMode: env.DEMO_MODE ?? !isProduction,
  };
}
