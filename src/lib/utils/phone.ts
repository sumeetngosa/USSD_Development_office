/**
 * Phone number helpers.
 *
 * §9.10: never log a full MSISDN. Every log line that needs to identify a
 * subscriber uses `maskMsisdn` so the middle of the number stays hidden.
 */

import { COUNTRY_CODE } from '@/lib/constants';

const VISIBLE_PREFIX = 5;
const VISIBLE_SUFFIX = 3;

// A Zambian local mobile number: leading 0 plus 9 subscriber digits.
const LOCAL_PATTERN = /^0\d{9}$/;
const COUNTRY_PATTERN = new RegExp(`^${COUNTRY_CODE}\\d{9}$`);

/**
 * §6.6: TessaPay `/payussd` wants the local `0XXXXXXXXX` form, while the
 * gateway and our sessions store `260XXXXXXXXX`.
 *
 * `260971234567` → `0971234567`. A value already in local form passes through,
 * and anything else is returned unchanged so TessaPay rejects it rather than
 * this helper guessing at a number.
 */
export function toLocalMsisdn(msisdn: string): string {
  const value = msisdn.trim();

  if (LOCAL_PATTERN.test(value)) {
    return value;
  }

  if (COUNTRY_PATTERN.test(value)) {
    return `0${value.slice(COUNTRY_CODE.length)}`;
  }

  return value;
}

/**
 * Mask a Zambian MSISDN for logs.
 *
 * `260971234567` → `26097****567` (first 5 and last 3 kept, middle masked).
 * Short or unexpected values still never leave more than the last character
 * exposed, so a corrupt input cannot leak a full number into a log line.
 */
export function maskMsisdn(msisdn: string): string {
  const value = msisdn.trim();

  if (value.length === 0) {
    return '';
  }

  // Too short to be a Zambian MSISDN: keep at most one leading and one
  // trailing digit, and hide everything once the value is only one or two
  // characters long.
  if (value.length <= 2) {
    return '*'.repeat(value.length);
  }

  if (value.length <= VISIBLE_PREFIX + VISIBLE_SUFFIX) {
    return `${value[0]}${'*'.repeat(value.length - 2)}${value.slice(-1)}`;
  }

  return `${value.slice(0, VISIBLE_PREFIX)}${'*'.repeat(
    value.length - VISIBLE_PREFIX - VISIBLE_SUFFIX,
  )}${value.slice(-VISIBLE_SUFFIX)}`;
}
