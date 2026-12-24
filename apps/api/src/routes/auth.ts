import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf } from '../plugins/auth.js';
import type { Services } from '../services/index.js';
import { country, currency, password, secured, text } from './schemas.js';

const mfaCode = z.string().trim().min(6).max(20);
const currentPassword = z.string().min(1).max(200);

export const authRoutes =
  (services: Services): FastifyPluginAsyncZod =>
  async (app) => {
    const limited = { rateLimit: { max: services.config.rateLimit.login, timeWindow: '1 minute' } };

    async function startSession(userId: string) {
      const token = await app.jwt.sign({
        sub: userId,
        ver: await services.users.sessionVersion(userId),
        jti: randomUUID(),
      });
      return { token, user: await services.users.get(userId) };
    }

    app.post(
      '/v1/auth/login',
      {
        config: limited,
        schema: {
          tags: ['Auth'],
          summary: 'Sign in with email and password',
          description:
            'Returns `{token, user}`. When two-step sign-in is on, returns `{mfaRequired: true, challenge}` instead: ' +
            'send the challenge with a code to POST /v1/auth/login/verify within five minutes.',
          body: z.strictObject({ email: z.email(), password: z.string().min(1).max(200) }),
        },
      },
      async (request) => {
        const userId = await services.users.authenticate(request.body.email, request.body.password);
        const challenge = await services.mfa.challenge(userId);
        if (challenge) return { mfaRequired: true, challenge };
        await services.users.recordLogin(userId);
        return startSession(userId);
      },
    );

    app.post(
      '/v1/auth/signup',
      {
        config: limited,
        schema: {
          tags: ['Auth'],
          summary: 'Sign up a company or a person',
          description:
            'Creates the organisation with its first administrator and signs them in. The account itself opens with ' +
            'POST /v1/account/open, with a passkey or wallet of their own.',
          body: z.strictObject({
            organisation: z.strictObject({
              name: text(140, 2),
              kind: z.enum(['company', 'person']),
              country,
              currency: currency.optional(),
            }),
            person: z.strictObject({ name: text(120, 2), email: z.email().max(200), password }),
          }),
        },
      },
      async (request, reply) => {
        const userId = await services.signup.signUp(request.body);
        await services.users.recordLogin(userId);
        return reply.status(201).send(await startSession(userId));
      },
    );

    app.post(
      '/v1/auth/login/verify',
      {
        config: limited,
        schema: {
          tags: ['Auth'],
          summary: 'Second step of signing in: a code from the authenticator app, or a recovery code',
          body: z.strictObject({ challenge: z.string().min(1).max(2000), code: mfaCode }),
        },
      },
      async (request) => {
        const { userId, recoveryCodesLeft } = await services.mfa.completeChallenge(
          request.body.challenge,
          request.body.code,
        );
        await services.users.recordLogin(userId);
        return {
          ...(await startSession(userId)),
          ...(recoveryCodesLeft === null ? {} : { recoveryCodesLeft }),
        };
      },
    );

    app.post(
      '/v1/auth/password',
      {
        onRequest: [app.authenticate],
        config: { ...limited, beforeOwnPassword: true },
        schema: {
          tags: ['Auth'],
          summary: 'Change your password. Signs out other sessions and returns a new token.',
          body: z.strictObject({ current: currentPassword, password }),
          ...secured,
        },
      },
      async (request) => {
        const actor = actorOf(request);
        await services.users.changePassword(actor, request.body.current, request.body.password);
        const { token } = await startSession(actor.userId);
        return { token };
      },
    );

    app.get(
      '/v1/auth/mfa',
      {
        onRequest: [app.authenticate],
        schema: { tags: ['Auth'], summary: 'Whether two-step sign-in is on', ...secured },
      },
      async (request) => services.mfa.status(actorOf(request).userId),
    );

    app.post(
      '/v1/auth/mfa/setup',
      {
        onRequest: [app.authenticate],
        config: limited,
        schema: {
          tags: ['Auth'],
          summary: 'Start two-step sign-in: a secret for the authenticator app',
          body: z.strictObject({ password: currentPassword }),
          ...secured,
        },
      },
      async (request) => services.mfa.setup(actorOf(request), request.body.password),
    );

    app.post(
      '/v1/auth/mfa/enable',
      {
        onRequest: [app.authenticate],
        config: limited,
        schema: {
          tags: ['Auth'],
          summary: 'Turn two-step sign-in on. Signs out other sessions and returns a new token.',
          body: z.strictObject({ code: mfaCode }),
          ...secured,
        },
      },
      async (request) => {
        const actor = actorOf(request);
        const { recoveryCodes } = await services.mfa.enable(actor, request.body.code);
        const { token } = await startSession(actor.userId);
        return { recoveryCodes, token };
      },
    );

    app.post(
      '/v1/auth/mfa/disable',
      {
        onRequest: [app.authenticate],
        config: limited,
        schema: {
          tags: ['Auth'],
          summary: 'Turn two-step sign-in off',
          body: z.strictObject({ password: currentPassword, code: mfaCode }),
          ...secured,
        },
      },
      async (request, reply) => {
        await services.mfa.disable(actorOf(request), request.body.password, request.body.code);
        return reply.status(204).send();
      },
    );

    app.get(
      '/v1/auth/me',
      {
        onRequest: [app.authenticate],
        config: { beforeOwnPassword: true },
        schema: { tags: ['Auth'], summary: 'The signed-in user', ...secured },
      },
      async (request) => services.users.get(actorOf(request).userId),
    );

    app.post(
      '/v1/auth/logout',
      {
        onRequest: [app.authenticate],
        config: { beforeOwnPassword: true },
        schema: { tags: ['Auth'], summary: 'End this session', ...secured },
      },
      async (request, reply) => {
        const { jti, exp } = request.user;
        if (jti && exp) await services.users.revokeToken(jti, exp);
        return reply.status(204).send();
      },
    );
  };
