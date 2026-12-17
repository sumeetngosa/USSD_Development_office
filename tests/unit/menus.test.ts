import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { APP_NAME, DEFAULT_FEE_KWACHA, USSD_CODE } from '@/lib/constants';
import {
  amountPrompt,
  amountTooLargeMenu,
  cancelledMenu,
  confirmationMenu,
  invalidOptionMenu,
  KWACHA_SYMBOL,
  merchantPrompt,
  paymentFailedMenu,
  paymentSuccessMenu,
  paymentTotal,
  serviceErrorMenu,
  statusReferencePrompt,
  statusUnavailableMenu,
  tooManyAttemptsMenu,
  tooManySessionsMenu,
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

  it('asks for the amount with §6.4 wording', () => {
    const prompt = amountPrompt();

    expect(prompt).toBe(`${HEADER}\n\nEnter amount:`);
    expect(prompt).not.toContain('ZMW');
    expect(prompt).not.toContain(KWACHA_SYMBOL);
  });
});

describe('confirmation menu', () => {
  it('renders the §13 confirmation copy with the kwacha symbol', () => {
    const menu = confirmationMenu({
      merchantName: 'ABC Wholesale',
      merchantCode: '4521',
      amount: 250,
    });

    const expected = [
      HEADER,
      '',
      'Pay ABC Wholesale K250?',
      'Merchant: 4521',
      'Fee: K10',
      'Total: K260',
      '',
      '1. Confirm',
      '2. Change amount',
      '0. Cancel',
    ].join('\n');

    expect(menu).toBe(expected);
    expect(menu).not.toContain('ZMW');
  });

  it('uses the display symbol, not the ISO code, for every money line', () => {
    expect(KWACHA_SYMBOL).toBe('K');

    const menu = confirmationMenu({
      merchantName: 'ABC Wholesale',
      merchantCode: '4521',
      amount: 250,
    });

    expect(menu).toContain('K250');
    expect(menu).toContain('K10');
    expect(menu).toContain('K260');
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

  it('ends the session when payment fails', () => {
    const menu = paymentFailedMenu();

    expect(menu).toBe('Payment failed. Try again.');
    expect(menu.startsWith(HEADER)).toBe(false);
    expect(menu).not.toContain('1. Retry');
    expect(menu).not.toContain('0. Cancel');
  });
});

describe('terminal screens', () => {
  it('closes a cancelled session', () => {
    expect(cancelledMenu()).toBe('Session cancelled.\n\nNo payment was made.');
  });

  it('closes the fourth concurrent session', () => {
    expect(tooManySessionsMenu()).toBe(
      'Too many open sessions.\n\nPlease try again in a few minutes.',
    );
  });

  it('closes on an unexpected server error', () => {
    expect(serviceErrorMenu()).toBe('Service unavailable.\n\nPlease try again.');
  });

  it('ends the session after too many invalid merchant codes', () => {
    expect(tooManyAttemptsMenu()).toBe('Too many invalid merchant codes.\n\nSession ended.');
    expect(tooManyAttemptsMenu().startsWith(HEADER)).toBe(false);
  });

  it('closes the status path while the status API is unavailable', () => {
    expect(statusUnavailableMenu()).toBe(
      'Status check is not available yet.\n\nPlease try again later.',
    );
    expect(statusUnavailableMenu().startsWith(HEADER)).toBe(false);
  });
});

describe('menu copy is not hardcoded', () => {
  it('imports the app name, dial code and fee from constants', () => {
    expect(MENUS_SOURCE).toContain('APP_NAME');
    expect(MENUS_SOURCE).toContain('USSD_CODE');
    expect(MENUS_SOURCE).toContain('DEFAULT_FEE_KWACHA');
  });

  it('defines the display symbol once', () => {
    const definitions = MENUS_SOURCE.match(/const KWACHA_SYMBOL\s*=/g) ?? [];

    expect(definitions).toHaveLength(1);
  });

  it('contains no literal app name, dial code, ISO currency or fee', () => {
    expect(MENUS_SOURCE).not.toContain('TessaPay USSD');
    expect(MENUS_SOURCE).not.toContain(USSD_CODE);
    expect(MENUS_SOURCE).not.toContain('ZMW');
    expect(MENUS_SOURCE).not.toMatch(/['"`]10['"`]/);
  });
});
