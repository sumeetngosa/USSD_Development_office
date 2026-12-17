import { randomUUID } from 'node:crypto';

/**
 * §6.6: unique per-attempt id for TessaPay's `metadata.txn`.
 *
 * A UUID without hyphens: 32 hex characters, unique without any PII (no
 * msisdn, session id or timestamp-derived value).
 */
export function createTxnRef(): string {
  return randomUUID().replace(/-/g, '');
}
