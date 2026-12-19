/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import { createHash, createHmac, timingSafeEqual } from 'crypto';
import type { RevocationStore } from './revocation';

export interface IssueJwtOptions {
  /** HMAC secret used to sign the token (HS256). */
  secret: string | Buffer;
  /** The `iss` claim: a URI identifying the issuer, e.g. `https://example.com`. */
  issuer: string;
  /** The authenticated Stellar account (the `sub` claim). */
  subject: string;
  /** Token lifetime in seconds. @default 86400 */
  expiresInSeconds?: number;
  /** The `jti` claim. Defaults to the SHA-256 hex digest of `jtiSource`. */
  jtiSource?: string;
  /** The wallet's client domain, copied into the `client_domain` claim when set. */
  clientDomain?: string;
  /** Current time in milliseconds since the epoch. Injectable for tests. */
  now?: number;
}

export interface JwtClaims {
  /** The `iss` claim (issuer URI), when present. */
  iss?: string;
  /** The authenticated Stellar account (`sub` claim). */
  sub: string;
  /** Issued-at timestamp in seconds since epoch, when present. */
  iat?: number;
  /** Expiration timestamp in seconds since epoch. */
  exp: number;
  /** Token identifier (`jti` claim), used for per-token revocation. */
  jti?: string;
  /** Wallet client domain (`client_domain` claim), when present. */
  client_domain?: string;
}

export interface VerifyJwtOptions {
  /** Current time in milliseconds since the epoch. Injectable for tests. */
  now?: number;
}

export interface IntrospectionResult {
  active: boolean;
  sub?: string;
  exp?: number;
  iss?: string;
  iat?: number;
  jti?: string;
  client_domain?: string;
}

const DEFAULT_EXPIRES_IN_SECONDS = 24 * 60 * 60;
const REVOKED_PREFIX = 'revoked:';

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function fromBase64url(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

/**
 * Signs an arbitrary HS256 JWT claims payload with `secret`.
 * @internal
 */
export function _signJwtClaims(claims: Record<string, unknown>, secret: string | Buffer): string {
  const signingInput = `${base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${base64url(
    JSON.stringify(claims),
  )}`;
  const signature = createHmac('sha256', secret).update(signingInput).digest();
  return `${signingInput}.${base64url(signature)}`;
}

/**
 * Issues a SEP-10 session JWT (HS256) for an authenticated Stellar account.
 *
 * The claims follow SEP-10 §Token: `iss`, `sub`, `iat`, `exp`, `jti` and the
 * optional `client_domain`.
 *
 * @example
 * ```ts
 * const token = issueJwt({
 *   secret: process.env.JWT_SECRET!,
 *   issuer: 'https://example.com',
 *   subject: 'GABCD...XYZ',
 *   clientDomain: 'wallet.example.com',
 * });
 * ```
 */
export function issueJwt(options: IssueJwtOptions): string {
  const iat = Math.floor((options.now ?? Date.now()) / 1000);
  const claims: Record<string, unknown> = {
    iss: options.issuer,
    sub: options.subject,
    iat,
    exp: iat + (options.expiresInSeconds ?? DEFAULT_EXPIRES_IN_SECONDS),
    jti: createHash('sha256')
      .update(options.jtiSource ?? `${options.subject}:${iat}`)
      .digest('hex'),
  };
  if (options.clientDomain) {
    claims.client_domain = options.clientDomain;
  }

  return _signJwtClaims(claims, options.secret);
}

/**
 * Verifies an HS256 SEP-10 session JWT and returns its claims, or `null` if
 * the token is malformed, has an invalid signature, uses an unsupported
 * algorithm, or is expired.
 *
 * @example
 * ```ts
 * const claims = verifyJwt(token, process.env.JWT_SECRET!);
 * if (!claims) throw new Error('invalid token');
 * ```
 */
export function verifyJwt(
  token: string,
  secret: string | Buffer,
  options: VerifyJwtOptions = {},
): JwtClaims | null {
  if (typeof token !== 'string' || !token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerPart, bodyPart, signaturePart] = parts;

  let header: { alg?: unknown };
  try {
    header = JSON.parse(fromBase64url(headerPart).toString('utf8'));
  } catch {
    return null;
  }
  if (!header || header.alg !== 'HS256') {
    return null;
  }

  const expected = createHmac('sha256', secret).update(`${headerPart}.${bodyPart}`).digest();
  const actual = fromBase64url(signaturePart);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }

  let claims: JwtClaims;
  try {
    claims = JSON.parse(fromBase64url(bodyPart).toString('utf8'));
  } catch {
    return null;
  }

  if (
    !claims ||
    typeof claims !== 'object' ||
    typeof claims.sub !== 'string' ||
    claims.sub.length === 0 ||
    typeof claims.exp !== 'number' ||
    !Number.isFinite(claims.exp)
  ) {
    return null;
  }

  const nowMs = options.now ?? Date.now();
  if (claims.exp * 1000 <= nowMs) {
    return null;
  }
  return claims;
}

/**
 * Introspects a SEP-10 session JWT using the unified {@link RevocationStore}
 * from `revocation.ts`, checking both address-level revocations (`isRevoked`)
 * and per-token revocations (`isTokenRevoked`) when implemented by `store`.
 *
 * @example
 * ```ts
 * const store = new InMemoryRevocationStore();
 * const status = await introspectToken(token, process.env.JWT_SECRET!, store);
 * if (status.active) console.log(status.sub);
 * ```
 */
export async function introspectToken(
  token: string,
  secret: string | Buffer,
  store?: RevocationStore,
  options: VerifyJwtOptions = {},
): Promise<IntrospectionResult> {
  const claims = verifyJwt(token, secret, options);
  if (!claims) return { active: false };

  if (store) {
    if (await store.isRevoked(claims.sub)) {
      return { active: false };
    }
    if (claims.jti && store.isTokenRevoked && (await store.isTokenRevoked(claims.jti))) {
      return { active: false };
    }
  }

  const result: IntrospectionResult = {
    active: true,
    sub: claims.sub,
    exp: claims.exp,
  };
  if (claims.iss !== undefined) result.iss = claims.iss;
  if (claims.iat !== undefined) result.iat = claims.iat;
  if (claims.jti !== undefined) result.jti = claims.jti;
  if (claims.client_domain !== undefined) result.client_domain = claims.client_domain;
  return result;
}

/**
 * Constant-time check for the shared secret guarding the introspection endpoint.
 */
export function isAuthorizedIntrospectionCaller(
  providedSecret: string | undefined,
  expectedSecret: string,
): boolean {
  if (!providedSecret || !expectedSecret) return false;
  const a = Buffer.from(providedSecret);
  const b = Buffer.from(expectedSecret);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export { REVOKED_PREFIX };
