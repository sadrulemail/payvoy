import fjwt from '@fastify/jwt';
import type { ApiScope } from '@payvoy/core';
import type { FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { Actor } from '../domain.js';
import { AppError, unauthorized } from '../lib/errors.js';
import type { SessionState } from '../services/users.js';

export interface TokenClaims {
  sub: string;
  /** The user's session version when the token was issued; a newer version ends the session. */
  ver: number;
  /** The token's own id (a UUID): signing out lists it as revoked. */
  jti: string;
  /** Expiry (seconds since the epoch), set by the JWT library when the token is signed. */
  exp?: number;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: TokenClaims;
    user: TokenClaims;
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    /** onRequest hook: rejects requests without a valid session token or API key. */
    authenticate: (request: FastifyRequest) => Promise<void>;
  }
  interface FastifyRequest {
    actor: Actor | null;
  }
  interface FastifyContextConfig {
    /** The scope an API key needs to call this route. Routes without one are for signed-in people only. */
    apiKeyScope?: ApiScope;
    /** Set where a program moves money by itself: every request has to carry an `Idempotency-Key`. */
    repeatKey?: 'required';
    /** What somebody may do who still has a password that an administrator gave out. */
    beforeOwnPassword?: true;
  }
}

export interface AuthPluginOptions {
  secret: string;
  ttl: string;
  /** Looks up the live state of a user's account, and of the token used, on every request. */
  sessions: { sessionState(userId: string, tokenId: string): Promise<SessionState | null> };
  /** Organisation API keys (`pvk_...`). */
  apiKeys: {
    matches(token: string): boolean;
    authenticate(token: string): Promise<(Actor & { scopes: ApiScope[] }) | null>;
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function bearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (!header) return null;
  const [scheme, token] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token.trim() : null;
}

/**
 * Bearer-token authentication. Session tokens are short JWTs, and every request also checks the account
 * and the token id, so signing out or deactivating a user takes effect at once and a role change applies
 * to the very next request. API keys use the same header but only reach routes that declare an `apiKeyScope`,
 * and only when they hold that scope.
 */
export const authPlugin = fp<AuthPluginOptions>(async (app, options) => {
  await app.register(fjwt, { secret: options.secret, sign: { expiresIn: options.ttl } });
  app.decorateRequest('actor', null);
  app.decorate('authenticate', async (request: FastifyRequest) => {
    const token = bearerToken(request);
    if (token && options.apiKeys.matches(token)) {
      const system = await options.apiKeys.authenticate(token);
      if (!system) throw unauthorized('This API key is not valid or was revoked.');
      const scope = request.routeOptions.config.apiKeyScope;
      if (!scope) {
        throw new AppError(403, 'API_KEY_NOT_ALLOWED', 'This endpoint is for people. Sign in instead.');
      }
      if (!system.scopes.includes(scope)) {
        throw new AppError(403, 'INSUFFICIENT_SCOPE', `This API key does not have the "${scope}" scope.`);
      }
      const { scopes: _scopes, ...actor } = system;
      request.actor = actor;
      return;
    }
    try {
      await request.jwtVerify();
    } catch {
      throw unauthorized('Your session is missing or has expired. Sign in again.');
    }
    const claims = request.user;
    const valid = typeof claims.ver === 'number' && typeof claims.jti === 'string' && UUID.test(claims.jti);
    const state = valid ? await options.sessions.sessionState(claims.sub, claims.jti) : null;
    if (!state || !state.active || state.revoked || state.version !== claims.ver) {
      throw unauthorized('Your session has ended. Sign in again.');
    }
    // Until they choose their own, somebody else knows the password, so nothing may be done in their name.
    if (state.mustChoosePassword && !request.routeOptions.config.beforeOwnPassword) {
      throw new AppError(403, 'OWN_PASSWORD_REQUIRED', 'Choose a password of your own first.');
    }
    request.actor = state.actor;
  });
});

export function actorOf(request: FastifyRequest): Actor {
  if (!request.actor) throw unauthorized();
  return request.actor;
}
