import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { checkGatewayIp, getClientIp, isGatewayIp } from '@/lib/security/gateway-verify';

const ENV_KEYS = [
  'ONTECH_GATEWAY_IPS',
  'USSD_ALLOW_UNVERIFIED_GATEWAY',
  'VERCEL_ENV',
  'NODE_ENV',
] as const;

// `NODE_ENV` is declared read-only on ProcessEnv; a writable view lets the
// tests stub it without a per-property cast.
const ENV = process.env as Record<string, string | undefined>;

const ORIGINAL_ENV: Record<(typeof ENV_KEYS)[number], string | undefined> = {
  ONTECH_GATEWAY_IPS: process.env.ONTECH_GATEWAY_IPS,
  USSD_ALLOW_UNVERIFIED_GATEWAY: process.env.USSD_ALLOW_UNVERIFIED_GATEWAY,
  VERCEL_ENV: process.env.VERCEL_ENV,
  NODE_ENV: process.env.NODE_ENV,
};

function setEnv(key: (typeof ENV_KEYS)[number], value: string | undefined): void {
  if (value === undefined) {
    delete ENV[key];
  } else {
    ENV[key] = value;
  }
}

function setGatewayIps(value: string): void {
  setEnv('ONTECH_GATEWAY_IPS', value);
}

function setRuntime(vercelEnv: string | undefined, nodeEnv: string | undefined): void {
  setEnv('VERCEL_ENV', vercelEnv);
  setEnv('NODE_ENV', nodeEnv);
}

function makeRequest(headers: Record<string, string>): Request {
  return new Request('https://example.test/api/ussd/callback', { headers });
}

beforeEach(() => {
  for (const key of ENV_KEYS) {
    setEnv(key, undefined);
  }
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    setEnv(key, ORIGINAL_ENV[key]);
  }
  vi.restoreAllMocks();
});

describe('getClientIp', () => {
  it('takes the first hop from x-forwarded-for', () => {
    const request = makeRequest({
      'x-forwarded-for': '203.0.113.7, 10.0.0.1',
      'x-real-ip': '198.51.100.9',
    });
    expect(getClientIp(request)).toBe('203.0.113.7');
  });

  it('falls back to x-real-ip when x-forwarded-for is blank', () => {
    const request = makeRequest({
      'x-forwarded-for': '  , 10.0.0.1',
      'x-real-ip': ' 198.51.100.9 ',
    });
    expect(getClientIp(request)).toBe('198.51.100.9');
  });

  it('returns null when neither header is present', () => {
    expect(getClientIp(makeRequest({}))).toBeNull();
  });
});

describe('isGatewayIp', () => {
  it('matches exact IPv4 addresses', () => {
    setGatewayIps('203.0.113.7,198.51.100.9');
    expect(isGatewayIp('203.0.113.7')).toBe(true);
    expect(isGatewayIp('198.51.100.9')).toBe(true);
    expect(isGatewayIp('203.0.113.8')).toBe(false);
  });

  it('matches inside and outside an IPv4 CIDR range', () => {
    setGatewayIps('203.0.113.0/24');
    expect(isGatewayIp('203.0.113.0')).toBe(true);
    expect(isGatewayIp('203.0.113.255')).toBe(true);
    expect(isGatewayIp('203.0.114.1')).toBe(false);
  });

  it('supports /32 and /0 prefixes', () => {
    setGatewayIps('203.0.113.7/32');
    expect(isGatewayIp('203.0.113.7')).toBe(true);
    expect(isGatewayIp('203.0.113.8')).toBe(false);

    setGatewayIps('0.0.0.0/0');
    expect(isGatewayIp('8.8.8.8')).toBe(true);
  });

  it('ignores malformed entries but still matches valid ones', () => {
    setGatewayIps(' ,not-an-ip, 203.0.113.0/24 , 198.51.100.0/xx ');
    expect(isGatewayIp('203.0.113.7')).toBe(true);
    expect(isGatewayIp('198.51.100.1')).toBe(false);
  });

  it('rejects out-of-range prefixes', () => {
    setGatewayIps('203.0.113.0/33');
    expect(isGatewayIp('203.0.113.7')).toBe(false);
  });

  it('fails closed when the env list is missing or empty', () => {
    expect(isGatewayIp('203.0.113.7')).toBe(false);
    setGatewayIps('   ');
    expect(isGatewayIp('203.0.113.7')).toBe(false);
  });

  it('fails closed on a missing or malformed client IP', () => {
    setGatewayIps('0.0.0.0/0');
    expect(isGatewayIp(null)).toBe(false);
    expect(isGatewayIp(undefined)).toBe(false);
    expect(isGatewayIp('')).toBe(false);
    expect(isGatewayIp('999.1.1.1')).toBe(false);
    expect(isGatewayIp('1.2.3')).toBe(false);
    expect(isGatewayIp('1.2.3.4.5')).toBe(false);
    expect(isGatewayIp('01.2.3.4')).toBe(false);
    expect(isGatewayIp('::1')).toBe(false);
  });
});

