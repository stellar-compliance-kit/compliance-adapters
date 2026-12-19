/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import express from 'express';
import Fastify from 'fastify';
import request from 'supertest';
import { Keypair, Networks, Transaction } from '@stellar/stellar-sdk';
import {
  createSep10Middleware,
  createSep10Router,
  generateChallenge,
  verifyChallenge,
} from '../src/index';
import { sep10Plugin } from '../src/fastify';

const HOME_DOMAIN = 'example.com';

function createSignedChallenge(serverKeypair: Keypair, clientKeypair: Keypair): string {
  const generated = generateChallenge(clientKeypair.publicKey(), serverKeypair, {
    homeDomain: HOME_DOMAIN,
    webAuthDomain: HOME_DOMAIN,
    networkPassphrase: Networks.TESTNET,
  });
  const tx = new Transaction(generated.transactionXDR, Networks.TESTNET);
  tx.sign(clientKeypair);
  return tx.toXDR();
}

describe('accountLoader outage handling (Issue #1191)', () => {
  const serverKeypair = Keypair.random();
  const clientKeypair = Keypair.random();
  const failingLoader = async () => {
    throw new Error('ECONNREFUSED 10.0.0.5:8000 Horizon unreachable');
  };

  it('verifyChallenge returns ACCOUNT_LOAD_FAILED when accountLoader throws, while null still falls back to master key', async () => {
    const xdr = createSignedChallenge(serverKeypair, clientKeypair);

    const outage = await verifyChallenge(xdr, {
      serverAccountId: serverKeypair.publicKey(),
      networkPassphrase: Networks.TESTNET,
      homeDomains: HOME_DOMAIN,
      webAuthDomain: HOME_DOMAIN,
      accountLoader: failingLoader,
    });
    expect(outage.valid).toBe(false);
    expect(outage.errorCode).toBe('ACCOUNT_LOAD_FAILED');

    const notOnLedger = await verifyChallenge(xdr, {
      serverAccountId: serverKeypair.publicKey(),
      networkPassphrase: Networks.TESTNET,
      homeDomains: HOME_DOMAIN,
      webAuthDomain: HOME_DOMAIN,
      accountLoader: async () => null,
    });
    expect(notOnLedger.valid).toBe(true);
    expect(notOnLedger.address).toBe(clientKeypair.publicKey());
  });

  it('Express middleware responds with 503 account_load_failed and does not leak raw network errors', async () => {
    const xdr = createSignedChallenge(serverKeypair, clientKeypair);
    const app = express();
    app.get(
      '/protected',
      createSep10Middleware({
        serverAccountId: serverKeypair.publicKey(),
        networkPassphrase: Networks.TESTNET,
        homeDomains: HOME_DOMAIN,
        webAuthDomain: HOME_DOMAIN,
        accountLoader: failingLoader,
      }),
      (_req, res) => res.json({ ok: true }),
    );

    const res = await request(app)
      .get('/protected')
      .set('Authorization', `Bearer ${xdr}`)
      .expect(503);

    expect(res.body).toEqual({
      error: 'Account verification service temporarily unavailable',
      code: 'account_load_failed',
    });
    expect(JSON.stringify(res.body)).not.toContain('ECONNREFUSED');
    expect(res.headers['www-authenticate']).toBeUndefined();
  });

  it('Express router POST /auth responds with 503 account_load_failed on accountLoader outage', async () => {
    const xdr = createSignedChallenge(serverKeypair, clientKeypair);
    const app = express();
    app.use(
      createSep10Router({
        serverKeypair,
        homeDomain: HOME_DOMAIN,
        networkPassphrase: Networks.TESTNET,
        jwtSecret: 'test-jwt-secret-value',
        accountLoader: failingLoader,
      }),
    );

    const res = await request(app).post('/auth').send({ transaction: xdr }).expect(503);

    expect(res.body).toEqual({
      error: 'Account verification service temporarily unavailable',
      code: 'account_load_failed',
    });
    expect(JSON.stringify(res.body)).not.toContain('ECONNREFUSED');
  });

  it('Fastify plugin responds with 503 account_load_failed on accountLoader outage', async () => {
    const xdr = createSignedChallenge(serverKeypair, clientKeypair);
    const fastify = Fastify();
    await fastify.register(sep10Plugin, {
      serverAccountId: serverKeypair.publicKey(),
      networkPassphrase: Networks.TESTNET,
      homeDomains: HOME_DOMAIN,
      webAuthDomain: HOME_DOMAIN,
      accountLoader: failingLoader,
    });
    fastify.get('/protected', async () => ({ ok: true }));

    try {
      const res = await fastify.inject({
        method: 'GET',
        url: '/protected',
        headers: { authorization: `Bearer ${xdr}` },
      });

      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({
        error: 'Account verification service temporarily unavailable',
        code: 'account_load_failed',
      });
      expect(res.body).not.toContain('ECONNREFUSED');
    } finally {
      await fastify.close();
    }
  });
});
