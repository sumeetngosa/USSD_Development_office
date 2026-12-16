import { z } from 'zod';

import { COUNTRY_CODE, MAX_AMOUNT_KWACHA } from '@/lib/constants';
import type { UssdRequest } from '@/types/ussd';

/**
 * §6.8 / §9.3: every inbound value is validated with Zod before any business
 * logic sees it. Raw `user_input` never leaves this module unvalidated — the
 * callback route passes it through `parseUserInput` (or one of the field
 * parsers below) and only then touches the session state machine.
 */

/** Zambian MSISDN: country code plus nine digits. */
export const msisdnPattern = new RegExp(`^${COUNTRY_CODE}\\d{9}$`);

/** Gateway session ids are opaque tokens, never free-form text. */
const sessionIdPattern = /^[A-Za-z0-9._:-]+$/;

/** USSD keyboards only send digits, `*` and `#`. */
const ussdInputPattern = /^[0-9*#]*$/;

/** TessaPay references are alphanumeric (e.g. `TP123456`). */
const transactionReferencePattern = /^[A-Za-z0-9-]+$/;

export const sessionIdSchema = z
  .string()
  .min(1, 'Session id is required.')
  .max(128, 'Session id is too long.')
  .regex(sessionIdPattern, 'Session id contains invalid characters.');

export const msisdnSchema = z
  .string()
  .regex(msisdnPattern, 'MSISDN must be a Zambian number (260XXXXXXXXX).');

export const ussdInputSchema = z
  .string()
  .max(64, 'USSD input is too long.')
  .regex(ussdInputPattern, 'USSD input may contain only digits, * and #.');

export const gatewayRequestSchema = z.object({
  session_id: sessionIdSchema,
  msisdn: msisdnSchema,
  user_input: ussdInputSchema,
  is_new_request: z.boolean(),
}) satisfies z.ZodType<UssdRequest>;

/** Welcome menu accepts 1 (pay), 2 (status) or 0 (exit). */
export const menuSelectionSchema = z.enum(['0', '1', '2']);

/** Confirmation accepts 1 (confirm), 2 (change amount) or 0 (cancel). */
export const confirmSelectionSchema = z.enum(['1', '2', '0']);

/** §6.8: merchant codes are exactly four digits. */
export const merchantCodeSchema = z
  .string()
  .regex(/^\d{4}$/, 'Merchant code must be exactly 4 digits.');

/**
 * §6.8 / §9.8: positive whole number of kwacha, capped at MAX_AMOUNT_KWACHA.
 * Stored as a string to preserve the gateway's representation.
 */
export const amountSchema = z
  .string()
  .regex(/^\d{1,7}$/, 'Amount must be a whole number.')
  .refine((value) => Number(value) > 0, 'Amount must be greater than zero.')
  .refine((value) => Number(value) <= MAX_AMOUNT_KWACHA, 'Amount too large.');

/** §6.7: transaction reference looked up on the status screen. */
export const transactionReferenceSchema = z
  .string()
  .trim()
  .min(1, 'Transaction reference is required.')
  .max(32, 'Transaction reference is too long.')
  .regex(transactionReferencePattern, 'Transaction reference contains invalid characters.');

export type MenuSelection = z.infer<typeof menuSelectionSchema>;
export type ConfirmSelection = z.infer<typeof confirmSelectionSchema>;
export type GatewayRequest = z.infer<typeof gatewayRequestSchema>;

/**
 * Typed failure for any rejected inbound value. Callers can depend on
 * `instanceof UssdValidationError` instead of string matching a Zod message.
 */
export class UssdValidationError extends Error {
  readonly field: string;
  readonly issues: z.ZodError['issues'];

  constructor(field: string, error: z.ZodError) {
    super(`Invalid USSD ${field} input.`);
    this.name = 'UssdValidationError';
    this.field = field;
    this.issues = error.issues;
  }
}

function parseField<T>(schema: z.ZodType<T>, input: unknown, field: string): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new UssdValidationError(field, result.error);
  }
  return result.data;
}

/** Validate the whole gateway payload; throws `UssdValidationError` on failure. */
export function parseGatewayRequest(input: unknown): UssdRequest {
  return parseField(gatewayRequestSchema, input, 'gateway request');
}

/** Validate raw `user_input` before any business logic sees it. */
export function parseUserInput(input: unknown): string {
  return parseField(ussdInputSchema, input, 'user_input');
}

export function parseMenuSelection(input: unknown): MenuSelection {
  return parseField(menuSelectionSchema, input, 'menu selection');
}

export function parseConfirmSelection(input: unknown): ConfirmSelection {
  return parseField(confirmSelectionSchema, input, 'confirm selection');
}

export function parseMerchantCode(input: unknown): string {
  return parseField(merchantCodeSchema, input, 'merchant code');
}

export function parseAmount(input: unknown): string {
  return parseField(amountSchema, input, 'amount');
}

export function parseTransactionReference(input: unknown): string {
  return parseField(transactionReferenceSchema, input, 'transaction reference');
}
