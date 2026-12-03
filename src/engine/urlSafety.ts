import type { ProviderKind } from './types.ts';

export function isPrivateOrMetadataHost(hostname: string): {
  isLoopback: boolean;
  isBlockedMetadataOrPrivate: boolean;
} {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (isLoopback) return { isLoopback: true, isBlockedMetadataOrPrivate: false };
  if (
    host === '0.0.0.0' ||
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    host.endsWith('.internal') ||
    host.startsWith('169.254.') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    host.startsWith('fe80:') ||
    host.startsWith('fc') ||
    host.startsWith('fd')
  ) {
    return { isLoopback: false, isBlockedMetadataOrPrivate: true };
  }
  return { isLoopback: false, isBlockedMetadataOrPrivate: false };
}

export function validateProviderBaseUrl(rawUrl: string, kind: ProviderKind = 'custom'): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid provider Base URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Provider Base URL must use http:// or https://.');
  }
  const { isLoopback, isBlockedMetadataOrPrivate } = isPrivateOrMetadataHost(parsed.hostname);
  if (isBlockedMetadataOrPrivate) {
    throw new Error('Provider Base URL cannot point to private network or cloud metadata addresses.');
  }
  if (isLoopback && kind !== 'local') {
    throw new Error('Loopback addresses (localhost / 127.0.0.1) are only permitted for local inference engines.');
  }
  return parsed.toString().replace(/\/+$/, '');
}
