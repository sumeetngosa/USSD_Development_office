import { expect, test, type APIRequestContext } from '@playwright/test';

/**
 * End-to-end coverage for §2/§6.4/§6.5/§6.7/§6.8/§9.9 against the real
 * callback route. Payment confirmation (input `1` at the confirmation screen)
 * is deliberately never driven here: it would call the live TessaPay endpoint.
 *
 * §9.1: the app allowlists `ONTECH_GATEWAY_IPS`, and Playwright sends that
 * address as `x-forwarded-for` (see playwright.config.ts).
 */

const CALLBACK = '/api/ussd/callback';

interface Identity {
  session_id: string;
  msisdn: string;
}

interface UssdResponse {
  response_string: string;
  continue_session: boolean;
}

let identityCount = 0;

/** Unique per test and per run so sessions from earlier runs cannot collide. */
function newIdentity(): Identity {
  identityCount += 1;
  const stamp = Date.now().toString().slice(-6);
  const suffix = String(identityCount).padStart(2, '0');

  return {
    session_id: `e2e-${stamp}-${suffix}`,
    // 260 + 9 digits: "9" + six timestamp digits + two counter digits.
    msisdn: `2609${stamp}${suffix}`,
  };
}

async function send(
  request: APIRequestContext,
  identity: Identity,
  user_input: string,
  is_new_request: boolean,
): Promise<UssdResponse> {
  const response = await request.post(CALLBACK, {
    data: {
      session_id: identity.session_id,
      msisdn: identity.msisdn,
      user_input,
      is_new_request,
    },
  });

  expect(response.status()).toBe(200);

  const body = (await response.json()) as UssdResponse;
  expect(typeof body.response_string).toBe('string');
  expect(typeof body.continue_session).toBe('boolean');

  return body;
}

/** The menu dial followed by `input`, then open the merchant prompt. */
async function openMerchantPrompt(request: APIRequestContext, identity: Identity) {
  const welcome = await send(request, identity, '388*149', true);
  expect(welcome.response_string).toContain('1. Pay merchant');

  const prompt = await send(request, identity, '1', false);
  expect(prompt.response_string).toContain('Enter merchant code:');

  return prompt;
}

/** Menu dial → merchant `4521` → amount prompt. */
async function openAmountPrompt(request: APIRequestContext, identity: Identity) {
  await openMerchantPrompt(request, identity);

  const amount = await send(request, identity, '4521', false);
  expect(amount.response_string).toContain('Enter amount:');

  return amount;
}

function expectConfirmation(body: UssdResponse, amount: number, total: number) {
  expect(body.continue_session).toBe(true);
  expect(body.response_string).toContain('ABC Wholesale');
  expect(body.response_string).toContain(`K${amount}`);
  expect(body.response_string).toContain('Merchant: 4521');
  expect(body.response_string).toContain('Fee: K10');
  expect(body.response_string).toContain(`Total: K${total}`);
  expect(body.response_string).toContain('1. Confirm');
  expect(body.response_string).toContain('2. Change amount');
  expect(body.response_string).toContain('0. Cancel');
}

test.describe('direct dial (§6.3, §6.5)', () => {
  test('opens the confirmation screen with merchant, amount, fee and total', async ({ request }) => {
    const identity = newIdentity();

    const confirmation = await send(request, identity, '388*149*4521*250', true);

    expectConfirmation(confirmation, 250, 260);
  });

  test('rejects an unknown merchant with the invalid-option welcome', async ({ request }) => {
    const identity = newIdentity();

    const response = await send(request, identity, '388*149*9999*250', true);

    expect(response.continue_session).toBe(true);
    expect(response.response_string).toContain('Invalid option. Try again.');
    expect(response.response_string).toContain('1. Pay merchant');
  });
});

