/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import { Keypair } from '@stellar/stellar-sdk';
import { canonicalJson, signReport, verifyReportSignature } from '../src/reportSigning';

describe('sync report signing', () => {
  const key = Keypair.random();

  it('produces a deterministic canonical representation', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] })).toBe('{"a":[2,{"c":3,"d":4}],"b":1}');
  });

  it('signs and verifies a report with the configured key', () => {
    const signed = signReport({ checked: 3, written: ['GABC'], failed: [] }, key);
    expect(signed.algorithm).toBe('ed25519');
    expect(signed.publicKey).toBe(key.publicKey());
    expect(verifyReportSignature(signed, key.publicKey())).toBe(true);
  });

  it('rejects tampered reports, wrong keys and malformed signatures', () => {
    const signed = signReport({ checked: 1 }, key);
    expect(verifyReportSignature({ ...signed, report: { checked: 2 } }, key.publicKey())).toBe(
      false,
    );
    expect(verifyReportSignature(signed, Keypair.random().publicKey())).toBe(false);
    expect(verifyReportSignature({ ...signed, signature: 'not-base64!!' })).toBe(false);
  });
});

describe('canonical JSON with undefined fields', () => {
  it('omits undefined properties and nulls undefined array items like JSON.stringify', () => {
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
    expect(canonicalJson({ b: 1, a: undefined, c: [1, undefined, 2] })).toBe(
      '{"b":1,"c":[1,null,2]}',
    );
    expect(JSON.parse(canonicalJson({ a: undefined, b: 1, c: [undefined] }))).toEqual({
      b: 1,
      c: [null],
    });
  });

  it('verifies a signature across a sign, serialise, parse round trip', () => {
    const key = Keypair.random();
    const report = {
      checked: 3,
      written: ['GABC', undefined, 'GDEF'],
      failed: [],
      optional: undefined,
      nested: { z: undefined, a: 1 },
    };
    const signed = signReport(report, key);
    // Persist the signed report exactly as a sink would, then read it back.
    const persisted = JSON.stringify(signed);
    const reloaded = JSON.parse(persisted) as typeof signed;

    expect(verifyReportSignature(reloaded, key.publicKey())).toBe(true);
    expect(verifyReportSignature(reloaded)).toBe(true);
  });
});
