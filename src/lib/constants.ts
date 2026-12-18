/**
 * Application constants — the single source of truth.
 *
 * No page, component, or route hardcodes these values; import them from here.
 */

export const APP_NAME = 'TessaPay USSD';

// Subscriber entry code shown in the USSD menu.
export const USSD_CODE = '*388*149#';

// Gateway routing prefix used by Ontech.
export const TESSAPAY_USSD_PREFIX = '388*149';

export const CURRENCY = 'ZMW';
export const COUNTRY_CODE = '260'; // Zambia

export const DEFAULT_FEE_KWACHA = 10;
export const MAX_AMOUNT_KWACHA = 999999;
export const SESSION_TTL_SECONDS = 300;

// The MNO rejects a mobile-money PIN prompt while the subscriber's USSD session
// is still open, so the TessaPay call is delayed until the gateway has torn the
// session down. This is the one place to tune that delay.
export const PAYMENT_PROMPT_DELAY_MS = 5000;

// §9.9: failed merchant-code tries allowed per session before it is rejected.
export const MAX_MERCHANT_ATTEMPTS = 5;
