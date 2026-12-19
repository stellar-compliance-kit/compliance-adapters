/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import {
  FeeBumpTransaction,
  Keypair,
  MemoID,
  MemoNone,
  MuxedAccount,
  Networks,
  Operation,
  TimeoutInfinite,
  Transaction,
  WebAuth,
} from '@stellar/stellar-sdk';
import { assertBareDomain } from './challenge';
import { isValidStellarAddress } from '@compliance-adapters/shared';

/**
 * Subset of the Stellar account record needed for SEP-10 threshold verification.
 * Mirrors the fields returned by Horizon's `GET /accounts/{id}` under
 * `thresholds` and `signers`, but defined locally so callers don't need to
 * depend on `@stellar/stellar-sdk`'s `ServerApi` namespace.
 */
export interface AccountRecord {
  /** The account's Stellar address (G...). */
  account_id: string;
  /** Account-level thresholds: `low_threshold`, `med_threshold`, `high_threshold`. */
  thresholds: {
    low_threshold: number;
    med_threshold: number;
    high_threshold: number;
  };
  /** The account's signers with their weights. */
  signers: Array<{
    key: string;
    weight: number;
    type: string;
  }>;
}

/**
 * Loads a Stellar account from the ledger (e.g. a wrapper around Horizon's
 * `server.loadAccount()`). Returns `null` when the account does not exist on
 * the ledger (so verification falls back to the master-key check, per SEP-10).
 *
 * Any other error (network failure, rate limit, etc.) should reject; it will
 * surface as a verification error with an appropriate {@link VerifyErrorCode}.
 */
export type AccountLoader = (accountId: string) => Promise<AccountRecord | null>;

export interface VerifyChallengeOptions {
  serverAccountId: string;
  networkPassphrase?: string;
  homeDomains: string | string[];
  webAuthDomain: string | string[];
  /**
   * Optional expected memo for the signed challenge transaction. If set,
   * verification will fail if the transaction's memo does not match.
   * Useful for replay protection (e.g., tying a challenge to a specific
   * session or request ID).
   *
   * Expected encoding depends on the transaction's memo type: the plain string
   * for `text` and `id` memos, and a hex string (case-insensitive) for `hash`
   * and `return` memos.
   */
  expectedMemo?: string;
  /**
   * Extra clock-skew tolerance in seconds, applied symmetrically to both
   * timebounds (`minTime - tolerance` and `maxTime + tolerance`) on top of the
   * 300-second grace window SEP-10 applies. Must be finite and non-negative;
   * an invalid value fails verification with `INVALID_OPTIONS`.
   * Defaults to `0` (no extra tolerance).
   */
  clockSkewToleranceSec?: number;
  /**
   * Injectable clock returning current time in milliseconds since the epoch.
   * Defaults to `Date.now`. Used to evaluate challenge timebounds explicitly
   * without mutating the global `Date.now`.
   */
  now?: () => number;
  /**
   * Optional callback that loads the client account from the ledger (e.g. a
   * Horizon `loadAccount` wrapper). When provided, `verifyChallenge` verifies
   * the challenge signatures against the account's on-ledger signer set and the
   * medium threshold, as SEP-10 requires for existing accounts.
   *
   * When the account does not exist (`null` is returned), verification falls
   * back to the master-key check (the client's `G...` address must have signed
   * the challenge), which is the SEP-10 behaviour for accounts not yet on the
   * ledger.
   *
   * When omitted, verification always uses the master-key check — this is the
   * original behaviour and is safe for single-signer accounts whose master key
   * weight meets the medium threshold, but will reject valid multisig
   * accounts and will accept accounts whose master key has weight 0 (see
   * issue #762).
   */
  accountLoader?: AccountLoader;
}

// Grace window SEP-10 / Stellar SDK applies when validating timebounds.
const SDK_TIMEBOUNDS_GRACE_SEC = 60 * 5;

