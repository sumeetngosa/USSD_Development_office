import { APP_NAME, CURRENCY, DEFAULT_FEE_KWACHA, USSD_CODE } from '@/lib/constants';

/**
 * §13: all menu copy lives here, one function per screen. No page or route
 * writes its own USSD text, and the app name, dial code, currency and fee come
 * from `src/lib/constants.ts` — never from a literal in this file.
 */

const HEADER = APP_NAME.toUpperCase();

/** Build a screen with the shared header, keeping §13's blank-line rhythm. */
function screen(...lines: string[]): string {
  return [HEADER, '', ...lines].join('\n');
}

function formatKwacha(amount: number): string {
  return `${CURRENCY} ${amount}`;
}

/** Total the subscriber pays: amount plus the fixed fee (§6.5). */
export function paymentTotal(amount: number): number {
  return amount + DEFAULT_FEE_KWACHA;
}

/** §6.4 step 1: welcome menu. */
export function welcomeMenu(): string {
  return screen(
    `Dial ${USSD_CODE} to pay a merchant.`,
    '',
    '1. Pay merchant',
    '2. Check status',
    '0. Exit',
  );
}

/** §6.4 step 2: ask for the four-digit merchant code. */
export function merchantPrompt(): string {
  return screen('Enter merchant code:');
}

/** §6.4 step 3: ask for the amount in the configured currency. */
export function amountPrompt(): string {
  return screen(`Enter amount (${CURRENCY}):`);
}

export interface ConfirmationDetails {
  merchantName: string;
  merchantCode: string;
  amount: number;
}

/** §6.5 / §13: confirmation screen, shared by both entry paths. */
export function confirmationMenu(details: ConfirmationDetails): string {
  const { merchantName, merchantCode, amount } = details;
  const fee = DEFAULT_FEE_KWACHA;

  return screen(
    `Pay ${merchantName} ${formatKwacha(amount)}?`,
    `Merchant: ${merchantCode}`,
    `Fee: ${formatKwacha(fee)}`,
    `Total: ${formatKwacha(paymentTotal(amount))}`,
    '',
    '1. Confirm',
    '2. Change amount',
    '0. Cancel',
  );
}

/** §6.8 / §13: invalid choice, then re-show the current menu. */
export function invalidOptionMenu(menu: string): string {
  return `Invalid option. Try again.\n\n${menu}`;
}

/** §9.8: amount over the cap, then let the subscriber retry. */
export function amountTooLargeMenu(): string {
  return `Amount too large. Try again.\n\n${amountPrompt()}`;
}

/** §6.7: status screen asks for the TessaPay reference. */
export function statusReferencePrompt(): string {
  return screen('Enter transaction reference:');
}

/** §13: success screen, with the reference the subscriber must keep. */
export function paymentSuccessMenu(txnRef: string): string {
  return `Payment initiated.\nClose this prompt and wait for Mobile money prompt\nRef: ${txnRef}\n`;
}

/** §6.6: payment failure, with a retry path. */
export function paymentFailedMenu(): string {
  return screen('Payment failed. Try again.', '', '1. Retry', '0. Cancel');
}
