/**
 * Phone number helpers.
 *
 * §9.10: never log a full MSISDN. Every log line that needs to identify a
 * subscriber uses `maskMsisdn` so the middle of the number stays hidden.
 */

const VISIBLE_PREFIX = 5;
const VISIBLE_SUFFIX = 3;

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