function validateChallengeTimebounds(
  tx: Transaction,
  nowMs: number,
  gracePeriodSec: number,
): boolean {
  if (!tx.timeBounds) {
    return false;
  }
  const nowSec = Math.floor(nowMs / 1000);
  const minTime = Number.parseInt(tx.timeBounds.minTime, 10);
  const maxTime = Number.parseInt(tx.timeBounds.maxTime, 10);
  if (!Number.isFinite(minTime) || !Number.isFinite(maxTime)) {
    return false;
  }
  return nowSec >= minTime - gracePeriodSec && nowSec <= maxTime + gracePeriodSec;
}

/**
 * Parses and validates a SEP-10 challenge transaction (matching the Stellar
 * SDK's `WebAuth.readChallengeTx` invariants) while evaluating timebounds
 * explicitly against `nowMs` and `SDK_TIMEBOUNDS_GRACE_SEC + toleranceSec`,
 * without patching global `Date.now`.
 */
function readChallengeTransaction(
  challengeTx: string,
  serverAccountID: string,
  networkPassphrase: string,
  homeDomains: string | string[],
  webAuthDomain: string,
  nowMs: number,
  toleranceSec: number,
): { tx: Transaction; clientAccountID: string } {
  if (serverAccountID.startsWith('M')) {
    throw new Error('Invalid serverAccountID: multiplexed accounts are not supported.');
  }

  let tx: Transaction;
  try {
    tx = new Transaction(challengeTx, networkPassphrase);
  } catch {
    try {
      new FeeBumpTransaction(challengeTx, networkPassphrase);
    } catch {
      throw new WebAuth.InvalidChallengeError(
        'Invalid challenge: unable to deserialize challengeTx transaction string',
      );
    }
    throw new WebAuth.InvalidChallengeError(
      'Invalid challenge: expected a Transaction but received a FeeBumpTransaction',
    );
  }

  if (Number.parseInt(tx.sequence, 10) !== 0) {
    throw new WebAuth.InvalidChallengeError('The transaction sequence number should be zero');
  }
  if (tx.source !== serverAccountID) {
    throw new WebAuth.InvalidChallengeError(
      "The transaction source account is not equal to the server's account",
    );
  }
  if (tx.operations.length < 1) {
    throw new WebAuth.InvalidChallengeError(
      'The transaction should contain at least one operation',
    );
  }

  const [operation, ...subsequentOperations] = tx.operations;
  if (!operation.source) {
    throw new WebAuth.InvalidChallengeError(
      "The transaction's operation should contain a source account",
    );
  }
  const clientAccountID = operation.source;

  if (tx.memo.type !== MemoNone) {
    if (clientAccountID.startsWith('M')) {
      throw new WebAuth.InvalidChallengeError(
        'The transaction has a memo but the client account ID is a muxed account',
      );
    }
    if (tx.memo.type !== MemoID) {
      throw new WebAuth.InvalidChallengeError("The transaction's memo must be of type `id`");
    }
  }

  if (operation.type !== 'manageData') {
    throw new WebAuth.InvalidChallengeError(
      "The transaction's operation type should be 'manageData'",
    );
  }

  if (tx.timeBounds && Number.parseInt(tx.timeBounds.maxTime, 10) === TimeoutInfinite) {
    throw new WebAuth.InvalidChallengeError('The transaction requires non-infinite timebounds');
  }
  if (!validateChallengeTimebounds(tx, nowMs, SDK_TIMEBOUNDS_GRACE_SEC + toleranceSec)) {
    throw new WebAuth.InvalidChallengeError('The transaction has expired');
  }

  if (!operation.value) {
    throw new WebAuth.InvalidChallengeError("The transaction's operation value should not be null");
  }
  if (Buffer.from(operation.value.toString(), 'base64').length !== 48) {
    throw new WebAuth.InvalidChallengeError(
      "The transaction's operation value should be a 64 bytes base64 random string",
    );
  }

  const matchedHomeDomain =
    typeof homeDomains === 'string'
      ? `${homeDomains} auth` === operation.name
        ? homeDomains
        : undefined
      : homeDomains.find((domain) => `${domain} auth` === operation.name);

  if (!matchedHomeDomain) {
    throw new WebAuth.InvalidChallengeError(
      "Invalid homeDomains: the transaction's operation key name does not match the expected home domain",
    );
  }

  for (const op of subsequentOperations) {
    if (op.type !== 'manageData') {
      throw new WebAuth.InvalidChallengeError(
        "The transaction has operations that are not of type 'manageData'",
      );
    }
    if (op.source !== serverAccountID && op.name !== 'client_domain') {
      throw new WebAuth.InvalidChallengeError(
        'The transaction has operations that are unrecognized',
      );
    }
    if (op.name === 'web_auth_domain') {
      if (op.value === undefined || op.value === null) {
        throw new WebAuth.InvalidChallengeError(
          "'web_auth_domain' operation value should not be null",
        );
      }
      if (op.value.compare(Buffer.from(webAuthDomain)) !== 0) {
        throw new WebAuth.InvalidChallengeError(
          `'web_auth_domain' operation value does not match ${webAuthDomain}`,
        );
      }
    }
  }

  if (!WebAuth.verifyTxSignedBy(tx, serverAccountID)) {
    throw new WebAuth.InvalidChallengeError(
      `Transaction not signed by server: '${serverAccountID}'`,
    );
  }

  return { tx, clientAccountID };
}

