/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import express from 'express';
import request from 'supertest';
import { Keypair, Networks, Transaction } from '@stellar/stellar-sdk';
import {
  issueJwt,
  verifyJwt,
  introspectToken,
  InMemoryRevocationStore,
  createIntrospectionRouter,
  createSep10Middleware,
  generateChallenge,
} from '../src/index';
import { issueToken, verifyToken, createMemoryRevocationStore } from '../src/token';

const JWT_SECRET = 'super-secret-jwt-signing-key-for-tests-32b';
const INTROSPECT_SECRET = 'introspection-shared-secret';
const ISSUER = 'https://auth.example.com';

describe('unified JWT and RevocationStore (Issue #1207)', () => {
  const clientKeypair = Keypair.random();
  const serverKeypair = Keypair.random();

  describe('verifyJwt', () => {
    it('verifies a token issued by issueJwt and returns its claims', () => {
      const now = 1_700_000_000_000;
      const token = issueJwt({
        secret: JWT_SECRET,
        issuer: ISSUER,
        subject: clientKeypair.publicKey(),
        clientDomain: 'wallet.example.com',
        expiresInSeconds: 3600,
        now,
      });

      const claims = verifyJwt(token, JWT_SECRET, { now: now + 1000 });
      expect(claims).not.toBeNull();
      expect(claims?.sub).toBe(clientKeypair.publicKey());
      expect(claims?.iss).toBe(ISSUER);
      expect(claims?.client_domain).toBe('wallet.example.com');
      expect(typeof claims?.jti).toBe('string');
      expect(claims?.exp).toBe(Math.floor(now / 1000) + 3600);
    });

    it('supports Buffer secrets and rejects wrong secret, expired, tampered, or non-HS256 tokens', () => {
      const now = 1_700_000_000_000;
      const secretBuf = Buffer.from(JWT_SECRET, 'utf8');
      const token = issueJwt({
        secret: secretBuf,
        issuer: ISSUER,
        subject: clientKeypair.publicKey(),
        expiresInSeconds: 60,
        now,
      });

      expect(verifyJwt(token, secretBuf, { now: now + 1000 })?.sub).toBe(clientKeypair.publicKey());
      expect(verifyJwt(token, 'wrong-secret', { now: now + 1000 })).toBeNull();
      expect(verifyJwt(token, secretBuf, { now: now + 61_000 })).toBeNull();
      expect(verifyJwt(`${token}tamper`, secretBuf, { now: now + 1000 })).toBeNull();
      expect(verifyJwt('not-a-jwt', secretBuf, { now: now + 1000 })).toBeNull();

      // alg: none token must be rejected
      const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString(
        'base64url',
      );
      const body = token.split('.')[1];
      expect(verifyJwt(`${noneHeader}.${body}.`, secretBuf, { now: now + 1000 })).toBeNull();
    });
  });

  describe('introspectToken with canonical RevocationStore', () => {
    it('returns active claims and respects both address-level and token-level revocations', async () => {
      const store = new InMemoryRevocationStore();
      const now = Date.now();
      const tokenA = issueJwt({
        secret: JWT_SECRET,
        issuer: ISSUER,
        subject: clientKeypair.publicKey(),
        jtiSource: 'session-a',
        clientDomain: 'wallet.example.com',
        expiresInSeconds: 600,
        now,
      });
      const tokenB = issueJwt({
        secret: JWT_SECRET,
        issuer: ISSUER,
        subject: clientKeypair.publicKey(),
        jtiSource: 'session-b',
        expiresInSeconds: 600,
        now,
      });

      const activeA = await introspectToken(tokenA, JWT_SECRET, store);
      expect(activeA).toMatchObject({
        active: true,
        sub: clientKeypair.publicKey(),
        iss: ISSUER,
        client_domain: 'wallet.example.com',
      });

      // Revoking tokenA by jti deactivates tokenA while tokenB remains active
      store.revokeToken(activeA.jti!, new Date((activeA.exp! + 60) * 1000));
      expect(await introspectToken(tokenA, JWT_SECRET, store)).toEqual({ active: false });
      expect((await introspectToken(tokenB, JWT_SECRET, store)).active).toBe(true);

      // Revoking the Stellar address deactivates tokenB as well
      store.revoke(clientKeypair.publicKey());
      expect(await introspectToken(tokenB, JWT_SECRET, store)).toEqual({ active: false });
    });
  });

  describe('createIntrospectionRouter sharing RevocationStore with createSep10Middleware', () => {
    it('shares one InMemoryRevocationStore across middleware and POST /introspect', async () => {
      const sharedStore = new InMemoryRevocationStore();
      const app = express();
      app.use(express.json());
      app.use(
        createIntrospectionRouter({
          jwtSecret: JWT_SECRET,
          introspectionSecret: INTROSPECT_SECRET,
          revocationStore: sharedStore,
        }),
      );
      app.get(
        '/protected',
        createSep10Middleware({
          serverAccountId: serverKeypair.publicKey(),
          homeDomains: 'example.com',
          webAuthDomain: 'example.com',
          networkPassphrase: Networks.TESTNET,
          revocationStore: sharedStore,
        }),
        (req, res) => {
          res.json({ address: req.stellarAddress });
        },
      );

      const jwt = issueJwt({
        secret: JWT_SECRET,
        issuer: ISSUER,
        subject: clientKeypair.publicKey(),
        expiresInSeconds: 300,
      });
      const generated = generateChallenge(clientKeypair.publicKey(), serverKeypair, {
        homeDomain: 'example.com',
        webAuthDomain: 'example.com',
        networkPassphrase: Networks.TESTNET,
      });
      const tx = new Transaction(generated.transactionXDR, Networks.TESTNET);
      tx.sign(clientKeypair);
      const challenge = tx.toXDR();

      // Unauthorized introspect caller gets 401
      await request(app).post('/introspect').send({ token: jwt }).expect(401);

      // Before revocation: both introspect and protected route succeed
      const beforeIntrospect = await request(app)
        .post('/introspect')
        .set('Authorization', `Bearer ${INTROSPECT_SECRET}`)
        .send({ token: jwt })
        .expect(200);
      expect(beforeIntrospect.body).toMatchObject({
        active: true,
        sub: clientKeypair.publicKey(),
      });

      await request(app).get('/protected').set('Authorization', `Bearer ${challenge}`).expect(200);

      // Revoke the address once on the shared store -> both endpoints reject
      sharedStore.revoke(clientKeypair.publicKey());

      const afterIntrospect = await request(app)
        .post('/introspect')
        .set('X-Introspect-Secret', INTROSPECT_SECRET)
        .send({ token: jwt })
        .expect(200);
      expect(afterIntrospect.body).toEqual({ active: false });

      await request(app).get('/protected').set('Authorization', `Bearer ${challenge}`).expect(401);
    });
  });

  describe('deprecated token.ts aliases', () => {
    it('keeps issueToken, verifyToken, and createMemoryRevocationStore working for one release', async () => {
      const store = createMemoryRevocationStore();
      expect(store).toBeInstanceOf(InMemoryRevocationStore);

      const exp = Math.floor(Date.now() / 1000) + 300;
      const token = issueToken(
        { sub: clientKeypair.publicKey(), exp, jti: 'legacy-jti-1' },
        JWT_SECRET,
      );
      const claims = verifyToken(token, JWT_SECRET);
      expect(claims).toMatchObject({ sub: clientKeypair.publicKey(), exp, jti: 'legacy-jti-1' });
      expect((await introspectToken(token, JWT_SECRET, store)).active).toBe(true);

      store.revokeToken('legacy-jti-1', new Date(exp * 1000));
      expect(await introspectToken(token, JWT_SECRET, store)).toEqual({ active: false });
    });
  });
});
