import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf } from '../plugins/auth.js';
import type { Services } from '../services/index.js';
import {
  billStatus,
  country,
  currency,
  day,
  defined,
  idParams,
  micro,
  microOrZero,
  month,
  optionalEmail,
  optionalText,
  secured,
  text,
  typedAddress,
} from './schemas.js';

const payment = z.strictObject({
  payeeId: z.uuid().optional(),
  billId: z.uuid().optional(),
  to: z.strictObject({ address: typedAddress, name: text(140, 2) }).optional(),
  amount: micro.optional(),
  currency: currency.optional(),
  funding: currency
    .optional()
    .describe('The balance to pay from. Another currency than the payment is converted.'),
  note: optionalText(300).describe('For colleagues only'),
  remittance: optionalText(140).describe('Text the recipient sees'),
  executeOn: day.nullish(),
});

const payee = z.strictObject({
  name: text(140, 2),
  isPerson: z.boolean().optional(),
  country: country.nullish(),
  email: optionalEmail,
  currency: currency.nullish(),
  address: typedAddress.optional(),
  orgId: z.uuid().optional(),
});

const deduction = z
  .strictObject({ label: text(60), percent: z.number().min(0).max(100).nullable(), amount: micro.nullable() })
  .refine(
    (rule) => (rule.percent === null) !== (rule.amount === null),
    'give either a percentage or an amount',
  );

