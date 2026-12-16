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
 * Fail closed: false when the env list is missing/empty, the client IP is
 * missing or malformed, or it is not IPv4. Entries that are malformed simply
 * cannot match; the request is still rejected unless another entry matches.
 */
export function isGatewayIp(ip: string | null | undefined): boolean {
  if (!ip) {
    return false;
  }

  const target = parseIpv4(ip);
  if (target === null) {
    return false;
  }

  const configured = process.env.ONTECH_GATEWAY_IPS;
  if (!configured || !configured.trim()) {
    return false;
  }

  return configured
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .some((entry) => matchesEntry(target, entry));
}