describe('isGatewayIp unverified preview mode', () => {
  it('stays fail-closed with an unset allowlist, no flag, and a preview runtime', () => {
    setRuntime('preview', 'production');
    expect(isGatewayIp('203.0.113.7')).toBe(false);
  });

  it('accepts on Vercel Preview when the flag is true, even with NODE_ENV=production', () => {
    setRuntime('preview', 'production');
    setEnv('USSD_ALLOW_UNVERIFIED_GATEWAY', 'true');
    expect(isGatewayIp('203.0.113.7')).toBe(true);
  });

  it('rejects on Vercel Production even when the flag is true', () => {
    setRuntime('production', 'production');
    setEnv('USSD_ALLOW_UNVERIFIED_GATEWAY', 'true');
    expect(isGatewayIp('203.0.113.7')).toBe(false);
  });

  it('rejects on self-hosted production (VERCEL_ENV unset, NODE_ENV=production) even when the flag is true', () => {
    setRuntime(undefined, 'production');
    setEnv('USSD_ALLOW_UNVERIFIED_GATEWAY', 'true');
    expect(isGatewayIp('203.0.113.7')).toBe(false);
  });

  it('accepts local development when the flag is true and both runtimes are non-production', () => {
    setRuntime(undefined, 'development');
    setEnv('USSD_ALLOW_UNVERIFIED_GATEWAY', 'true');
    expect(isGatewayIp('203.0.113.7')).toBe(true);
  });

  it('never bypasses a configured allowlist with a non-matching IP, even with the flag on', () => {
    setGatewayIps('203.0.113.0/24');
    setRuntime('preview', 'production');
    setEnv('USSD_ALLOW_UNVERIFIED_GATEWAY', 'true');
    expect(isGatewayIp('198.51.100.9')).toBe(false);
  });

  it('matches a configured allowlist regardless of the flag', () => {
    setGatewayIps('203.0.113.0/24');
    setRuntime('preview', 'production');

    setEnv('USSD_ALLOW_UNVERIFIED_GATEWAY', 'true');
    expect(isGatewayIp('203.0.113.7')).toBe(true);

    setEnv('USSD_ALLOW_UNVERIFIED_GATEWAY', 'false');
    expect(isGatewayIp('203.0.113.7')).toBe(true);
  });

  it('only treats the exact string "true" as the flag being set', () => {
    setRuntime('preview', 'production');
    for (const value of ['TRUE', 'True', '1', 'yes', ' true ']) {
      setEnv('USSD_ALLOW_UNVERIFIED_GATEWAY', value);
      expect(isGatewayIp('203.0.113.7')).toBe(false);
    }
  });

  it('treats an empty VERCEL_ENV as unset and falls back to NODE_ENV', () => {
    setEnv('USSD_ALLOW_UNVERIFIED_GATEWAY', 'true');

    setRuntime('', 'production');
    expect(isGatewayIp('203.0.113.7')).toBe(false);

    setRuntime('', 'development');
    expect(isGatewayIp('203.0.113.7')).toBe(true);
  });

  it('accepts an unverified request even when the client IP is unknown', () => {
    setRuntime('preview', 'production');
    setEnv('USSD_ALLOW_UNVERIFIED_GATEWAY', 'true');
    expect(isGatewayIp(null)).toBe(true);
    expect(isGatewayIp(undefined)).toBe(true);
  });

  it('logs exactly one warning naming the request unverified when it activates', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setRuntime('preview', 'production');
    setEnv('USSD_ALLOW_UNVERIFIED_GATEWAY', 'true');

    expect(isGatewayIp('203.0.113.7')).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('unverified');
  });

  it('logs an error and stays fail-closed when the flag is true in production', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    setRuntime('production', 'production');
    setEnv('USSD_ALLOW_UNVERIFIED_GATEWAY', 'true');

    expect(isGatewayIp('203.0.113.7')).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]?.[0])).toContain('production');
  });

  it('logs the ignored-flag error in production even when an allowlist is configured', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    setGatewayIps('203.0.113.0/24');
    setRuntime('production', 'production');
    setEnv('USSD_ALLOW_UNVERIFIED_GATEWAY', 'true');

    expect(isGatewayIp('203.0.113.7')).toBe(true);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]?.[0])).toContain('production');
  });

  it('logs the bypass_disabled reason when the allowlist is unset and the flag is off', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setRuntime('preview', 'production');

    expect(isGatewayIp('203.0.113.7')).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('bypass_disabled');
  });

  it('logs the ip_mismatch reason when a configured allowlist does not match', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setGatewayIps('203.0.113.0/24');
    setRuntime('preview', 'production');

    expect(isGatewayIp('198.51.100.9')).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('ip_mismatch');
  });
});

describe('checkGatewayIp reasons', () => {
  it('reports gateway_ip_unconfigured and bypass_disabled when no allowlist is set and the flag is off', () => {
    setRuntime('preview', 'production');

    const result = checkGatewayIp('203.0.113.7');
    expect(result.allowed).toBe(false);
    expect(result.unverified).toBe(false);
    expect(result.reasons).toEqual(['gateway_ip_unconfigured', 'bypass_disabled']);
  });

  it('reports production when the flag is on in production', () => {
    setRuntime('production', 'production');
    setEnv('USSD_ALLOW_UNVERIFIED_GATEWAY', 'true');

    const result = checkGatewayIp('203.0.113.7');
    expect(result.allowed).toBe(false);
    expect(result.reasons).toEqual(['gateway_ip_unconfigured', 'production']);
  });

  it('reports ip_mismatch for a configured allowlist that does not match', () => {
    setGatewayIps('203.0.113.0/24');

    const result = checkGatewayIp('198.51.100.9');
    expect(result.allowed).toBe(false);
    expect(result.reasons).toEqual(['ip_mismatch']);
  });

  it('marks a preview bypass request as allowed and unverified', () => {
    setRuntime('preview', 'production');
    setEnv('USSD_ALLOW_UNVERIFIED_GATEWAY', 'true');

    expect(checkGatewayIp('203.0.113.7')).toEqual({
      allowed: true,
      unverified: true,
      reasons: [],
    });
  });

  it('marks an allowlisted request as allowed and verified', () => {
    setGatewayIps('203.0.113.0/24');

    expect(checkGatewayIp('203.0.113.7')).toEqual({
      allowed: true,
      unverified: false,
      reasons: [],
    });
  });
});