/** Money going out: the address book, single payments, bills, batches and payroll. */
export const paymentRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    const { payees, payments, runs } = services;
    const read = { onRequest: [app.authenticate], config: { apiKeyScope: 'records:read' as const } };
    const draft = { onRequest: [app.authenticate], config: { apiKeyScope: 'payments:draft' as const } };
    const people = { onRequest: [app.authenticate] };

    // ------------------------------------------------------------------ address book

    app.get(
      '/v1/payees',
      { ...read, schema: { tags: ['Payees'], summary: 'The address book', ...secured } },
      async (request) => payees.list(actorOf(request)),
    );

    app.post(
      '/v1/payees/check',
      {
        ...draft,
        schema: {
          tags: ['Payees'],
          summary: 'What is known about an address before any money goes there',
          description:
            'Looks for typing errors, addresses that resemble one you already use, blocked addresses, contracts that ' +
            'cannot pay out, and whether the name matches a Payvoy customer.',
          body: z.strictObject({ address: z.string().trim().max(80), name: optionalText(140) }),
          ...secured,
        },
      },
      async (request) => payees.check(actorOf(request).orgId, request.body),
    );

    app.post(
      '/v1/payees',
      {
        ...draft,
        schema: {
          tags: ['Payees'],
          summary: 'Add payees to the address book, all in one approval',
          body: z.strictObject({ payees: z.array(payee).min(1).max(100) }),
          ...secured,
        },
      },
      async (request, reply) =>
        reply.status(201).send(await payees.addMany(actorOf(request), request.body.payees.map(defined))),
    );

    app.get(
      '/v1/payees/:id',
      {
        ...read,
        schema: { tags: ['Payees'], summary: 'One payee with their history', params: idParams, ...secured },
      },
      async (request) => payees.get(actorOf(request), request.params.id),
    );

    app.patch(
      '/v1/payees/:id',
      {
        ...people,
        schema: {
          tags: ['Payees'],
          summary: 'Correct the details of a payee. The address cannot change: add a new payee for that.',
          params: idParams,
          body: z.strictObject({
            name: text(140, 2).optional(),
            email: z.email().max(200).nullable().optional(),
            country: country.optional(),
            currency: currency.optional(),
          }),
          ...secured,
        },
      },
      async (request) => payees.update(actorOf(request), request.params.id, defined(request.body)),
    );

    app.delete(
      '/v1/payees/:id',
      {
        ...people,
        schema: {
          tags: ['Payees'],
          summary: 'Take a payee out of the address book',
          params: idParams,
          ...secured,
        },
      },
      async (request) => payees.remove(actorOf(request), request.params.id),
    );

    app.post(
      '/v1/payees/:id/confirm',
      {
        ...people,
        schema: {
          tags: ['Payees'],
          summary: 'Ask the administrators again to confirm an address',
          params: idParams,
          ...secured,
        },
      },
      async (request, reply) =>
        reply.status(201).send(await payees.askAgain(actorOf(request), request.params.id)),
    );

    // ------------------------------------------------------------------ payments

    app.post(
      '/v1/payments/preview',
      {
        ...draft,
        schema: {
          tags: ['Payments'],
          summary: 'What a payment will cost, who has to approve it, and what looks odd about it',
          body: payment,
          ...secured,
        },
      },
      async (request) => payments.preview(actorOf(request), defined(request.body)),
    );

    app.post(
      '/v1/payments',
      {
        ...draft,
        schema: {
          tags: ['Payments'],
          summary: 'Prepare a payment for approval',
          description:
            'Say who gets it with `payeeId`, `billId` or `to`. Nothing moves before the approvals your rules ask for.',
          body: payment,
          ...secured,
        },
      },
      async (request, reply) =>
        reply.status(201).send(await payments.create(actorOf(request), defined(request.body))),
    );

    app.post(
      '/v1/withdrawals',
      {
        ...people,
        schema: {
          tags: ['Payments'],
          summary: 'Take money out without using any Payvoy contract',
          description:
            'The way out: it needs the most approvals your rules know, and works even if Payvoy’s contracts are paused.',
          body: z.strictObject({
            address: typedAddress,
            name: text(140, 2),
            currency,
            amount: micro,
            note: optionalText(300),
          }),
          ...secured,
        },
      },
      async (request, reply) =>
        reply.status(201).send(await payments.withdraw(actorOf(request), request.body)),
    );

    // ------------------------------------------------------------------ bills

    app.get(
      '/v1/bills',
      {
        ...read,
        schema: {
          tags: ['Bills'],
          summary: 'Bills to pay',
          querystring: z.object({ status: billStatus.or(z.literal('unpaid')).optional() }),
          ...secured,
        },
      },
      async (request) => payments.bills(actorOf(request), defined(request.query)),
    );

    app.get(
      '/v1/bills/:id',
      {
        ...read,
        schema: { tags: ['Bills'], summary: 'One bill with its document', params: idParams, ...secured },
      },
      async (request) => payments.bill(actorOf(request), request.params.id),
    );

    app.post(
      '/v1/bills',
      {
        ...draft,
        schema: {
          tags: ['Bills'],
          summary: 'Enter a bill by hand',
          body: z.strictObject({
            supplierName: text(140, 2),
            supplierCountry: country.nullish(),
            address: typedAddress.nullish(),
            payeeId: z.uuid().nullish(),
            number: text(60),
            currency,
            amount: micro,
            issuedOn: day,
            dueOn: day,
          }),
          ...secured,
        },
      },
      async (request, reply) =>
        reply.status(201).send(await payments.addBill(actorOf(request), request.body)),
    );

    app.post(
      '/v1/bills/from-link',
      {
        ...draft,
        schema: {
          tags: ['Bills'],
          summary: 'Take over an invoice from its payment link',
          body: z.strictObject({ token: text(60, 10) }),
          ...secured,
        },
      },
      async (request) => payments.billFromLink(actorOf(request), request.body.token),
    );

    const file = z.strictObject({ content: z.string().min(10).max(900_000) });
    app.post(
      '/v1/bills/read-file',
      {
        ...draft,
        schema: {
          tags: ['Bills'],
          summary:
            'Read an e-invoice (UBL), a payment file (pain.001) or a spreadsheet, without saving anything',
          body: file,
          ...secured,
        },
      },
      async (request) => payments.readFile(actorOf(request), request.body.content),
    );

    app.post(
      '/v1/bills/import',
      {
        ...draft,
        schema: { tags: ['Bills'], summary: 'Read such a file and save its bills', body: file, ...secured },
      },
      async (request, reply) =>
        reply.status(201).send(await payments.importFile(actorOf(request), request.body.content)),
    );

    app.post(
      '/v1/bills/pay',
      {
        ...draft,
        schema: {
          tags: ['Bills'],
          summary: 'Pay several bills in one approval',
          body: z.strictObject({
            billIds: z.array(z.uuid()).min(1).max(200),
            funding: currency.optional(),
            useBalances: z.boolean().optional(),
            executeOn: day.nullish(),
          }),
          ...secured,
        },
      },
      async (request, reply) =>
        reply.status(201).send(await payments.payBills(actorOf(request), defined(request.body))),
    );

    app.patch(
      '/v1/bills/:id',
      {
        ...people,
        schema: {
          tags: ['Bills'],
          summary: 'Say who a bill is from, or put it aside',
          params: idParams,
          body: z
            .strictObject({ payeeId: z.uuid().optional(), dismissed: z.boolean().optional() })
            .refine(
              (body) => (body.payeeId === undefined) !== (body.dismissed === undefined),
              'change one thing at a time',
            ),
          ...secured,
        },
      },
      async (request) => {
        const { payeeId, dismissed } = request.body;
        const actor = actorOf(request);
        return payeeId
          ? payments.linkBill(actor, request.params.id, payeeId)
          : payments.dismissBill(actor, request.params.id, dismissed === true);
      },
    );

    // ------------------------------------------------------------------ people on the payroll

    app.get(
      '/v1/people',
      { ...people, schema: { tags: ['Payroll'], summary: 'Employees and contractors', ...secured } },
      async (request) => runs.people(actorOf(request)),
    );

    app.post(
      '/v1/people',
      {
        ...people,
        schema: {
          tags: ['Payroll'],
          summary: 'Put people on the payroll; their accounts go into the address book',
          body: z.strictObject({
            people: z
              .array(
                payee.extend({
                  contract: z.enum(['employee', 'contractor']),
                  title: text(80, 2),
                  basePay: micro,
                  deductions: z.array(deduction).max(8).optional(),
                  startedOn: day,
                }),
              )
              .min(1)
              .max(100),
          }),
          ...secured,
        },
      },
      async (request, reply) =>
        reply.status(201).send(await runs.addPeople(actorOf(request), request.body.people.map(defined))),
    );

    app.patch(
      '/v1/people/:id',
      {
        ...people,
        schema: {
          tags: ['Payroll'],
          summary: 'Change somebody’s pay, or end their contract',
          params: idParams,
          body: z.strictObject({
            title: text(80, 2).optional(),
            basePay: micro.optional(),
            deductions: z.array(deduction).max(8).optional(),
            endedOn: day.nullable().optional(),
          }),
          ...secured,
        },
      },
      async (request) => runs.updatePerson(actorOf(request), request.params.id, defined(request.body)),
    );

    app.get(
      '/v1/my-pay',
      {
        ...people,
        schema: { tags: ['Payroll'], summary: 'Your own pay, with payslips and proofs', ...secured },
      },
      async (request) => runs.myPay(actorOf(request)),
    );

    // ------------------------------------------------------------------ pay runs

    app.get(
      '/v1/runs',
      {
        ...people,
        schema: {
          tags: ['Payroll'],
          summary: 'Pay runs, newest first',
          querystring: z.object({ kind: z.enum(['payroll', 'batch']).optional() }),
          ...secured,
        },
      },
      async (request) => runs.list(actorOf(request), request.query.kind),
    );

    app.post(
      '/v1/runs/payroll',
      {
        ...people,
        schema: {
          tags: ['Payroll'],
          summary: 'Start the payroll of a month',
          body: z.strictObject({
            period: month,
            payOn: day.nullish(),
            funding: currency.optional(),
            useBalances: z.boolean().optional(),
          }),
          ...secured,
        },
      },
      async (request, reply) =>
        reply.status(201).send(await runs.createPayroll(actorOf(request), defined(request.body))),
    );

    app.post(
      '/v1/runs/read-file',
      {
        ...people,
        schema: {
          tags: ['Payroll'],
          summary: 'Read a spreadsheet with name, address, amount and currency, and check every line',
          description: 'A column `reference` becomes the message to the payee. Nothing is saved.',
          body: file,
          ...secured,
        },
      },
      async (request) => runs.readBatch(actorOf(request), request.body.content),
    );

    app.post(
      '/v1/runs/batch',
      {
        ...draft,
        schema: {
          tags: ['Payroll'],
          summary: 'Pay many people or companies in one approval',
          body: z.strictObject({
            title: text(120, 2),
            funding: currency,
            useBalances: z.boolean().default(true),
            payOn: day.nullish().transform((value) => value ?? null),
            lines: z
              .array(
                z.strictObject({
                  payeeId: z.uuid().nullish(),
                  name: text(140, 2),
                  address: typedAddress,
                  currency,
                  amount: micro,
                  reference: optionalText(140),
                  // Lines can be sent back the way `read-file` returned them, unless one has an error.
                  warnings: z.unknown().optional(),
                  error: z.null({ error: 'Correct this line first.' }).optional(),
                }),
              )
              .min(1)
              .max(500),
          }),
          ...secured,
        },
      },
      async (request, reply) => {
        const actor = actorOf(request);
        const id = await runs.createBatch(actor, request.body as never);
        return reply.status(201).send(await runs.get(actor, id));
      },
    );

    app.get(
      '/v1/runs/:id',
      {
        ...people,
        schema: { tags: ['Payroll'], summary: 'One pay run with every line', params: idParams, ...secured },
      },
      async (request) => runs.get(actorOf(request), request.params.id),
    );

    app.patch(
      '/v1/runs/:id',
      {
        ...people,
        schema: {
          tags: ['Payroll'],
          summary: 'Change a run that was not submitted yet',
          params: idParams,
          body: z.strictObject({
            title: text(120, 2).optional(),
            funding: currency.optional(),
            useBalances: z.boolean().optional(),
            payOn: day.nullable().optional(),
          }),
          ...secured,
        },
      },
      async (request) => runs.updateDraft(actorOf(request), request.params.id, defined(request.body)),
    );

    const lineParams = z.object({ id: z.uuid(), lineId: z.uuid() });
    app.put(
      '/v1/runs/:id/lines/:lineId/extras',
      {
        ...people,
        schema: {
          tags: ['Payroll'],
          summary: 'Bonuses and other additions for one person',
          params: lineParams,
          body: z.strictObject({
            extras: z.array(z.strictObject({ label: text(60), amount: microOrZero })).max(8),
          }),
          ...secured,
        },
      },
      async (request) =>
        runs.setExtras(actorOf(request), request.params.id, request.params.lineId, request.body.extras),
    );

    app.delete(
      '/v1/runs/:id/lines/:lineId',
      {
        ...people,
        schema: { tags: ['Payroll'], summary: 'Leave somebody out of a run', params: lineParams, ...secured },
      },
      async (request) => runs.removeLine(actorOf(request), request.params.id, request.params.lineId),
    );

    const step = (
      path: string,
      summary: string,
      act: (actor: ReturnType<typeof actorOf>, id: string) => Promise<unknown>,
    ) =>
      app.post(
        `/v1/runs/:id/${path}`,
        { ...people, schema: { tags: ['Payroll'], summary, params: idParams, ...secured } },
        async (request) => (await act(actorOf(request), request.params.id)) ?? { done: true },
      );
    step('submit', 'Send a run for approval', (actor, id) => runs.submit(actor, id));
    step('discard', 'Throw a draft away', (actor, id) => runs.discard(actor, id));
    step('retry', 'Try the lines again that could not be paid', (actor, id) => runs.retry(actor, id));
    step('repeat-unpaid', 'Start a new run with the lines that were never paid', (actor, id) =>
      runs.copyUnpaid(actor, id),
    );
    step('stop', 'Stop the rest of a run that is being paid', (actor, id) => runs.stop(actor, id));
  };
