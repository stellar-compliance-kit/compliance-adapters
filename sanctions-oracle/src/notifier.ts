/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

/** Redact a Stellar address for notifications: keep only prefix/suffix for correlation. */
export function redactAddress(address: string): string {
  if (address.length <= 8) return '[REDACTED]';
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

/** Redact every address in a list without revealing the original values. */
export function redactAddresses(addresses: readonly string[]): string[] {
  return addresses.map(redactAddress);
}

export interface SyncNotification {
  /** Outcome of the run: clean success, partial write failures, thrown error, or awaiting approval. */
  status: 'success' | 'partial' | 'failure' | 'approval_required';
  timestamp: string;
  checked: number;
  added: string[];
  failed: string[];
  invalid: number;
  removed: number;
  /** Present only for a run that threw. */
  error?: string;
  /** True when the run hit its deadline before finishing all work. */
  deadlineExceeded?: boolean;
  /** True when the run stopped because manual approval is required. */
  approvalRequired?: boolean;
  /** Number of entries awaiting manual approval. */
  approvalRequiredCount?: number;
  /** Threshold above which manual approval is required. */
  approvalThreshold?: number;
  /** Removals that failed, with redacted addresses and the error message. */
  failedRemovals?: Array<{ address: string; error: string }>;
}

export interface SyncNotifier {
  notify(notification: SyncNotification): void | Promise<void>;
}

/** Build the human-readable message for a notification, matching its outcome. */
export function formatNotificationText(notification: SyncNotification): string {
  switch (notification.status) {
    case 'success':
      return `sanctions-oracle sync complete: ${notification.checked} checked, ${notification.added.length} added, ${notification.failed.length} failed, ${notification.removed} removed. Addresses: ${notification.added.join(', ') || 'none'}`;
    case 'partial': {
      const failedRemovals = notification.failedRemovals?.length ?? 0;
      const deadline = notification.deadlineExceeded ? 'yes' : 'no';
      return `sanctions-oracle sync partially complete: ${notification.checked} checked, ${notification.added.length} added, ${notification.failed.length} failed, ${notification.removed} removed, ${failedRemovals} failed removals. Deadline exceeded: ${deadline}.`;
    }
    case 'approval_required': {
      const count = notification.approvalRequiredCount ?? 0;
      const threshold = notification.approvalThreshold;
      const thresholdText = threshold === undefined ? 'unknown' : String(threshold);
      return `sanctions-oracle sync requires manual approval: ${count} entries awaiting approval (threshold ${thresholdText}). Nothing was written.`;
    }
    case 'failure':
      return `sanctions-oracle sync failed: ${notification.error ?? 'unknown error'}`;
  }
}

export interface WebhookNotifierOptions {
  /** Injectable fetch, e.g. for tests or a proxy-aware client. */
  fetchImpl?: typeof fetch;
  /** Extra headers to send with the notification. */
  headers?: Record<string, string>;
}

/**
 * POSTs redacted sync results to a Slack-compatible incoming webhook (or any
 * JSON webhook). Full Stellar addresses are never included in the payload.
 */
export class WebhookNotifier implements SyncNotifier {
  constructor(
    private readonly url: string,
    private readonly options: WebhookNotifierOptions = {},
  ) {}

  async notify(notification: SyncNotification): Promise<void> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const text = formatNotificationText(notification);
    const response = await fetchImpl(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...this.options.headers },
      body: JSON.stringify({ text, ...notification }),
    });
    if (!response.ok) {
      throw new Error(`Notification webhook returned ${response.status}`);
    }
  }
}
