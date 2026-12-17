import { describe, expect, it } from 'vitest';

import { createTxnRef } from '@/lib/ussd/txn-ref';

describe('createTxnRef', () => {
  it('returns 32 lowercase hex characters', () => {
    expect(createTxnRef()).toMatch(/^[0-9a-f]{32}$/);
  });

  it('is unique across payment attempts', () => {
    const references = new Set(Array.from({ length: 1000 }, () => createTxnRef()));

    expect(references.size).toBe(1000);
  });
});
