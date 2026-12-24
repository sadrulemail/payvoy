import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf } from '../plugins/auth.js';
import type { Services } from '../services/index.js';
import {
  address,
  approvalProof,
  bps,
  clearable,
  currency,
  day,
  defined,
  download,
  exchange,
  humanRole,
  idParams,
  keyInput,
  ledgerKind,
  micro,
  microOrZero,
  optionalText,
  orderStatus,
  pagination,
  password,
  secured,
  text,
  webAddress,
} from './schemas.js';

/** The account itself: balances and statements, orders and approvals, and who may do what. */
export const accountRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    const { demo, fx, home, ledger, orders, organizations, signers, team, users } = services;
    const read = { onRequest: [app.authenticate], config: { apiKeyScope: 'records:read' as const } };
    const people = { onRequest: [app.authenticate] };

    app.get(
      '/v1/home',
      {
        ...people,
        schema: { tags: ['Account'], summary: 'The start page of whoever is signed in', ...secured },
      },
      async (request) => home.get(actorOf(request)),
    );

    // ------------------------------------------------------------------ orders and approvals

    app.get(
      '/v1/orders',
      {
        ...read,
        schema: {
          tags: ['Approvals'],
          summary: 'Orders of this account, newest first',
          querystring: pagination.extend({
            status: orderStatus.or(z.literal('open')).optional(),
            group: z.enum(['money', 'escrow', 'paperwork', 'settings']).optional(),
          }),
          ...secured,
        },
      },
      async (request) => {
        const { limit, offset, ...filter } = request.query;
        return orders.list(actorOf(request), { limit, offset }, defined(filter));
      },
    );

    app.get(
      '/v1/orders/inbox',
      { ...people, schema: { tags: ['Approvals'], summary: 'Orders waiting for approval', ...secured } },
      async (request) => orders.inbox(actorOf(request)),
    );

    app.get(
      '/v1/orders/:id',
      {
        ...read,
        schema: {
          tags: ['Approvals'],
          summary: 'One order: exactly what gets signed, who approved, and what became of it',
          params: idParams,
          ...secured,
        },
      },
      async (request) => orders.get(actorOf(request), request.params.id),
    );

    app.post(
      '/v1/orders/:id/approve',
      {
        ...people,
        schema: {
          tags: ['Approvals'],
          summary: 'Approve an order with your key',
          description:
            'A passkey or wallet signs the order hash in the browser. With `hosted`, the key Payvoy keeps for this ' +
            'person signs. The last approval needed sends the order.',
          params: idParams,
          body: approvalProof,
          ...secured,
        },
      },
      async (request) => orders.approve(actorOf(request), request.params.id, request.body),
    );

    app.post(
      '/v1/orders/approve',
      {
        ...people,
        schema: {
          tags: ['Approvals'],
          summary: 'Approve several orders with a key kept by Payvoy',
          body: z.strictObject({ ids: z.array(z.uuid()).min(1).max(50) }),
          ...secured,
        },
      },
      async (request) => orders.approveMany(actorOf(request), request.body.ids),
    );

    app.post(
      '/v1/orders/:id/reject',
      {
        ...people,
        schema: {
          tags: ['Approvals'],
          summary: 'Turn an order down',
          params: idParams,
          body: z.strictObject({ reason: text(300, 2) }),
          ...secured,
        },
      },
      async (request) => orders.reject(actorOf(request), request.params.id, request.body.reason),
    );

    app.post(
      '/v1/orders/:id/cancel',
      {
        ...people,
        schema: {
          tags: ['Approvals'],
          summary: 'Take an order back',
          description:
            'An order nobody approved yet disappears at once. An approved one could still be sent by anyone who has ' +
            'the signatures, so it takes a second order, `stop`, that kills it on the chain.',
          params: idParams,
          ...secured,
        },
      },
      async (request) => orders.cancel(actorOf(request), request.params.id),
    );

    // ------------------------------------------------------------------ balances, statements, receipts

    app.get(
      '/v1/balances',
      {
        ...read,
        schema: { tags: ['Account'], summary: 'What the account holds, read from the chain', ...secured },
      },
      async (request) => ledger.balances(actorOf(request)),
    );

    const entryFilter = z.object({
      currency: currency.optional(),
      kind: ledgerKind.optional(),
      from: day.optional(),
      to: day.optional(),
      search: z.string().max(100).optional(),
    });
    app.get(
      '/v1/entries',
      {
        ...read,
        schema: {
          tags: ['Account'],
          summary: 'Every movement of money, newest first',
          querystring: pagination.extend(entryFilter.shape),
          ...secured,
        },
      },
      async (request) => {
        const { limit, offset, ...filter } = request.query;
        return ledger.entries(actorOf(request), { limit, offset }, defined(filter));
      },
    );

    app.get(
      '/v1/entries.csv',
      {
        ...read,
        schema: {
          tags: ['Account'],
          summary: 'The movements as a spreadsheet',
          querystring: entryFilter,
          ...secured,
        },
      },
      async (request, reply) => {
        const file = await ledger.csv(actorOf(request), defined(request.query));
        return reply
          .type('text/csv; charset=utf-8')
          .header('content-disposition', download(file))
          .send(file.content);
      },
    );

    const period = z.object({ currency, from: day, to: day });
    app.get(
      '/v1/statement',
      {
        ...read,
        schema: {
          tags: ['Account'],
          summary: 'A statement for one currency, compared with the balance on the chain',
          querystring: period,
          ...secured,
        },
      },
      async (request) => ledger.statement(actorOf(request), request.query),
    );

    app.get(
      '/v1/statement.camt053',
      {
        ...read,
        schema: {
          tags: ['Account'],
          summary: 'The statement as an ISO 20022 camt.053 file, for accounting systems',
          querystring: period,
          ...secured,
        },
      },
      async (request, reply) => {
        const file = await ledger.camt053(actorOf(request), request.query);
        return reply.type('application/xml').header('content-disposition', download(file)).send(file.content);
      },
    );

    app.get(
      '/v1/receipts',
      {
        ...read,
        schema: {
          tags: ['Account'],
          summary: 'Receipts for money in and out',
          querystring: pagination.extend({ direction: z.enum(['in', 'out']).optional() }),
          ...secured,
        },
      },
      async (request) => {
        const { direction, ...page } = request.query;
        return ledger.receipts(actorOf(request), page, direction);
      },
    );

    // ------------------------------------------------------------------ converting

    app.post(
      '/v1/conversions',
      {
        ...people,
        schema: {
          tags: ['Conversion'],
          summary: 'Convert part of a balance into another currency',
          description:
            'Name exactly one amount. With `buyAmount`, at least that much arrives, and a little more than the best offer is given, in case the rate moves.',
          body: exchange.safeExtend({ note: optionalText(300) }),
          ...secured,
        },
      },
      async (request, reply) =>
        reply.status(201).send(await ledger.convert(actorOf(request), defined(request.body))),
    );

    app.get(
      '/v1/conversions',
      {
        ...read,
        schema: { tags: ['Conversion'], summary: 'Conversions so far, with the rate paid', ...secured },
      },
      async (request) => {
        const actor = actorOf(request);
        return fx.trades(
          actor.orgKind === 'maker' ? { makerOrgId: actor.orgId } : { orgId: actor.orgId },
          100,
        );
      },
    );

    app.put(
      '/v1/conversion-rules/:currency',
      {
        ...people,
        schema: {
          tags: ['Conversion'],
          summary: 'A standing rule: convert whatever arrives in this currency',
          params: z.object({ currency }),
          body: z.strictObject({
            into: currency.nullable(),
            keep: microOrZero.default(0),
            maxSpreadBps: bps.default(100),
          }),
          ...secured,
        },
      },
      async (request) =>
        ledger.setRule(actorOf(request), { currency: request.params.currency, ...request.body }),
    );

    app.post(
      '/v1/balances/demo-money',
      {
        ...people,
        config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
        schema: {
          tags: ['Account'],
          summary: 'Demo network: add play money',
          body: z.strictObject({ currency, amount: z.number().positive().max(5_000_000) }),
          ...secured,
        },
      },
      async (request) => {
        const actor = actorOf(request);
        if (actor.orgKind !== 'maker') return demo.topUp(actor, request.body.currency, request.body.amount);
        await fx.topUpDesk(actor, request.body.currency, request.body.amount);
        return fx.desk(actor);
      },
    );

    // ------------------------------------------------------------------ people, keys and rules

    app.get(
      '/v1/account',
      {
        ...people,
        schema: { tags: ['Settings'], summary: 'Company details, people, keys and rules', ...secured },
      },
      async (request) => team.overview(actorOf(request)),
    );

    app.patch(
      '/v1/account',
      {
        ...people,
        schema: {
          tags: ['Settings'],
          summary: 'Change the company details that go on invoices',
          description: 'A field that is left out stays as it is; one that is sent empty is cleared.',
          body: z.strictObject({
            city: clearable(80),
            addressLine: clearable(200),
            website: webAddress.nullable().optional(),
            email: z.email().max(200).nullable().optional(),
            registrationNo: clearable(40),
            taxId: clearable(40),
            currency: currency.optional(),
          }),
          ...secured,
        },
      },
      async (request) => organizations.updateProfile(actorOf(request), defined(request.body)),
    );

    app.get(
      '/v1/account/passkey-options',
      {
        ...people,
        schema: { tags: ['Settings'], summary: 'What the browser needs to make a passkey', ...secured },
      },
      async (request) => {
        const actor = actorOf(request);
        return signers.passkeyOptions(actor, (await users.get(actor.userId)).email);
      },
    );

    app.get(
      '/v1/account/wallet-statement',
      {
        ...people,
        schema: { tags: ['Settings'], summary: 'The sentence a wallet signs to be registered', ...secured },
      },
      async (request) => ({ statement: signers.walletStatement(actorOf(request)) }),
    );

    app.post(
      '/v1/account/open',
      {
        ...people,
        schema: {
          tags: ['Settings'],
          summary: 'Open the account with your own key',
          body: keyInput,
          ...secured,
        },
      },
      async (request) => team.openAccount(actorOf(request), request.body),
    );

    app.put(
      '/v1/account/key',
      {
        ...people,
        schema: {
          tags: ['Settings'],
          summary: 'Replace your key, once administrators approved',
          body: keyInput,
          ...secured,
        },
      },
      async (request) => team.changeKey(actorOf(request), request.body),
    );

    app.post(
      '/v1/account/people',
      {
        ...people,
        schema: {
          tags: ['Settings'],
          summary: 'Add a colleague',
          description:
            'Administrators and approvers also get a key, which works once the order for it is approved.',
          body: z.strictObject({
            name: text(120, 2),
            email: z.email().max(200),
            role: humanRole,
            title: optionalText(80),
            password,
          }),
          ...secured,
        },
      },
      async (request, reply) => reply.status(201).send(await team.addMember(actorOf(request), request.body)),
    );

    app.patch(
      '/v1/account/people/:id',
      {
        ...people,
        schema: {
          tags: ['Settings'],
          summary: 'Change a colleague’s role, or stop their access',
          params: idParams,
          body: z.strictObject({
            role: humanRole.optional(),
            active: z.boolean().optional(),
            password: password.optional(),
            resetTwoStep: z.boolean().optional(),
          }),
          ...secured,
        },
      },
      async (request) => team.updateMember(actorOf(request), request.params.id, defined(request.body)),
    );

    app.put(
      '/v1/account/policy',
      {
        ...people,
        schema: {
          tags: ['Settings'],
          summary: 'Propose new approval rules',
          body: z.strictObject({
            adminApprovals: z.number().int().min(1).max(20),
            newPayeeApprovals: z.number().int().min(0).max(20),
            payeeDelay: z.number().int().min(0).max(7_776_000).describe('Seconds'),
            tiers: z
              .array(z.strictObject({ upTo: micro.nullable(), approvals: z.number().int().min(1).max(20) }))
              .min(1)
              .max(5),
          }),
          ...secured,
        },
      },
      async (request) => team.proposePolicy(actorOf(request), request.body),
    );

    app.put(
      '/v1/account/guardian',
      {
        ...people,
        schema: {
          tags: ['Settings'],
          summary: 'Name a recovery contact, who can bring in a new key after a waiting time',
          body: z.strictObject({
            address: address.nullable(),
            delayDays: z.number().int().min(1).max(90).default(7),
          }),
          ...secured,
        },
      },
      async (request) => team.proposeGuardian(actorOf(request), request.body.address, request.body.delayDays),
    );

    app.post(
      '/v1/account/freeze',
      {
        ...people,
        schema: {
          tags: ['Settings'],
          summary: 'Stop all money at once, or let it move again',
          body: z.strictObject({ frozen: z.boolean() }),
          ...secured,
        },
      },
      async (request) => team.setFrozen(actorOf(request), request.body.frozen),
    );

    app.post(
      '/v1/account/stop-recovery',
      { ...people, schema: { tags: ['Settings'], summary: 'Stop a recovery nobody asked for', ...secured } },
      async (request) => team.stopRecovery(actorOf(request)),
    );

    app.get(
      '/v1/directory',
      {
        ...people,
        schema: {
          tags: ['Account'],
          summary: 'Find a business partner on Payvoy by name',
          querystring: z.object({ query: z.string().max(100) }),
          ...secured,
        },
      },
      async (request) => organizations.search(actorOf(request), request.query.query),
    );
  };
