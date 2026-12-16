import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getClientIp, isGatewayIp } from '@/lib/security/gateway-verify';

const ORIGINAL_GATEWAY_IPS = process.env.ONTECH_GATEWAY_IPS;

function setGatewayIps(value: string): void {
  process.env.ONTECH_GATEWAY_IPS = value;
}

function makeRequest(headers: Record<string, string>): Request {
  return new Request('https://example.test/api/ussd/callback', { headers });
}

beforeEach(() => {
  delete process.env.ONTECH_GATEWAY_IPS;
});

afterEach(() => {
  if (ORIGINAL_GATEWAY_IPS === undefined) {
    delete process.env.ONTECH_GATEWAY_IPS;
  } else {
    process.env.ONTECH_GATEWAY_IPS = ORIGINAL_GATEWAY_IPS;
  }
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
