import { accountDescriptor, encodeHeader, X402_HEADERS } from '@payvoy/core';
import type { FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { notFound } from '../lib/errors.js';
import { API_VERSION } from '../lib/version.js';
import type { Services } from '../services/index.js';
import type { X402Answer } from '../services/x402.js';
import {
  address,
  defined,
  download,
  exchange,
  hash,
  idParams,
  micro,
  microOrZero,
  pagination,
} from './schemas.js';

const linkParams = z.object({ token: z.string().min(10).max(60) });

/** Everything that works without an account: paying an invoice, checking a receipt, checking the record. */
export const publicRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    const { config, chain, db, fx, history, home, invoices, ledger, x402, demo } = services;
    const tags = ['Public'];
    const limited = { rateLimit: { max: config.rateLimit.public, timeWindow: '1 minute' } };

    app.get('/health', { schema: { hide: true } }, async (_request, reply) => {
      const [chainTime, database] = await Promise.all([
        chain.now().catch(() => null),
        db.query('SELECT 1').then(
          () => true,
          () => false,
        ),
      ]);
      const ok = chainTime !== null && database && !chain.halted;
      return reply.status(database ? 200 : 503).send({
        status: ok ? 'ok' : 'degraded',
        version: API_VERSION,
        database: db.kind,
        chainTime,
        ...(chain.halted ? { problem: chain.halted.message } : {}),
      });
    });

    app.get(
      '/v1/meta',
      { schema: { tags, summary: 'Network, contracts, coins, fees and what this installation offers' } },
      async () => services.meta(),
    );

    app.get('/v1/stats', { config: limited, schema: { tags, summary: 'Payvoy in numbers' } }, async () =>
      home.publicStats(),
    );

    // ------------------------------------------------------------------ rates

    app.get(
      '/v1/fx/rates',
      {
        schema: {
          tags,
          summary: 'Reference rates, with their history',
          querystring: z.object({ days: z.coerce.number().int().min(1).max(400).default(30) }),
        },
      },
      async (request) => fx.rates(request.query.days),
    );

    app.post(
      '/v1/fx/preview',
      {
        config: limited,
        schema: {
          tags,
          summary: 'What a conversion would give right now, with every offer',
          description:
            'Name exactly one amount: `sellAmount` or `buyAmount`. Nothing is reserved. `sellAmount` and `minBuyAmount` in the answer are what an order for this conversion would say.',
          body: exchange,
        },
      },
      async (request) => fx.preview(defined(request.body)),
    );

    // ------------------------------------------------------------------ receipts

    app.get(
      '/v1/receipts/:id',
      {
        config: limited,
        schema: {
          tags,
          summary: 'A receipt, checked against the settlement contract',
          description: 'Shows what stands on the chain: accounts, amount, time. Names are never part of it.',
          params: z.object({ id: hash }),
        },
      },
      async (request) => ledger.receipt(request.params.id),
    );

    app.post(
      '/v1/receipts/check',
      {
        config: limited,
        schema: {
          tags,
          summary: 'Check the data of a receipt you were given',
          description:
            'Works out the receipt id from the data and asks the contract whether it issued it. `currency` is null for a coin Payvoy does not know: anyone can create a coin, give it a familiar name and get a real receipt for it.',
          body: z.object({
            payer: address,
            payee: address,
            token: address,
            amount: micro,
            fee: microOrZero,
            invoiceId: hash,
            memo: hash,
            paidAt: z.number().int().min(0),
            number: z.number().int().min(1),
            receiptId: hash.optional(),
          }),
        },
      },
      async (request) => ledger.checkReceipt(request.body),
    );

    app.get(
      '/v1/registered-invoices/:id',
      {
        config: limited,
        schema: {
          tags,
          summary: 'What the contract knows about an invoice',
          description:
            'For checking an extract somebody gave you: the fingerprint of the document, the amount, who issued it. ' +
            'The document and the names are not on the chain.',
          params: z.object({ id: hash }),
        },
      },
      async (request) => invoices.registered(request.params.id),
    );

    // ------------------------------------------------------------------ paying an invoice from a link

    app.get(
      '/v1/pay/:token',
      {
        config: limited,
        schema: { tags, summary: 'An invoice behind its link, with every way to pay it', params: linkParams },
      },
      async (request) => invoices.hosted(request.params.token),
    );

    app.get(
      '/v1/pay/:token/e-invoice',
      {
        config: limited,
        schema: { tags, summary: 'The invoice as an EN 16931 e-invoice (UBL 2.1)', params: linkParams },
      },
      async (request, reply) => {
        const file = await invoices.ublByLink(request.params.token);
        return reply.type('application/xml').header('content-disposition', download(file)).send(file.content);
      },
    );

    const answer = (reply: FastifyReply, result: X402Answer) => {
      if (result.status === 402) {
        reply.header(X402_HEADERS.required, encodeHeader(result.body));
      }
      if (result.settlement) {
        reply.header(X402_HEADERS.response, encodeHeader(result.settlement));
      }
      return reply.status(result.status).header('cache-control', 'no-store').send(result.body);
    };
    for (const method of ['GET', 'POST'] as const) {
      app.route({
        method,
        url: '/v1/x402/invoices/:token',
        config: limited,
        schema: {
          tags,
          summary: 'Pay an invoice over HTTP (x402)',
          description:
            'Answers 402 with the price in the `PAYMENT-REQUIRED` header. Sign the transfer it asks for, put it in ' +
            '`PAYMENT-SIGNATURE`, and ask again: the payment settles and the receipt comes back.',
          params: linkParams,
        },
        handler: async (request, reply) => {
          const header = request.headers[X402_HEADERS.signature];
          return answer(
            reply,
            await x402.handle(request.params.token, Array.isArray(header) ? header[0] : header),
          );
        },
      });
    }

    app.post(
      '/v1/pay/:token/demo-wallet',
      {
        config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
        schema: {
          tags,
          summary: 'Demo network: let a program pay this invoice over x402',
          params: linkParams,
        },
      },
      async (request) => x402.payWithDemoWallet(request.params.token),
    );

    app.post(
      '/v1/demo/payment',
      {
        config: { rateLimit: { max: 6, timeWindow: '1 minute' } },
        schema: { tags, summary: 'Demo network: run one cross-border payment and return every step' },
      },
      async () => demo.watch(),
    );

    // ------------------------------------------------------------------ the public record

    app.get(
      '/v1/record',
      {
        schema: {
          tags,
          summary: 'The record of everything that happened, without names of people or payees',
          querystring: pagination.extend({ type: z.string().max(40).optional() }),
        },
      },
      async ({ query: { type, ...page } }) => history.recentPublic(page, type),
    );

    app.get(
      '/v1/record/anchors',
      {
        schema: {
          tags,
          summary: 'Fingerprints of the record on the chain',
          querystring: z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) }),
        },
      },
      async (request) => history.anchors(request.query.limit),
    );

    app.get(
      '/v1/record/verify',
      {
        config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
        schema: { tags, summary: 'Work through the whole record and compare it with the chain' },
      },
      async () => history.verifyAll(),
    );

    app.get(
      '/v1/record/:id/proof',
      {
        config: limited,
        schema: { tags, summary: 'Proof that one entry is in the anchored record', params: idParams },
      },
      async (request) => history.proof(request.params.id),
    );

    // ------------------------------------------------------------------ for wallets

    app.get(
      '/v1/clear-signing/:account',
      {
        schema: {
          tags,
          summary: 'ERC-7730 file: lets a wallet show in plain words what an order of this account does',
          params: z.object({ account: address }),
        },
      },
      async (request) => {
        const { account } = request.params;
        if (!(await chain.read<boolean>('factory', 'isAccount', [account]))) throw notFound('Account');
        return accountDescriptor(chain.info.chainId, account, config.publicUrl);
      },
    );
  };
