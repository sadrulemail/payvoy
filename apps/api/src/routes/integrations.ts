import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf } from '../plugins/auth.js';
import type { Services } from '../services/index.js';
import { requireOperator } from '../services/organizations.js';
import {
  address,
  apiScope,
  bps,
  country,
  currency,
  day,
  defined,
  download,
  idParams,
  micro,
  optionalText,
  pagination,
  password,
  secured,
  text,
  webAddress,
  webhookEvent,
} from './schemas.js';

/** Agents, API keys and webhooks for customers; the tools of the operator and the liquidity providers. */
export const integrationRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    const { agents, apiKeys, compliance, fx, keeper, organizations, signup, webhooks, history } = services;
    const people = { onRequest: [app.authenticate] };

    // ------------------------------------------------------------------ agents

    app.get(
      '/v1/agents',
      {
        ...people,
        schema: { tags: ['Agents'], summary: 'Agents and what is left of their limits', ...secured },
      },
      async (request) => agents.list(actorOf(request)),
    );

    app.post(
      '/v1/agents',
      {
        ...people,
        schema: {
          tags: ['Agents'],
          summary: 'Prepare an agent. Its API key is shown once; paying starts when administrators approved.',
          body: z.strictObject({
            name: text(60, 2),
            purpose: text(300, 3),
            currency,
            perPayment: micro,
            perPeriod: micro,
            periodDays: z.number().int().min(1).max(92),
            expiresOn: day,
          }),
          ...secured,
        },
      },
      async (request, reply) => reply.status(201).send(await agents.create(actorOf(request), request.body)),
    );

    app.get(
      '/v1/agents/:id',
      {
        ...people,
        schema: { tags: ['Agents'], summary: 'One agent with its payments', params: idParams, ...secured },
      },
      async (request) => agents.get(actorOf(request), request.params.id),
    );

    app.post(
      '/v1/agents/:id/end',
      {
        ...people,
        schema: { tags: ['Agents'], summary: 'Take an agent’s rights away', params: idParams, ...secured },
      },
      async (request) => agents.end(actorOf(request), request.params.id),
    );

    const asAgent = { onRequest: [app.authenticate], config: { apiKeyScope: 'agent:pay' as const } };
    app.get(
      '/v1/agent/mandate',
      {
        ...asAgent,
        schema: { tags: ['Agents'], summary: 'For the agent: its limits and what is left', ...secured },
      },
      async (request) => agents.mandate(actorOf(request)),
    );

    app.post(
      '/v1/agent/payments',
      {
        ...asAgent,
        config: { ...asAgent.config, repeatKey: 'required' },
        schema: {
          tags: ['Agents'],
          summary: 'For the agent: pay a known payee or a bill at once, within the mandate',
          body: z.strictObject({
            payeeId: z.uuid().optional(),
            billId: z.uuid().optional(),
            amount: micro.optional(),
            currency: currency.optional(),
            note: optionalText(300),
            remittance: optionalText(140),
          }),
          ...secured,
        },
      },
      async (request, reply) =>
        reply.status(201).send(await agents.pay(actorOf(request), defined(request.body))),
    );

    // ------------------------------------------------------------------ API keys and webhooks

    app.get(
      '/v1/api-keys',
      { ...people, schema: { tags: ['Integration'], summary: 'API keys, without the secrets', ...secured } },
      async (request) => apiKeys.list(actorOf(request)),
    );

    app.post(
      '/v1/api-keys',
      {
        ...people,
        schema: {
          tags: ['Integration'],
          summary: 'Create an API key. The key is shown once.',
          body: z.strictObject({
            name: text(80, 2),
            scopes: z.array(apiScope.exclude(['agent:pay'])).min(1),
          }),
          ...secured,
        },
      },
      async (request, reply) => reply.status(201).send(await apiKeys.create(actorOf(request), request.body)),
    );

    app.delete(
      '/v1/api-keys/:id',
      {
        ...people,
        schema: { tags: ['Integration'], summary: 'Revoke an API key at once', params: idParams, ...secured },
      },
      async (request) => apiKeys.revoke(actorOf(request), request.params.id),
    );

    app.get(
      '/v1/webhooks',
      {
        ...people,
        schema: { tags: ['Integration'], summary: 'Webhooks with their last deliveries', ...secured },
      },
      async (request) => webhooks.list(actorOf(request)),
    );

    app.post(
      '/v1/webhooks',
      {
        ...people,
        schema: {
          tags: ['Integration'],
          summary: 'Add a webhook. Its signing secret is shown once.',
          body: z.strictObject({ url: webAddress, events: z.array(webhookEvent).min(1) }),
          ...secured,
        },
      },
      async (request, reply) => reply.status(201).send(await webhooks.create(actorOf(request), request.body)),
    );

    app.delete(
      '/v1/webhooks/:id',
      {
        ...people,
        schema: { tags: ['Integration'], summary: 'Remove a webhook', params: idParams, ...secured },
      },
      async (request) => webhooks.remove(actorOf(request), request.params.id),
    );

    app.post(
      '/v1/webhooks/:id/test',
      {
        ...people,
        schema: { tags: ['Integration'], summary: 'Send a test message', params: idParams, ...secured },
      },
      async (request) => webhooks.test(actorOf(request), request.params.id),
    );

    app.get(
      '/v1/activity',
      {
        ...people,
        schema: {
          tags: ['Settings'],
          summary: 'Who did what in this organisation',
          querystring: pagination,
          ...secured,
        },
      },
      async (request) => history.forOrganization(actorOf(request).orgId, request.query),
    );

    // ------------------------------------------------------------------ Travel Rule records

    app.get(
      '/v1/travel-rule',
      {
        ...people,
        schema: {
          tags: ['Compliance'],
          summary: 'Sender and recipient records that went with your payments',
          querystring: pagination,
          ...secured,
        },
      },
      async (request) => compliance.travelMessages(actorOf(request), request.query),
    );

    app.get(
      '/v1/travel-rule.csv',
      { ...people, schema: { tags: ['Compliance'], summary: 'The records as a spreadsheet', ...secured } },
      async (request, reply) =>
        reply
          .type('text/csv; charset=utf-8')
          .header('content-disposition', download({ name: 'payvoy-travel-rule.csv' }))
          .send(await compliance.travelCsv(actorOf(request))),
    );

    app.get(
      '/v1/travel-rule/:id',
      {
        ...people,
        schema: {
          tags: ['Compliance'],
          summary: 'One record in the IVMS 101 format',
          params: idParams,
          ...secured,
        },
      },
      async (request) => compliance.travelMessage(actorOf(request), request.params.id),
    );

    // ------------------------------------------------------------------ liquidity providers

    app.patch(
      '/v1/desk',
      {
        ...people,
        schema: {
          tags: ['Conversion'],
          summary: 'Liquidity provider: change your margins and limits',
          body: z.strictObject({
            spreadBps: bps.optional(),
            extraBps: z.partialRecord(currency, bps).optional(),
            maxUsd: micro.optional(),
            active: z.boolean().optional(),
          }),
          ...secured,
        },
      },
      async (request) => fx.updateDesk(actorOf(request), request.body),
    );

    // ------------------------------------------------------------------ the operator

    app.get(
      '/v1/platform/organisations',
      {
        ...people,
        schema: {
          tags: ['Platform'],
          summary: 'Everyone on the platform, open sign-ups first',
          querystring: pagination.extend({
            kind: z.enum(['company', 'person', 'maker', 'arbiter', 'operator']).optional(),
          }),
          ...secured,
        },
      },
      async (request) => {
        const { kind, ...page } = request.query;
        return organizations.list(actorOf(request), page, kind);
      },
    );

    app.post(
      '/v1/platform/organisations',
      {
        ...people,
        schema: {
          tags: ['Platform'],
          summary: 'Admit a liquidity provider or an arbiter',
          body: z.strictObject({
            organisation: z.strictObject({ name: text(140, 2), kind: z.enum(['maker', 'arbiter']), country }),
            person: z.strictObject({ name: text(120, 2), email: z.email().max(200), password }),
          }),
          ...secured,
        },
      },
      async (request, reply) => reply.status(201).send(await signup.admit(actorOf(request), request.body)),
    );

    app.post(
      '/v1/platform/organisations/:id/status',
      {
        ...people,
        schema: {
          tags: ['Platform'],
          summary: 'Approve a sign-up, suspend an organisation or let it back in',
          params: idParams,
          body: z.strictObject({ status: z.enum(['active', 'suspended']) }),
          ...secured,
        },
      },
      async (request) => organizations.setStatus(actorOf(request), request.params.id, request.body.status),
    );

    app.get(
      '/v1/platform/screening',
      {
        ...people,
        schema: { tags: ['Platform'], summary: 'Possible matches with the watch list', ...secured },
      },
      async (request) => compliance.hits(actorOf(request)),
    );

    app.post(
      '/v1/platform/screening/:id',
      {
        ...people,
        schema: {
          tags: ['Platform'],
          summary: 'Decide about a possible match',
          params: idParams,
          body: z.strictObject({ decision: z.enum(['cleared', 'confirmed']), reason: text(300, 3) }),
          ...secured,
        },
      },
      async (request) => {
        const { decision, reason } = request.body;
        return compliance.review(actorOf(request), request.params.id, decision, reason);
      },
    );

    app.post(
      '/v1/platform/blocked-addresses',
      {
        ...people,
        schema: {
          tags: ['Platform'],
          summary: 'Block an address on the screening contract, or free it',
          body: z.strictObject({ address, blocked: z.boolean(), reason: text(300, 3) }),
          ...secured,
        },
      },
      async (request) => {
        const { address: target, blocked, reason } = request.body;
        return compliance.setBlocked(actorOf(request), target, blocked, reason);
      },
    );

    app.post(
      '/v1/platform/keeper',
      {
        ...people,
        schema: { tags: ['Platform'], summary: 'Do everything that is due right now', ...secured },
      },
      async (request) => {
        requireOperator(actorOf(request));
        return keeper.runOnce();
      },
    );
  };
