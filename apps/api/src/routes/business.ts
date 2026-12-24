import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf } from '../plugins/auth.js';
import type { Services } from '../services/index.js';
import {
  bps,
  currency,
  day,
  decision,
  defined,
  download,
  files,
  idParams,
  invoiceStatus,
  micro,
  microOrZero,
  optionalText,
  pagination,
  party,
  secured,
  taxTreatment,
  text,
} from './schemas.js';

const invoice = z
  .strictObject({
    customerOrgId: z.uuid().nullish().describe('A Payvoy customer: the invoice shows up in their bills'),
    customer: party.optional().describe('Anyone else: send them the link'),
    number: optionalText(40),
    currency,
    issuedOn: day.nullish(),
    dueOn: day,
    lines: z
      .array(
        z.strictObject({
          description: text(300),
          quantity: z.number().positive().max(1_000_000),
          unitPrice: microOrZero,
          taxRate: z.number().min(0).max(100),
        }),
      )
      .min(1)
      .max(100),
    taxTreatment: taxTreatment.optional(),
    reference: optionalText(80),
    notes: optionalText(1_000),
    discount: z.strictObject({ percent: z.number().positive().max(50), until: day }).nullish(),
  })
  .refine((body) => !!body.customerOrgId !== !!body.customer, {
    path: ['customer'],
    error: 'name the customer with either customerOrgId or customer',
  });

