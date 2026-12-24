import dns from 'node:dns/promises';
import net from 'node:net';

export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfBlockedError';
  }
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'instance-data',
]);

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return null;
  }
  return ((parts[0] << 24) >>> 0) + ((parts[1] << 16) >>> 0) + ((parts[2] << 8) >>> 0) + parts[3];
}

function inCidr4(ip: string, base: string, bits: number): boolean {
  const ipInt = ipv4ToInt(ip);
  const baseInt = ipv4ToInt(base);
  if (ipInt === null || baseInt === null) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip.trim().toLowerCase();
  const mappedPrefix = '::ffff:';
  if (cleaned.startsWith(mappedPrefix)) {
    const v4 = cleaned.slice(mappedPrefix.length);
    if (net.isIPv4(v4)) return isPrivateOrReservedIp(v4);
  }

  const version = net.isIP(cleaned);
  if (version === 4) {
    return (
      inCidr4(cleaned, '0.0.0.0', 8) ||
      inCidr4(cleaned, '10.0.0.0', 8) ||
      inCidr4(cleaned, '100.64.0.0', 10) ||
      inCidr4(cleaned, '127.0.0.0', 8) ||
      inCidr4(cleaned, '169.254.0.0', 16) ||
      inCidr4(cleaned, '172.16.0.0', 12) ||
      inCidr4(cleaned, '192.0.0.0', 24) ||
      inCidr4(cleaned, '192.0.2.0', 24) ||
      inCidr4(cleaned, '192.168.0.0', 16) ||
      inCidr4(cleaned, '198.18.0.0', 15) ||
      inCidr4(cleaned, '198.51.100.0', 24) ||
      inCidr4(cleaned, '203.0.113.0', 24) ||
      inCidr4(cleaned, '224.0.0.0', 4) ||
      inCidr4(cleaned, '240.0.0.0', 4)
    );
  }

  if (version === 6) {
    if (cleaned === '::' || cleaned === '::1') return true;
    // fc00::/7 (Unique local address)
    if (cleaned.startsWith('fc') || cleaned.startsWith('fd')) return true;
    // fe80::/10 (Link-local)
    if (/^fe[89ab]/.test(cleaned)) return true;
    // ff00::/8 (Multicast)
    if (cleaned.startsWith('ff')) return true;
    // 2001:db8::/32 (Documentation)
    if (cleaned.startsWith('2001:db8:')) return true;
    return false;
  }

  return true;
}

export function normalizeTargetUrl(raw: string): string {
  let trimmed = raw.trim();
  if (!trimmed) throw new SsrfBlockedError('Укажите адрес сайта.');
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SsrfBlockedError('Некорректный формат адреса сайта.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfBlockedError('Поддерживаются только протоколы http и https.');
  }
  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError('Адреса с логином или паролем запрещены.');
  }
  parsed.hash = '';
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!hostname) {
    throw new SsrfBlockedError('Не указано доменное имя.');
  }
  return parsed.toString();
}

export function canonicalUrlForCache(rawUrl: string): string {
  const url = new URL(normalizeTargetUrl(rawUrl));
  url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
  url.search = '';
  url.hash = '';
  let str = url.toString();
  if (str.endsWith('/')) str = str.slice(0, -1);
  return str;
}

export interface AssertPublicUrlOptions {
  allowPrivate?: boolean;
}

export async function assertPublicUrl(
  rawUrl: string,
  options: AssertPublicUrlOptions = {}
): Promise<{ url: URL; resolvedIps: string[] }> {
  const allowPrivate =
    options.allowPrivate ?? process.env.ALLOW_PRIVATE_NETWORKS_FOR_TESTS === 'true';

  const normalized = normalizeTargetUrl(rawUrl);
  const url = new URL(normalized);
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');

  if (!allowPrivate) {
    if (
      BLOCKED_HOSTNAMES.has(hostname) ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal') ||
      hostname.endsWith('.localhost')
    ) {
      throw new SsrfBlockedError(`Доступ к внутреннему адресу «${hostname}» запрещён.`);
    }

    if (hostname === '0.0.0.0' || hostname === '127.0.0.1') {
      throw new SsrfBlockedError(`Доступ к адресу «${hostname}» запрещён.`);
    }
  }

  // If hostname is a literal IP
  if (net.isIP(hostname) !== 0) {
    if (!allowPrivate && isPrivateOrReservedIp(hostname)) {
      throw new SsrfBlockedError(`Доступ к закрытому IP-адресу «${hostname}» запрещён.`);
    }
    return { url, resolvedIps: [hostname] };
  }

  // Resolve DNS records and validate EVERY resolved IP
  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new SsrfBlockedError(`Не удалось разрешить доменное имя «${hostname}».`);
  }

  if (!records.length) {
    throw new SsrfBlockedError(`Домен «${hostname}» не вернул IP-адресов.`);
  }

  const ips = records.map((r) => r.address);
  if (!allowPrivate) {
    for (const ip of ips) {
      if (isPrivateOrReservedIp(ip)) {
        throw new SsrfBlockedError(
          `Домен «${hostname}» ведёт на внутренний или служебный IP-адрес (${ip}).`
        );
      }
    }
  }

  return { url, resolvedIps: ips };
}

export async function safeFetch(
  initialUrl: string,
  init: RequestInit = {},
  options: { maxRedirects?: number; maxBytes?: number; timeoutMs?: number; allowPrivate?: boolean } = {}
): Promise<{ response: Response; finalUrl: string }> {
  const maxRedirects = options.maxRedirects ?? 5;
  const timeoutMs = options.timeoutMs ?? 15000;
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    await assertPublicUrl(currentUrl, { allowPrivate: options.allowPrivate });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(currentUrl, {
        ...init,
        redirect: 'manual',
        signal: controller.signal,
      });

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location) return { response, finalUrl: currentUrl };
        const nextUrl = new URL(location, currentUrl).toString();
        // Verify redirect target IP on EVERY hop
        await assertPublicUrl(nextUrl, { allowPrivate: options.allowPrivate });
        currentUrl = nextUrl;
        continue;
      }

      return { response, finalUrl: currentUrl };
    } finally {
      clearTimeout(timer);
    }
  }

  throw new SsrfBlockedError('Превышено максимальное количество перенаправлений.');
}
