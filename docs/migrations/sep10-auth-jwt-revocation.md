# Migrating `sep10-auth` JWT & `RevocationStore` Consolidation

This guide describes the consolidation of the previously duplicated JWT helpers (`jwt.ts` vs `token.ts`) and `RevocationStore` interfaces (`revocation.ts` vs `token.ts`) in `sep10-auth`.

## What changed

Previously, `sep10-auth` shipped two separate implementations:

1. **`jwt.ts` + `revocation.ts`** — used by `createSep10Router`, `createSep10Middleware`, `sep10Plugin`, and `InMemoryRevocationStore` / `RedisRevocationStore`.
2. **`token.ts`** — used by `createIntrospectionRouter` (`server.ts`), defining a separate `issueToken` / `verifyToken` pair and an incompatible two-method `RevocationStore` (`revoke(jti, exp: number)`).

Both have now been merged onto a single canonical implementation:

- **`jwt.ts`** is the single JWT issuance, verification, and introspection module (`issueJwt`, `verifyJwt`, `introspectToken`, `isAuthorizedIntrospectionCaller`, `JwtClaims`, `IntrospectionResult`).
- **`revocation.ts`** is the single `RevocationStore` interface (`isRevoked`, `revoke`, `unrevoke`, optional `list`, `revokeToken`, `isTokenRevoked`) and `InMemoryRevocationStore` implementation.
- **`createIntrospectionRouter`** and **`introspectToken`** now accept the canonical `RevocationStore`, checking both address-level revocations (`isRevoked(sub)`) and token-level revocations (`isTokenRevoked(jti)`).

## Deprecated compatibility aliases (kept for one release)

`sep10-auth/src/token.ts` remains in place for one release with `@deprecated` aliases delegating to `jwt.ts` and `revocation.ts`:

| Deprecated export (`token.ts`) | Canonical replacement |
| --- | --- |
| `issueToken(claims, secret)` | `issueJwt(options)` in `jwt.ts` |
| `verifyToken(token, secret)` | `verifyJwt(token, secret)` in `jwt.ts` |
| `TokenClaims` | `JwtClaims` in `jwt.ts` |
| `createMemoryRevocationStore()` | `new InMemoryRevocationStore()` in `revocation.ts` |
| `RevocationStore` (from `token.ts`) | `RevocationStore` in `revocation.ts` |

## Migration steps

1. Replace imports of `issueToken`, `verifyToken`, and `TokenClaims` from `token.ts` with `issueJwt`, `verifyJwt`, and `JwtClaims` from `sep10-auth` (`jwt.ts`).
2. Replace `createMemoryRevocationStore()` with `new InMemoryRevocationStore()`.
3. Share a single `RevocationStore` instance across `createSep10Middleware` / `sep10Plugin` and `createIntrospectionRouter`.
4. When revoking a specific token by `jti`, call `store.revokeToken(jti, new Date(exp * 1000))` instead of passing a Unix timestamp to `revoke(jti, exp)`.

## Code examples

### Before

```ts
import {
  createSep10Middleware,
  createIntrospectionRouter,
  InMemoryRevocationStore,
} from 'sep10-auth';
import { createMemoryRevocationStore } from 'sep10-auth/dist/token';

// Previously two separate, incompatible stores were required:
const middlewareStore = new InMemoryRevocationStore();
const introspectionStore = createMemoryRevocationStore();

app.use(createSep10Middleware({ /* ... */ revocationStore: middlewareStore }));
app.use(createIntrospectionRouter({
  jwtSecret,
  introspectionSecret,
  revocationStore: introspectionStore,
}));
```

### After

```ts
import {
  createSep10Middleware,
  createIntrospectionRouter,
  InMemoryRevocationStore,
  issueJwt,
  verifyJwt,
} from 'sep10-auth';

// One shared RevocationStore works across middleware, Fastify, and introspection:
const revocationStore = new InMemoryRevocationStore();

app.use(createSep10Middleware({ /* ... */ revocationStore }));
app.use(createIntrospectionRouter({
  jwtSecret,
  introspectionSecret,
  revocationStore,
}));

const token = issueJwt({ secret: jwtSecret, issuer: 'https://example.com', subject: account });
const claims = verifyJwt(token, jwtSecret);
```