function verifyChallengeSigners(
  tx: Transaction,
  serverAccountID: string,
  signers: string[],
): string[] {
  let serverKP: Keypair;
  try {
    serverKP = Keypair.fromPublicKey(serverAccountID);
  } catch (err) {
    throw new Error(
      `Couldn't infer keypair from the provided 'serverAccountID': ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const clientSigners = new Set<string>();
  for (const signer of signers) {
    if (signer === serverKP.publicKey()) continue;
    if (signer.charAt(0) !== 'G') continue;
    clientSigners.add(signer);
  }
  if (clientSigners.size === 0) {
    throw new WebAuth.InvalidChallengeError(
      'No verifiable client signers provided, at least one G... address must be provided',
    );
  }

  let clientSigningKey: string | undefined;
  for (const op of tx.operations) {
    if (op.type === 'manageData' && op.name === 'client_domain') {
      if (clientSigningKey) {
        throw new WebAuth.InvalidChallengeError('Found more than one client_domain operation');
      }
      clientSigningKey = op.source;
    }
  }

  const allSigners = [serverKP.publicKey(), ...Array.from(clientSigners)];
  if (clientSigningKey) {
    allSigners.push(clientSigningKey);
  }

  const signersFound = WebAuth.gatherTxSigners(tx, allSigners);
  let serverSignatureFound = false;
  let clientSigningKeySignatureFound = false;
  for (const signer of signersFound) {
    if (signer === serverKP.publicKey()) serverSignatureFound = true;
    if (signer === clientSigningKey) clientSigningKeySignatureFound = true;
  }

  if (!serverSignatureFound) {
    throw new WebAuth.InvalidChallengeError(
      `Transaction not signed by server: '${serverAccountID}'`,
    );
  }
  if (clientSigningKey && !clientSigningKeySignatureFound) {
    throw new WebAuth.InvalidChallengeError(
      "Transaction not signed by the source account of the 'client_domain' ManageData operation",
    );
  }
  if (signersFound.length === 1) {
    throw new WebAuth.InvalidChallengeError(
      'None of the given signers match the transaction signatures',
    );
  }
  if (signersFound.length !== tx.signatures.length) {
    throw new WebAuth.InvalidChallengeError('Transaction has unrecognized signatures');
  }

  signersFound.splice(signersFound.indexOf(serverKP.publicKey()), 1);
  if (clientSigningKey) {
    signersFound.splice(signersFound.indexOf(clientSigningKey), 1);
  }
  if (signersFound.length === 0) {
    throw new WebAuth.InvalidChallengeError(
      'None of the given signers match the transaction signatures',
    );
  }

  return signersFound;
}

function verifyChallengeThreshold(
  tx: Transaction,
  serverAccountID: string,
  threshold: number,
  signerSummary: AccountRecord['signers'],
): string[] {
  const signers = signerSummary.map((s) => s.key);
  const signersFound = verifyChallengeSigners(tx, serverAccountID, signers);
  let weight = 0;
  for (const signer of signersFound) {
    weight += signerSummary.find((s) => s.key === signer)?.weight ?? 0;
  }
  if (weight < threshold) {
    throw new WebAuth.InvalidChallengeError(
      `signers with weight ${weight} do not meet threshold ${threshold}`,
    );
  }
  return signersFound;
}

/**
 * Stable, documented codes identifying why {@link verifyChallenge} failed.
 *
 * Codes are intentionally coarse-grained — they identify the category of
 * failure without leaking internal exception messages. The human-readable
 * {@link VerifyResult.error} field carries the full message.
 *
 * | Code | Meaning |
 * |------|---------|
 * | `INVALID_SERVER_ACCOUNT_ID` | `serverAccountId` option is not a valid Ed25519 public key. |
 * | `INVALID_OPTIONS` | `homeDomains` or `webAuthDomain` failed format validation (bare-domain check), or `clockSkewToleranceSec` is negative or not finite. |
 * | `INVALID_CHALLENGE` | The XDR could not be parsed, the transaction structure is wrong, or the server signature is missing/incorrect. |
 * | `CHALLENGE_EXPIRED` | The transaction's time-bounds have lapsed (including the SDK's built-in 300-second grace window). |
 * | `WRONG_SIGNER` | The transaction was not signed by the expected client account. |
 * | `WRONG_DOMAIN` | None of the supplied `webAuthDomain` values matched the challenge. |
 * | `MEMO_MISMATCH` | `expectedMemo` was supplied but the transaction carries a different (or absent) memo. |
 * | `UNKNOWN` | An unexpected error that does not map to any of the above categories. |
 */
export type VerifyErrorCode =
  | 'INVALID_SERVER_ACCOUNT_ID'
  | 'INVALID_OPTIONS'
  | 'INVALID_CHALLENGE'
  | 'CHALLENGE_EXPIRED'
  | 'WRONG_SIGNER'
  | 'WRONG_DOMAIN'
  | 'MEMO_MISMATCH'
  | 'UNKNOWN';

/**
 * The result of {@link verifyChallenge}.
 */
export interface VerifyResult {
  /** Whether the signed challenge transaction passed all SEP-10 checks. */
  valid: boolean;
  /** The authenticated Stellar account ID (client's master key), or `''` when `valid` is `false`. */
  address: string;
  /** The authenticated client account as signed in the challenge: a `G...` address, or a muxed `M...` address. Same value as {@link address}; empty when `valid` is `false`. */
  account?: string;
  /** The underlying `G...` account. Equals {@link account} unless the client account is muxed. */
  baseAccount?: string;
  /** The mux id (unsigned 64-bit, decimal string) of a muxed `M...` client account; absent for plain `G...` accounts. */
  muxedId?: string;
  /**
   * The wallet's client domain, present only when the challenge included a
   * `client_domain` ManageData operation (see {@link
   * GenerateChallengeOptions.clientDomain | generateChallenge's clientDomain
   * option}) and that domain's signing key co-signed the transaction.
   */
  clientDomain?: string;
  /**
   * Identifier of the verified token (`jti`): the hex-encoded hash of the
   * challenge transaction. Present only when `valid` is `true`. Pass it to
   * `RevocationStore.revokeToken` to sign out one session without affecting
   * the address's other sessions.
   */
  jti?: string;
  /** Human-readable reason verification failed, present only when `valid` is `false`. */
  error?: string;
  /**
   * Stable error code identifying the failure category, present only when
   * `valid` is `false`. Allows callers to branch on failure reason without
   * parsing the human-readable {@link error} string.
   *
   * See {@link VerifyErrorCode} for the full set of possible values.
   */
  errorCode?: VerifyErrorCode;
}

// Buffer#toString() defaults to utf8, which mangles the raw bytes of hash/return
// memos, so those are compared as hex instead.
function encodeMemo(memo: { type: string; value: unknown }): string {
  if (memo.value === null || memo.value === undefined) return '';
  if (Buffer.isBuffer(memo.value) || memo.value instanceof Uint8Array) {
    const buf = Buffer.from(memo.value);
    return memo.type === 'hash' || memo.type === 'return'
      ? buf.toString('hex')
      : buf.toString('utf8');
  }
  return String(memo.value);
}

/**
 * Classify an SDK or internal error into a {@link VerifyErrorCode}.
 *
 * The Stellar SDK does not expose a stable error class hierarchy that is safe
 * to `instanceof`-check, so we match on well-known substrings of the
 * error message. These patterns are derived from the SDK source and are
 * intentionally conservative: any message that does not match a known pattern
 * falls through to 'UNKNOWN'.
 */
function classifyError(err: unknown): VerifyErrorCode {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();

  // Expired / timebounds
  if (msg.includes('expired') || msg.includes('timebounds') || msg.includes('time bounds')) {
    return 'CHALLENGE_EXPIRED';
  }
  // Signer-related failures
  if (
    msg.includes('no signers') ||
    msg.includes('not signed') ||
    msg.includes('signature') ||
    msg.includes('signer') ||
    msg.includes('multisig') ||
    msg.includes('signed by') ||
    msg.includes('signing key')
  ) {
    return 'WRONG_SIGNER';
  }
  // Domain confusion or web_auth_domain mismatch
  if (
    msg.includes('web_auth_domain') ||
    msg.includes('webauthdomainoperation') ||
    msg.includes('webauthdomainkeyvalue') ||
    msg.includes('home_domain') ||
    msg.includes('homedomain')
  ) {
    return 'WRONG_DOMAIN';
  }
  // XDR parsing / structural invalidity (network passphrase, malformed XDR, …)
  // Also covers memo-type constraint errors ("The transaction has a memo but…",
  // "The transaction's memo must be of type `id`") which the SDK throws as
  // InvalidChallengeError but whose messages contain neither a signer nor a
  // domain keyword.
  if (
    msg.includes('invalid') ||
    msg.includes('parse') ||
    msg.includes('xdr') ||
    msg.includes('network') ||
    msg.includes('passphrase') ||
    msg.includes('hash') ||
    msg.includes('sequence') ||
    msg.includes('source account') ||
    msg.includes('operation') ||
    msg.includes('memo')
  ) {
    return 'INVALID_CHALLENGE';
  }

  return 'UNKNOWN';
}

/**
 * Verifies a signed SEP-10 challenge transaction.
 *
 * @example
 * ```ts
 * import { verifyChallenge } from '@stellar-compliance-kit/sep10-auth';
 *
 * const result = await verifyChallenge(signedChallengeXDR, {
 *   serverAccountId: 'GSERVER...',
 *   homeDomains: 'example.com',
 *   webAuthDomain: 'auth.example.com',
 * });
 *
 * if (!result.valid) {
 *   console.error(result.errorCode, result.error);
 * } else {
 *   console.log('Authenticated as', result.address, 'jti:', result.jti);
 * }
 * ```
 */
export async function verifyChallenge(
  signedTransactionXDR: string,
  options: VerifyChallengeOptions,
): Promise<VerifyResult> {
  if (!isValidStellarAddress(options.serverAccountId)) {
    return {
      valid: false,
      address: '',
      error: `sep10-auth: Invalid serverAccountId: ${options.serverAccountId}`,
      errorCode: 'INVALID_SERVER_ACCOUNT_ID',
    };
  }

  const networkPassphrase = options.networkPassphrase ?? Networks.TESTNET;
  const clockSkewToleranceSec = options.clockSkewToleranceSec ?? 0;
  if (!Number.isFinite(clockSkewToleranceSec) || clockSkewToleranceSec < 0) {
    return {
      valid: false,
      address: '',
      error: `sep10-auth: clockSkewToleranceSec must be a finite, non-negative number, got ${clockSkewToleranceSec}`,
      errorCode: 'INVALID_OPTIONS',
    };
  }
  const homeDomainList = Array.isArray(options.homeDomains)
    ? options.homeDomains
    : [options.homeDomains];
  const webAuthDomains = Array.isArray(options.webAuthDomain)
    ? options.webAuthDomain
    : [options.webAuthDomain];

  try {
    homeDomainList.forEach((d) => assertBareDomain('homeDomains', d));
    webAuthDomains.forEach((d) => assertBareDomain('webAuthDomain', d));
  } catch (error) {
    return {
      valid: false,
      address: '',
      error: (error as Error).message,
      errorCode: 'INVALID_OPTIONS',
    };
  }

  // The underlying check matches against a single webAuthDomain per attempt,
  // so try each candidate in turn and succeed on the first match.
  const nowMs = (options.now ?? Date.now)();
  let lastError: unknown;

  for (const webAuthDomain of webAuthDomains) {
    try {
      const { clientAccountID, tx } = readChallengeTransaction(
        signedTransactionXDR,
        options.serverAccountId,
        networkPassphrase,
        options.homeDomains,
        webAuthDomain,
        nowMs,
        clockSkewToleranceSec,
      );

      // A muxed (M...) client account is signed for by its underlying G... key.
      const isMuxed = clientAccountID.startsWith('M');
      const muxed = isMuxed ? MuxedAccount.fromAddress(clientAccountID, '0') : undefined;
      const baseAccount = muxed ? muxed.baseAccount().accountId() : clientAccountID;

      // ── #762: on-ledger signer / threshold verification ─────────────────────
      // When an accountLoader is supplied, SEP-10 requires the server to load
      // the client account's signers from the ledger and verify that the
      // challenge signatures meet the medium threshold. If the account doesn't
      // exist on the ledger yet, fall back to the master-key check.
      if (options.accountLoader) {
        let account: AccountRecord | null;
        try {
          account = await options.accountLoader(baseAccount);
        } catch (loadError) {
          return {
            valid: false,
            address: '',
            error: `sep10-auth: accountLoader failed: ${loadError instanceof Error ? loadError.message : String(loadError)}`,
            errorCode: 'UNKNOWN',
          };
        }

        if (account) {
          // Account exists on ledger: verify against the on-ledger signer set
          // and the medium threshold.
          verifyChallengeThreshold(
            tx,
            options.serverAccountId,
            account.thresholds.med_threshold,
            account.signers,
          );
        } else {
          // Account doesn't exist on the ledger: fall back to the master-key
          // check (the client's G... address must have signed the challenge).
          verifyChallengeSigners(tx, options.serverAccountId, [baseAccount]);
        }
      } else {
        // No accountLoader: verify against the master key only (original
        // behaviour — safe for single-signer accounts but does not check
        // thresholds or multisig signer sets).
        verifyChallengeSigners(tx, options.serverAccountId, [baseAccount]);
      }

      if (options.expectedMemo !== undefined) {
        const txMemo = encodeMemo(tx.memo);
        const isBinaryMemo = tx.memo.type === 'hash' || tx.memo.type === 'return';
        const matches = isBinaryMemo
          ? txMemo === options.expectedMemo.toLowerCase()
          : txMemo === options.expectedMemo;
        if (!matches) {
          return {
            valid: false,
            address: '',
            error: `sep10-auth: memo mismatch, expected "${options.expectedMemo}" but got "${txMemo}"`,
            errorCode: 'MEMO_MISMATCH',
          };
        }
      }

      const clientDomainOp = tx.operations.find(
        (op): op is Operation.ManageData => op.type === 'manageData' && op.name === 'client_domain',
      );
      const clientDomain = clientDomainOp?.value?.toString();

      return {
        valid: true,
        address: clientAccountID,
        jti: tx.hash().toString('hex'),
        ...(clientDomain ? { clientDomain } : {}),
      };
    } catch (error) {
      lastError = error;
    }
  }

  const errorCode = classifyError(lastError);
  return {
    valid: false,
    address: '',
    error: `sep10-auth: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    errorCode,
  };
}