/** Money coming in, and money held in the middle: invoices and escrow. */
export const businessRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    const { escrow, invoices, organizations } = services;
    const read = { onRequest: [app.authenticate], config: { apiKeyScope: 'records:read' as const } };
    const write = { onRequest: [app.authenticate], config: { apiKeyScope: 'invoices:write' as const } };
    const people = { onRequest: [app.authenticate] };

    // ------------------------------------------------------------------ invoices

    app.get(
      '/v1/invoices',
      {
        ...read,
        schema: {
          tags: ['Invoices'],
          summary: 'Invoices you issued, newest first',
          querystring: pagination.extend({ status: invoiceStatus.or(z.literal('unpaid')).optional() }),
          ...secured,
        },
      },
      async (request) => {
        const { status, ...page } = request.query;
        return invoices.list(actorOf(request), page, status ? { status } : {});
      },
    );

    app.post(
      '/v1/invoices/preview',
      {
        ...write,
        schema: {
          tags: ['Invoices'],
          summary: 'Totals and number, without issuing',
          body: invoice,
          ...secured,
        },
      },
      async (request) => invoices.preview(actorOf(request), defined(request.body)),
    );

    app.post(
      '/v1/invoices',
      {
        ...write,
        schema: {
          tags: ['Invoices'],
          summary: 'Issue an invoice and register it on the chain',
          description:
            'The document stays between you and your customer. The chain gets its fingerprint, the amount and the ' +
            'terms, and an address of its own that anyone can pay to.',
          body: invoice,
          ...secured,
        },
      },
      async (request, reply) =>
        reply.status(201).send(await invoices.create(actorOf(request), defined(request.body))),
    );

    app.get(
      '/v1/invoices/:id',
      {
        ...read,
        schema: {
          tags: ['Invoices'],
          summary: 'One invoice with its payments',
          params: idParams,
          ...secured,
        },
      },
      async (request) => invoices.get(actorOf(request), request.params.id),
    );

    app.post(
      '/v1/invoices/:id/cancel',
      {
        ...write,
        schema: { tags: ['Invoices'], summary: 'Cancel an open invoice', params: idParams, ...secured },
      },
      async (request) => invoices.cancel(actorOf(request), request.params.id),
    );

    app.get(
      '/v1/invoices/:id/e-invoice',
      {
        ...read,
        schema: {
          tags: ['Invoices'],
          summary: 'The invoice as an EN 16931 e-invoice (UBL 2.1, Peppol BIS)',
          params: idParams,
          ...secured,
        },
      },
      async (request, reply) => {
        const file = await invoices.ubl(actorOf(request), request.params.id);
        return reply.type('application/xml').header('content-disposition', download(file)).send(file.content);
      },
    );

    app.post(
      '/v1/invoices/:id/extract',
      {
        ...people,
        schema: {
          tags: ['Invoices'],
          summary: 'Show some fields of an invoice and prove them, keep the others to yourself',
          params: idParams,
          body: z.strictObject({ fields: z.array(z.string().max(40)).min(1).max(20) }),
          ...secured,
        },
      },
      async (request) => invoices.disclose(actorOf(request), request.params.id, request.body.fields),
    );

    // ------------------------------------------------------------------ escrow

    app.get(
      '/v1/escrow/arbiters',
      { ...people, schema: { tags: ['Escrow'], summary: 'Arbiters to choose from', ...secured } },
      async () => organizations.arbiters(),
    );

    app.get(
      '/v1/escrow/deals',
      { ...people, schema: { tags: ['Escrow'], summary: 'Deals you are part of', ...secured } },
      async (request) => escrow.list(actorOf(request)),
    );

    app.post(
      '/v1/escrow/deals',
      {
        ...people,
        schema: {
          tags: ['Escrow'],
          summary: 'Propose a deal with milestones',
          body: z.strictObject({
            role: z.enum(['buyer', 'seller']),
            partnerOrgId: z.uuid(),
            arbiterOrgId: z.uuid(),
            inspectorOrgId: z.uuid().nullish(),
            title: text(120, 3),
            scope: text(4_000, 3),
            currency,
            arbiterFeeBps: bps.max(1_000).default(200),
            fallbackSellerBps: bps.default(5_000),
            reviewDays: z.number().int().min(1).max(90).default(5),
            arbiterDays: z.number().int().min(1).max(90).default(14),
            acceptDays: z.number().int().min(1).max(90).default(14),
            milestones: z
              .array(
                z.strictObject({
                  title: text(120, 2),
                  details: optionalText(1_000),
                  amount: micro,
                  dueOn: day,
                }),
              )
              .min(1)
              .max(24),
          }),
          ...secured,
        },
      },
      async (request, reply) => reply.status(201).send(await escrow.propose(actorOf(request), request.body)),
    );

    app.get(
      '/v1/escrow/deals/:id',
      {
        ...people,
        schema: {
          tags: ['Escrow'],
          summary: 'One deal: terms, milestones, papers, decisions',
          params: idParams,
          ...secured,
        },
      },
      async (request) => escrow.get(actorOf(request), request.params.id),
    );

    app.post(
      '/v1/escrow/deals/:id/fund',
      {
        ...people,
        schema: {
          tags: ['Escrow'],
          summary: 'Deposit the money for one or more milestones',
          params: idParams,
          body: z.strictObject({
            first: z.number().int().min(0).max(23),
            count: z.number().int().min(1).max(24).default(1),
          }),
          ...secured,
        },
      },
      async (request) =>
        escrow.fund(actorOf(request), request.params.id, request.body.first, request.body.count),
    );

    // Files come as base64 inside the request, so these two take more than the others. nginx.conf has the same limit.
    const large = { bodyLimit: 22 * 1024 * 1024, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };

    app.post(
      '/v1/escrow/deals/:id/decide',
      {
        ...people,
        ...large,
        schema: {
          tags: ['Escrow'],
          summary: 'Hand in work, approve it, ask for changes, open or decide a dispute, …',
          description: 'What is possible at the moment stands in `milestones[].choices` of the deal.',
          params: idParams,
          body: z.strictObject({
            decision,
            milestone: z.number().int().min(0).max(23).optional(),
            sellerBps: bps.optional(),
            dueOn: day.optional(),
            text: optionalText(4_000),
            files,
          }),
          ...secured,
        },
      },
      async (request) => escrow.decide(actorOf(request), request.params.id, defined(request.body)),
    );

    app.post(
      '/v1/escrow/deals/:id/statements',
      {
        ...people,
        ...large,
        schema: {
          tags: ['Escrow'],
          summary: 'Tell the arbiter your side of a dispute',
          params: idParams,
          body: z.strictObject({ milestone: z.number().int().min(0).max(23), text: text(4_000, 3), files }),
          ...secured,
        },
      },
      async (request) => escrow.addStatement(actorOf(request), request.params.id, defined(request.body)),
    );

    app.get(
      '/v1/escrow/deals/:id/files/:fileId',
      {
        ...people,
        schema: {
          tags: ['Escrow'],
          summary: 'Download a file handed in with a milestone',
          params: z.object({ id: z.uuid(), fileId: z.uuid() }),
          ...secured,
        },
      },
      async (request, reply) => {
        const file = await escrow.readFile(actorOf(request), request.params.id, request.params.fileId);
        // Always a download, never shown: a file from the other side must not run in this site's name.
        return reply
          .type('application/octet-stream')
          .header('content-disposition', download(file))
          .header('x-content-type-options', 'nosniff')
          .send(file.content);
      },
    );
  };
