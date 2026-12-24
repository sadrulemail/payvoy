import type { FastifyRequest } from 'fastify';

/**
 * An address the way it may stand in a log: without the secret part of a payment link, which opens the invoice for
 * whoever has it, and without what somebody searched for. nginx does the same (docker/nginx.conf).
 */
export const loggable = (url: string): string =>
  url.replace(/\?.*$/s, '').replace(/^(\/v1\/(?:pay|x402\/invoices)\/).+$/, '$1...');

export const requestForLog = (request: FastifyRequest) => ({
  method: request.method,
  url: loggable(request.url),
  remoteAddress: request.ip,
});
