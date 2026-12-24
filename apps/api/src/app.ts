import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { API_SCOPES, X402_HEADERS } from '@payvoy/core';
import Fastify, { type FastifyError, type FastifyServerOptions } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { ChainRejection, type ChainGateway } from './chain/index.js';
import type { Config } from './config.js';
import { isUniqueViolation, type Database } from './db/client.js';
import { FAVICON, LOGO } from './lib/brand.js';
import { AppError } from './lib/errors.js';
import { API_VERSION } from './lib/version.js';
import { authPlugin } from './plugins/auth.js';
import { idempotencyPlugin } from './plugins/idempotency.js';
import { accountRoutes } from './routes/account.js';
import { authRoutes } from './routes/auth.js';
import { businessRoutes } from './routes/business.js';
import { integrationRoutes } from './routes/integrations.js';
import { mcpRoutes } from './routes/mcp.js';
import { paymentRoutes } from './routes/payments.js';
import { publicRoutes } from './routes/public.js';
import { ApiKeyService } from './services/api-keys.js';
import { createServices } from './services/index.js';

export interface BuildAppOptions {
  config: Config;
  db: Database;
  chain: ChainGateway;
  logger?: FastifyServerOptions['logger'];
}

export async function buildApp({ config, db, chain, logger = false }: BuildAppOptions) {
  const app = Fastify({
    logger,
    // Hop 0 is the socket itself. Anything further back than our own proxies may be invented by the client.
    trustProxy: config.trustProxy > 0 && ((_address, hop) => hop < config.trustProxy),
    bodyLimit: 1024 * 1024,
  }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  const services = createServices({ config, db, chain, log: app.log });

  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  });
  await app.register(cors, {
    origin: config.corsOrigins,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      X402_HEADERS.signature,
      'Idempotency-Key',
      'MCP-Protocol-Version',
      'Mcp-Method',
      'Mcp-Name',
    ],
    exposedHeaders: [X402_HEADERS.required, X402_HEADERS.response, 'Content-Disposition'],
  });
  // Once the books and the chain do not agree, every answer would be a guess.
  app.addHook('onRequest', async ({ url }) => {
    if (chain.halted && /^\/(v1|mcp)\b/.test(url)) throw chain.halted;
  });
  // Sign-in, public checks and the demo set stricter limits of their own.
  await app.register(rateLimit, { max: config.rateLimit.default, timeWindow: '1 minute' });
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Payvoy API',
        version: API_VERSION,
        description:
          'Cross-border business payments in stablecoins. A company’s money sits in its own smart account; every ' +
          'payment is an order that people approve with their own keys, and the account contract checks the approvals. ' +
          'Amounts are whole numbers in millionths of a unit (1250000 is 1.25). Everything under Public works without ' +
          'an account.',
      },
      servers: [{ url: config.publicUrl }],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            description:
              'A session token from POST /v1/auth/login, or an API key (pvk_…) on the endpoints that name a scope. ' +
              `Scopes: ${Object.entries(API_SCOPES)
                .map(([code, label]) => `\`${code}\` (${label})`)
                .join(', ')}.`,
          },
        },
      },
      tags: [
        {
          name: 'Public',
          description: 'No account needed: rates, receipts, paying an invoice, the public record',
        },
        { name: 'Auth', description: 'Sign-up, sign-in and two-step sign-in' },
        { name: 'Account', description: 'Balances, movements, statements and receipts' },
        { name: 'Approvals', description: 'Orders, and the signatures that release them' },
        { name: 'Payees', description: 'The address book and checks on addresses' },
        { name: 'Payments', description: 'Single payments, now or planned, with or without conversion' },
        { name: 'Bills', description: 'Bills to pay, typed in or read from files' },
        { name: 'Payroll', description: 'People, payroll and batches in one approval' },
        { name: 'Invoices', description: 'Invoices with an address of their own' },
        { name: 'Escrow', description: 'Deals paid milestone by milestone' },
        { name: 'Conversion', description: 'Exchanging currencies and standing rules' },
        { name: 'Agents', description: 'Software that pays within a mandate' },
        { name: 'Settings', description: 'People, keys, approval rules, recovery' },
        { name: 'Integration', description: 'API keys, webhooks and MCP' },
        { name: 'Compliance', description: 'Travel Rule records' },
        { name: 'Platform', description: 'For the operator: sign-ups, screening, the keeper' },
      ],
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, {
    routePrefix: '/docs',
    staticCSP: true,
    logo: { type: 'image/svg+xml', content: LOGO, href: '/developers', target: '_self' },
    theme: {
      title: 'Payvoy API',
      favicon: [{ filename: 'mark.svg', rel: 'icon', type: 'image/svg+xml', sizes: 'any', content: FAVICON }],
      css: [{ filename: 'payvoy.css', content: '.swagger-ui .topbar { background: #1f1a2e }' }],
    },
  });
  await app.register(authPlugin, {
    secret: config.auth.jwtSecret,
    ttl: config.auth.jwtTtl,
    sessions: services.users,
    apiKeys: {
      matches: ApiKeyService.isApiKey,
      authenticate: (token) => services.apiKeys.authenticate(token),
    },
  });
  await app.register(idempotencyPlugin, { service: services.idempotency });

  app.setErrorHandler((error: FastifyError | ChainRejection, request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      });
    }
    // The contract has the last word on every rule. Its refusal is an answer, not a failure.
    if (error instanceof ChainRejection) {
      return reply.status(409).send({ error: { code: 'CHAIN_REJECTED', message: error.message } });
    }
    // Two people did the same at the same moment, and the database let only one of them through.
    if (isUniqueViolation(error)) {
      request.log.warn({ err: error }, 'The same thing twice');
      return reply.status(409).send({
        error: { code: 'CONFLICT', message: 'Someone else did this just now. Load the page again.' },
      });
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Some fields are missing or invalid.',
          details: error.validation.map((issue) => ({
            field: issue.instancePath.replace(/^\//, '').replaceAll('/', '.') || error.validationContext,
            message: issue.message,
          })),
        },
      });
    }
    if (error.statusCode === 429) {
      return reply
        .status(429)
        .send({ error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again shortly.' } });
    }
    if (error.statusCode && error.statusCode < 500) {
      return reply
        .status(error.statusCode)
        .send({ error: { code: error.code ?? 'BAD_REQUEST', message: error.message } });
    }
    request.log.error({ err: error }, 'Unhandled error');
    return reply
      .status(500)
      .send({ error: { code: 'INTERNAL', message: 'Something went wrong on our side.' } });
  });
  app.setNotFoundHandler((request, reply) =>
    reply
      .status(404)
      .send({ error: { code: 'NOT_FOUND', message: `No route for ${request.method} ${request.url}` } }),
  );

  // Every route that accepts API keys documents the scope they need.
  app.addHook('onRoute', (route) => {
    const scope = route.config?.apiKeyScope;
    if (!scope || !route.schema) return;
    const repeat =
      route.method !== 'POST'
        ? ''
        : route.config?.repeatKey === 'required'
          ? ' An `Idempotency-Key` header is required: with it, a repeated call never pays twice.'
          : ' Send an `Idempotency-Key` header to repeat a call safely.';
    const note = `API keys need the \`${scope}\` scope.${repeat}`;
    const schema = route.schema as { description?: string };
    schema.description = schema.description ? `${schema.description}\n\n${note}` : note;
  });

  await app.register(publicRoutes(services));
  await app.register(authRoutes(services));
  await app.register(accountRoutes(services));
  await app.register(paymentRoutes(services));
  await app.register(businessRoutes(services));
  await app.register(integrationRoutes(services));
  await app.register(mcpRoutes(services));

  return { app, services };
}