test.describe('menu dial (§6.4, §6.5)', () => {
  test('walks welcome → merchant → amount → confirmation → change → cancel', async ({
    request,
  }) => {
    const identity = newIdentity();

    const welcome = await send(request, identity, '388*149', true);
    expect(welcome.continue_session).toBe(true);
    // The opening dial must show the plain welcome, not the §6.8 notice.
    expect(welcome.response_string).not.toContain('Invalid option');
    expect(welcome.response_string).toContain('1. Pay merchant');
    expect(welcome.response_string).toContain('2. Check status');
    expect(welcome.response_string).toContain('0. Exit');

    const merchant = await send(request, identity, '1', false);
    expect(merchant.continue_session).toBe(true);
    expect(merchant.response_string).toContain('Enter merchant code:');

    const amount = await send(request, identity, '4521', false);
    expect(amount.continue_session).toBe(true);
    expect(amount.response_string).toContain('Enter amount:');

    const confirmation = await send(request, identity, '250', false);
    expectConfirmation(confirmation, 250, 260);

    const change = await send(request, identity, '2', false);
    expect(change.continue_session).toBe(true);
    expect(change.response_string).toContain('Enter amount:');

    const again = await send(request, identity, '250', false);
    expectConfirmation(again, 250, 260);

    const cancelled = await send(request, identity, '0', false);
    expect(cancelled.continue_session).toBe(false);
    expect(cancelled.response_string).toContain('Session cancelled.');
    expect(cancelled.response_string).toContain('No payment was made.');
  });

  test('rejects a malformed merchant code and keeps the merchant prompt', async ({ request }) => {
    const identity = newIdentity();
    await openMerchantPrompt(request, identity);

    const response = await send(request, identity, '45', false);

    expect(response.continue_session).toBe(true);
    expect(response.response_string).toContain('Invalid option. Try again.');
    expect(response.response_string).toContain('Enter merchant code:');
  });

  test('caps the amount, reports it and stays at the amount step', async ({ request }) => {
    const identity = newIdentity();
    await openAmountPrompt(request, identity);

    const tooLarge = await send(request, identity, '1000000', false);
    expect(tooLarge.continue_session).toBe(true);
    expect(tooLarge.response_string).toContain('Amount too large. Try again.');
    expect(tooLarge.response_string).toContain('Enter amount:');

    const confirmation = await send(request, identity, '250', false);
    expectConfirmation(confirmation, 250, 260);
  });

  test('ends the session on the sixth failed merchant code (§9.9)', async ({ request }) => {
    const identity = newIdentity();
    await openMerchantPrompt(request, identity);

    for (const code of ['1111', '2222', '3333', '4444', '5555']) {
      const failed = await send(request, identity, code, false);
      expect(failed.continue_session).toBe(true);
      expect(failed.response_string).toContain('Invalid option. Try again.');
      expect(failed.response_string).toContain('Enter merchant code:');
    }

    const terminal = await send(request, identity, '6666', false);
    expect(terminal.continue_session).toBe(false);
    expect(terminal.response_string).toContain('Too many invalid merchant codes.');
    expect(terminal.response_string).toContain('Session ended.');
  });
});

test.describe('status path (§6.7)', () => {
  test('asks for a reference and ends on the status-unavailable stub', async ({ request }) => {
    const identity = newIdentity();

    await send(request, identity, '388*149', true);
    const prompt = await send(request, identity, '2', false);
    expect(prompt.continue_session).toBe(true);
    expect(prompt.response_string).toContain('Enter transaction reference:');

    const result = await send(request, identity, '123456', false);
    expect(result.continue_session).toBe(false);
    expect(result.response_string).toContain('Status check is not available yet.');
    expect(result.response_string).toContain('Please try again later.');
  });
});

test.describe('replay protection (§9.5)', () => {
  test('returns the stored response instead of processing the input again', async ({
    request,
  }) => {
    const identity = newIdentity();

    await send(request, identity, '388*149', true);

    // `1` advances welcome → merchant. Replaying it must not be processed as a
    // merchant code (which would return "Invalid option. Try again.").
    const first = await send(request, identity, '1', false);
    expect(first.continue_session).toBe(true);
    expect(first.response_string).toContain('Enter merchant code:');
    expect(first.response_string).not.toContain('Invalid option. Try again.');

    const replayed = await send(request, identity, '1', false);
    expect(replayed.response_string).toBe(first.response_string);
    expect(replayed.continue_session).toBe(first.continue_session);

    // The session still sits on `merchant`: a genuine merchant code advances.
    const advance = await send(request, identity, '4521', false);
    expect(advance.continue_session).toBe(true);
    expect(advance.response_string).toContain('Enter amount:');
  });
});
