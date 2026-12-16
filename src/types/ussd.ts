/**
 * Shared USSD contract — the one definition.
 *
 * Everyone imports these types from `@/types/ussd`; nobody redefines them.
 */

// Gateway request (from Ontech)
export interface UssdRequest {
  session_id: string;
  msisdn: string;
  user_input: string;
  is_new_request: boolean;
}

// Our response (to gateway)
export interface UssdResponse {
  response_string: string;
  continue_session: boolean;
}

// Internal session state
export type UssdStep =
  | 'welcome'
  | 'merchant'
  | 'amount'
  | 'confirm'
  | 'status_ref'
  | 'complete';

export interface UssdSession {
  session_id: string;
  msisdn: string;
  step: UssdStep;
  entry_path: 'direct' | 'menu';
  merchant_code?: string;
  amount?: string;
  account_number?: string;
  txn_ref?: string;
  created_at: string;
  updated_at: string;
}
