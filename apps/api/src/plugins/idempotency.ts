import type { FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { Actor } from '../domain.js';
import { badRequest } from '../lib/errors.js';
import type { IdempotencyService } from '../services/idempotency.js';

const HEADER = 'idempotency-key';
const REPLAYED = 'idempotency-replayed';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set while the first request with a key is carried out. */
    idempotencyKey: string | null;
  }
}

/**
 * The `Idempotency-Key` header of the IETF draft, on every POST that programs may send. Routes for people only are left
 * out: some of them answer with a secret, and secrets are not kept.
 */
export const idempotencyPlugin = fp<{ service: IdempotencyService }>(async (app, { service }) => {
  const actorFor = (request: FastifyRequest): Actor | null =>
    request.method === 'POST' && request.routeOptions.config.apiKeyScope ? request.actor : null;

  app.decorateRequest('idempotencyKey', null);

  app.addHook('preHandler', async (request, reply) => {
    const key = request.headers[HEADER];
    const actor = actorFor(request);
    if (!actor) return;
    if (key === undefined) {
      if (request.routeOptions.config.repeatKey !== 'required') return;
      throw badRequest(
        'Send an Idempotency-Key header, a new one for every payment. Then a repeated request never pays twice.',
      );
    }
    if (typeof key !== 'string' || !/^[\x21-\x7e]{1,200}$/.test(key)) {
      throw badRequest('An Idempotency-Key has 1 to 200 characters, without spaces.');
    }
    const saved = await service.begin(actor, key, [request.url, request.body]);
    if (saved) {
      return reply
        .status(saved.status)
        .header(REPLAYED, 'true')
        .type('application/json; charset=utf-8')
        .send(saved.body);
    }
    request.idempotencyKey = key;
  });

  app.addHook('onSend', async (request, reply, payload) => {
    const actor = actorFor(request);
    if (request.idempotencyKey && actor) {
      await service.finish(
        actor,
        request.idempotencyKey,
        reply.statusCode,
        typeof payload === 'string' ? payload : '',
      );
    }
    return payload;
  });
});
