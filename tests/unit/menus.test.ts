import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { APP_NAME, CURRENCY, DEFAULT_FEE_KWACHA, USSD_CODE } from '@/lib/constants';
import {
  amountPrompt,
  amountTooLargeMenu,
  confirmationMenu,
  invalidOptionMenu,
  merchantPrompt,
  paymentFailedMenu,
  paymentSuccessMenu,
  paymentTotal,
  statusReferencePrompt,
  welcomeMenu,
} from '@/lib/ussd/menus';

const HEADER = APP_NAME.toUpperCase();
const MENUS_SOURCE = readFileSync(
  fileURLToPath(new URL('../../src/lib/ussd/menus.ts', import.meta.url)),
  'utf8',
);

describe('welcome menu', () => {
  it('shows the app header, dial code and the three choices', () => {
    const menu = welcomeMenu();

    expect(menu.startsWith(`${HEADER}\n\n`)).toBe(true);
    expect(menu).toContain(USSD_CODE);
    expect(menu).toContain('1. Pay merchant');
    expect(menu).toContain('2. Check status');
    expect(menu).toContain('0. Exit');
  });
});

describe('merchant and amount prompts', () => {
  it('asks for the merchant code', () => {
    expect(merchantPrompt()).toBe(`${HEADER}\n\nEnter merchant code:`);
  });

  it('asks for the amount in the configured currency', () => {
    const prompt = amountPrompt();

    expect(prompt).toContain(`Enter amount (${CURRENCY}):`);
  });
});

describe('confirmation menu', () => {
  it('renders merchant, amount, fee and total from the constants', () => {
    const menu = confirmationMenu({
      merchantName: 'ABC Wholesale',
      merchantCode: '4521',
      amount: 250,
    });

    const expected = [
      HEADER,
      '',
      `Pay ABC Wholesale ${CURRENCY} 250?`,
      'Merchant: 4521',
      `Fee: ${CURRENCY} ${DEFAULT_FEE_KWACHA}`,
      `Total: ${CURRENCY} ${250 + DEFAULT_FEE_KWACHA}`,
      '',
      '1. Confirm',
      '2. Change amount',
      '0. Cancel',
    ].join('\n');

    expect(menu).toBe(expected);
  });

  it('computes the total as amount plus the fixed fee', () => {
    expect(paymentTotal(250)).toBe(250 + DEFAULT_FEE_KWACHA);
    expect(paymentTotal(999999)).toBe(999999 + DEFAULT_FEE_KWACHA);
  });
});

describe('error and status screens', () => {
  it('re-shows the menu after an invalid option', () => {
    expect(invalidOptionMenu('CURRENT MENU')).toBe('Invalid option. Try again.\n\nCURRENT MENU');
  });

  it('re-prompts for the amount when it is over the cap', () => {
    const menu = amountTooLargeMenu();

    expect(menu.startsWith('Amount too large. Try again.\n\n')).toBe(true);
    expect(menu).toContain(amountPrompt());
  });

  it('asks for the transaction reference on the status path', () => {
    expect(statusReferencePrompt()).toContain('Enter transaction reference:');
  });
});

describe('payment screens', () => {
  it('shows the reference on success', () => {
    const menu = paymentSuccessMenu('TP123456');

    expect(menu).toBe(
      'Payment initiated.\nClose this prompt and wait for Mobile money prompt\nRef: TP123456\n',
    );
  });

  it('offers a retry when payment fails', () => {
    const menu = paymentFailedMenu();

    expect(menu).toContain('Payment failed. Try again.');
    expect(menu).toContain('1. Retry');
    expect(menu).toContain('0. Cancel');
  });
});

describe('menu copy is not hardcoded', () => {
  it('imports the app name, dial code, currency and fee from constants', () => {
    expect(MENUS_SOURCE).toContain('APP_NAME');
    expect(MENUS_SOURCE).toContain('USSD_CODE');
    expect(MENUS_SOURCE).toContain('CURRENCY');
    expect(MENUS_SOURCE).toContain('DEFAULT_FEE_KWACHA');
  });

  it('contains no literal app name, dial code, currency or fee', () => {
    expect(MENUS_SOURCE).not.toContain('TessaPay USSD');
    expect(MENUS_SOURCE).not.toContain(USSD_CODE);
    expect(MENUS_SOURCE).not.toContain(CURRENCY);
    expect(MENUS_SOURCE).not.toMatch(/['"`]10['"`]/);
  });
});
