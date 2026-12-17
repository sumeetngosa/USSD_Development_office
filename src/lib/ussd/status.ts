/**
 * §6.7 payment-status seam.
 *
 * The TessaPay status endpoint is TBD and out of scope for Phase 3 (§12), so
 * this returns a typed "unavailable" result: no network call, no logging, and
 * the reference is not used beyond the signature. The real API client replaces
 * this body later without changing the call site.
 */
export type PaymentStatusResult = { kind: 'unavailable' };

export async function checkPaymentStatus(reference: string): Promise<PaymentStatusResult> {
  void reference;
  return { kind: 'unavailable' };
}
