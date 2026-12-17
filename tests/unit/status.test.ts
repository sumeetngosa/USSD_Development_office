import { afterEach, describe, expect, it, vi } from 'vitest';

import { checkPaymentStatus } from '@/lib/ussd/status';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('checkPaymentStatus', () => {
  it('returns unavailable for any reference', async () => {
    await expect(checkPaymentStatus('TP123456')).resolves.toEqual({ kind: 'unavailable' });
  });

  it('returns unavailable for an empty reference', async () => {
    await expect(checkPaymentStatus('')).resolves.toEqual({ kind: 'unavailable' });
  });

  it('makes no network call and logs nothing', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const infoSpy = vi.spyOn(console, 'info');
    const errorSpy = vi.spyOn(console, 'error');

    await checkPaymentStatus('TP123456');

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
