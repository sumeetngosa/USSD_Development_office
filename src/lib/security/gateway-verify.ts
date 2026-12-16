/**
 * Gateway IP verification (§9.1).
 *
 * Ontech's gateway addresses are configured as a comma-separated list of exact
 * IPv4 addresses and IPv4 CIDR ranges in `ONTECH_GATEWAY_IPS`. This module is
 * intentionally dependency-free and fail-closed: anything it cannot positively
 * verify is rejected.
 */

function parseIpv4(value: string): number | null {
  const parts = value.split('.');
  if (parts.length !== 4) {
    return null;
  }

  let result = 0;
  for (const part of parts) {
    // `0` or a 1-3 digit number without leading zeros.
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) {
      return null;
    }
    const octet = Number(part);
    if (octet > 255) {
      return null;
    }
    result = result * 256 + octet;
  }

  return result >>> 0;
}

function ipv4InCidr(target: number, base: number, prefix: number): boolean {
  if (prefix === 0) {
    return true;
  }
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  return (target & mask) >>> 0 === (base & mask) >>> 0;
}

function matchesEntry(target: number, entry: string): boolean {
  const parts = entry.split('/');
  if (parts.length > 2) {
    return false;
  }

  const base = parseIpv4(parts[0]);
  if (base === null) {
    return false;
  }

  if (parts.length === 1) {
    return target === base;
  }

  const prefixText = parts[1];
  if (!/^(?:0|[1-9]|[12]\d|3[0-2])$/.test(prefixText)) {
    return false;
  }

  const prefix = Number(prefixText);
  return ipv4InCidr(target, base, prefix);
}

/**
 * First hop from `x-forwarded-for`, otherwise `x-real-ip`. Returns null when
 * neither header carries a value.
 */
export function getClientIp(request: Request): string | null {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) {
      return first;
    }
  }

  const realIp = request.headers.get('x-real-ip')?.trim();
  return realIp ? realIp : null;
}

/**
 * Vercel previews run with `NODE_ENV === 'production'` too, so `NODE_ENV`
 * alone cannot tell a preview from production. `VERCEL_ENV` is authoritative
 * when set: `preview` for a preview deployment, `production` for production.
 * Self-hosted deployments have no `VERCEL_ENV`, so `NODE_ENV` decides.
 */
function isProductionRuntime(): boolean {
  const vercelEnv = process.env.VERCEL_ENV;
  if (vercelEnv && vercelEnv.trim() !== '') {
    return vercelEnv.trim() === 'production';
  }
  return process.env.NODE_ENV === 'production';
}

/** Why a gateway request was rejected; surfaced in logs and unit tests. */
export type GatewayRejectionReason =
  | 'gateway_ip_unconfigured'
  | 'bypass_disabled'
  | 'production'
  | 'ip_mismatch';

export interface GatewayCheckResult {
  allowed: boolean;
  /** True only when the request was let in by the unverified preview bypass. */
  unverified: boolean;
  /** Empty when allowed; otherwise every reason the request was rejected. */
  reasons: GatewayRejectionReason[];
}

/**
 * Fail closed: false when the env list is missing/empty, the client IP is
 * missing or malformed, or it is not IPv4. Entries that are malformed simply
 * cannot match; the request is still rejected unless another entry matches.
 *
 * The single exception is the opt-in preview bypass: when no allowlist is
 * configured, `USSD_ALLOW_UNVERIFIED_GATEWAY === 'true'`, and the runtime is
 * not production, the request is accepted and logged as unverified. A
 * configured allowlist always wins and is never bypassed, and production
 * always stays fail-closed. This module never handles an MSISDN, so nothing
 * here can log one.
 */
export function checkGatewayIp(ip: string | null | undefined): GatewayCheckResult {
  const configured = process.env.ONTECH_GATEWAY_IPS;
  const unverifiedRequested = process.env.USSD_ALLOW_UNVERIFIED_GATEWAY === 'true';
  const production = isProductionRuntime();

  if (unverifiedRequested && production) {
    console.error(
      '[gateway-verify] Rejected unverified request: production. USSD_ALLOW_UNVERIFIED_GATEWAY is ignored in production.',
    );
  }

  if (!configured || !configured.trim()) {
    if (unverifiedRequested && !production) {
      console.warn(
        '[gateway-verify] Accepting unverified request: ONTECH_GATEWAY_IPS is unset and USSD_ALLOW_UNVERIFIED_GATEWAY=true outside production.',
      );
      return { allowed: true, unverified: true, reasons: [] };
    }

    if (unverifiedRequested) {
      return {
        allowed: false,
        unverified: false,
        reasons: ['gateway_ip_unconfigured', 'production'],
      };
    }

    console.warn(
      '[gateway-verify] Rejected unverified request: gateway_ip_unconfigured, bypass_disabled.',
    );
    return {
      allowed: false,
      unverified: false,
      reasons: ['gateway_ip_unconfigured', 'bypass_disabled'],
    };
  }

  if (!ip) {
    console.warn('[gateway-verify] Rejected gateway request: ip_mismatch (missing client IP).');
    return { allowed: false, unverified: false, reasons: ['ip_mismatch'] };
  }

  const target = parseIpv4(ip);
  if (target === null) {
    console.warn('[gateway-verify] Rejected gateway request: ip_mismatch (malformed client IP).');
    return { allowed: false, unverified: false, reasons: ['ip_mismatch'] };
  }

  const matched = configured
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .some((entry) => matchesEntry(target, entry));

  if (!matched) {
    console.warn('[gateway-verify] Rejected gateway request: ip_mismatch.');
    return { allowed: false, unverified: false, reasons: ['ip_mismatch'] };
  }

  return { allowed: true, unverified: false, reasons: [] };
}

/** Boolean guard used by the callback route; same signature as before. */
export function isGatewayIp(ip: string | null | undefined): boolean {
  return checkGatewayIp(ip).allowed;
}
