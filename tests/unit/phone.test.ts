import { describe, expect, it } from 'vitest';

import { maskMsisdn, toLocalMsisdn } from '@/lib/utils/phone';

describe('maskMsisdn', () => {
  it('masks the middle of a Zambian MSISDN', () => {
    expect(maskMsisdn('260971234567')).toBe('26097****567');
  });

  it('keeps the first 5 and last 3 characters and masks the rest', () => {
    const msisdn = '260971234567';
    const masked = maskMsisdn(msisdn);

    expect(masked).toHaveLength(msisdn.length);
    expect(masked.slice(0, 5)).toBe(msisdn.slice(0, 5));
    expect(masked.slice(-3)).toBe(msisdn.slice(-3));
    expect(masked.slice(5, -3)).toBe('*'.repeat(msisdn.length - 8));
  });

  it('never contains the unmasked middle of the number', () => {
    const masked = maskMsisdn('260971234567');

    expect(masked).not.toContain('1234');
    expect(masked).not.toContain('971234');
  });

  it('trims surrounding whitespace before masking', () => {
    expect(maskMsisdn('  260971234567  ')).toBe('26097****567');
  });

  it('masks short values without exposing the whole number', () => {
    expect(maskMsisdn('')).toBe('');
    expect(maskMsisdn('1')).toBe('*');
    expect(maskMsisdn('12')).toBe('**');
    expect(maskMsisdn('123')).toBe('1*3');
    expect(maskMsisdn('12345678')).toBe('1******8');
  });

  it('masks longer values consistently', () => {
    expect(maskMsisdn('26097123456789')).toBe('26097******789');
  });
});

describe('toLocalMsisdn', () => {
  it('converts a 260 MSISDN to the local 0 form TessaPay expects', () => {
    expect(toLocalMsisdn('260971234567')).toBe('0971234567');
  });

  it('passes through a value already in local form', () => {
    expect(toLocalMsisdn('0971234567')).toBe('0971234567');
  });

  it('trims whitespace before converting', () => {
    expect(toLocalMsisdn('  260971234567  ')).toBe('0971234567');
    expect(toLocalMsisdn('  0971234567  ')).toBe('0971234567');
  });

  it('returns a malformed value unchanged for TessaPay to reject', () => {
    expect(toLocalMsisdn('26097123456')).toBe('26097123456');
    expect(toLocalMsisdn('09712345678')).toBe('09712345678');
    expect(toLocalMsisdn('not-a-number')).toBe('not-a-number');
    expect(toLocalMsisdn('')).toBe('');
  });
});
