import { describe, expect, it } from 'vitest';

import { MAX_AMOUNT_KWACHA } from '@/lib/constants';
import { parseDirectDial } from '@/lib/ussd/parser';

describe('parseDirectDial', () => {
  it('parses a direct dial with merchant and amount', () => {
    expect(parseDirectDial('113*149*4521*250')).toEqual({
      kind: 'direct',
      merchantCode: '4521',
      amount: '250',
    });
  });

  it('strips one optional trailing #', () => {
    expect(parseDirectDial('113*149*4521*250#')).toEqual({
      kind: 'direct',
      merchantCode: '4521',
      amount: '250',
    });
  });

  it('returns menu for the plain dial without a payload', () => {
    expect(parseDirectDial('113*149')).toEqual({ kind: 'menu' });
    expect(parseDirectDial('113*149#')).toEqual({ kind: 'menu' });
  });

  it('rejects a dial with a different prefix', () => {
    expect(parseDirectDial('114*149*4521*250')).toEqual({ kind: 'invalid', reason: 'malformed' });
  });

  it.each(['999*888', '113*150', '113*149##'])(
    'rejects a short or trailing-marker dial that is not the exact menu code (%s)',
    (dial) => {
      expect(parseDirectDial(dial)).toEqual({ kind: 'invalid', reason: 'malformed' });
    },
  );

  it('rejects a missing payload segment', () => {
    expect(parseDirectDial('113*149*4521')).toEqual({ kind: 'invalid', reason: 'malformed' });
  });

  it('rejects an extra payload segment', () => {
    expect(parseDirectDial('113*149*4521*250*1')).toEqual({
      kind: 'invalid',
      reason: 'malformed',
    });
  });

  it('rejects a merchant code that is not four digits', () => {
    expect(parseDirectDial('113*149*451*250')).toEqual({ kind: 'invalid', reason: 'malformed' });
    expect(parseDirectDial('113*149*ABCD*250')).toEqual({ kind: 'invalid', reason: 'malformed' });
  });

  it('rejects a zero amount', () => {
    expect(parseDirectDial('113*149*4521*0')).toEqual({ kind: 'invalid', reason: 'malformed' });
  });

  it.each(['abc', '250.50', ''])('rejects a non-numeric amount (%j)', (amount) => {
    expect(parseDirectDial(`113*149*4521*${amount}`)).toEqual({
      kind: 'invalid',
      reason: 'malformed',
    });
  });

  it('reports an amount above the cap with the merchant context', () => {
    expect(parseDirectDial('113*149*4521*1000000')).toEqual({
      kind: 'invalid',
      reason: 'amount_too_large',
      merchantCode: '4521',
    });
  });

  it('accepts an amount exactly at the cap', () => {
    expect(parseDirectDial(`113*149*4521*${MAX_AMOUNT_KWACHA}`)).toEqual({
      kind: 'direct',
      merchantCode: '4521',
      amount: String(MAX_AMOUNT_KWACHA),
    });
  });

  it('validates the merchant before the amount', () => {
    expect(parseDirectDial('113*149*45*1000000')).toEqual({
      kind: 'invalid',
      reason: 'malformed',
    });
  });

  it('only strips one trailing #', () => {
    expect(parseDirectDial('113*149*4521*250##')).toEqual({
      kind: 'invalid',
      reason: 'malformed',
    });
  });
});
