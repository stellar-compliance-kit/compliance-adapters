/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import {
  introspectToken,
  isAuthorizedIntrospectionCaller,
  _signJwtClaims,
  verifyJwt,
  REVOKED_PREFIX,
  type IntrospectionResult,
  type JwtClaims,
} from './jwt';
import { InMemoryRevocationStore, type RevocationStore } from './revocation';

/**
 * @deprecated Use {@link JwtClaims} from `./jwt` instead. Kept as a compatibility
 * alias for one release.
 */
export type TokenClaims = JwtClaims;

/**
 * @deprecated Use {@link RevocationStore} from `./revocation` instead.
 */
export type { RevocationStore };

/**
 * @deprecated Use {@link issueJwt} from `./jwt` instead. Kept as a compatibility
 * alias for one release.
 */
export function issueToken(claims: TokenClaims, secret: string): string {
  return _signJwtClaims(claims as unknown as Record<string, unknown>, secret);
}

/**
 * @deprecated Use {@link verifyJwt} from `./jwt` instead. Kept as a compatibility
 * alias for one release.
 */
export function verifyToken(token: string, secret: string): TokenClaims | null {
  return verifyJwt(token, secret);
}

/**
 * @deprecated Use `new InMemoryRevocationStore()` from `./revocation` instead.
 * Kept as a compatibility alias for one release; returns the unified
 * {@link InMemoryRevocationStore} implementation.
 */
export function createMemoryRevocationStore(): InMemoryRevocationStore {
  return new InMemoryRevocationStore();
}

export {
  introspectToken,
  isAuthorizedIntrospectionCaller,
  REVOKED_PREFIX,
  type IntrospectionResult,
};
