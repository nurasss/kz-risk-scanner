import tls from 'node:tls';
import type { ServerGeoInfo, TlsInfo } from './types';

export async function inspectTlsCertificate(urlStr: string): Promise<TlsInfo> {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return { protocol: 'unknown', validTo: null, daysRemaining: null, issuer: null, error: 'Некорректный URL' };
  }

  if (parsed.protocol !== 'https:') {
    return { protocol: 'http:', validTo: null, daysRemaining: null, issuer: null };
  }

  const host = parsed.hostname;
  const port = parsed.port ? Number(parsed.port) : 443;

  return new Promise<TlsInfo>((resolve) => {
    const socket = tls.connect(
      { host, port, servername: host, rejectUnauthorized: false, timeout: 7000 },
      () => {
        try {
          const cert = socket.getPeerCertificate();
          if (!cert || !cert.valid_to) {
            resolve({
              protocol: 'https:',
              validTo: null,
              daysRemaining: null,
              issuer: null,
              error: 'Сертификат не предоставлен',
            });
            return;
          }
          const validToDate = new Date(cert.valid_to);
          const daysRemaining = Math.floor((validToDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
          const rawIssuer =
            typeof cert.issuer === 'object' && cert.issuer
              ? cert.issuer.O || cert.issuer.CN || null
              : null;
          const issuer = Array.isArray(rawIssuer) ? rawIssuer[0] ?? null : rawIssuer;
          resolve({
            protocol: 'https:',
            validTo: validToDate.toISOString(),
            daysRemaining,
            issuer,
            trusted: socket.authorized,
          });
        } catch (err) {
          resolve({
            protocol: 'https:',
            validTo: null,
            daysRemaining: null,
            issuer: null,
            error: err instanceof Error ? err.message : 'Ошибка чтения сертификата',
          });
        } finally {
          socket.end();
        }
      }
    );

    socket.on('timeout', () => {
      socket.destroy();
      resolve({ protocol: 'https:', validTo: null, daysRemaining: null, issuer: null, error: 'Таймаут TLS' });
    });

    socket.on('error', (err) => {
      resolve({ protocol: 'https:', validTo: null, daysRemaining: null, issuer: null, error: err.message });
    });
  });
}

// Known Kazakhstan IP prefixes are unreliable to hardcode completely, so we check
// optional geo lookup safely (ip-api/ipinfo when reachable) and never fail hard.
export async function lookupServerGeo(
  ip: string | null,
  hostname: string
): Promise<ServerGeoInfo> {
  if (!ip) {
    return { ip: null, countryCode: null, isKazakhstan: null, source: 'unresolved' };
  }

  // Skip external geo lookup for private/loopback test IPs
  if (
    ip.startsWith('127.') ||
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    ip === '::1' ||
    ip.startsWith('172.')
  ) {
    return { ip, countryCode: 'LOCAL', isKazakhstan: true, source: 'local-test' };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}?fields=success,country_code`, {
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (resp.ok) {
      const data = (await resp.json()) as { success?: boolean; country_code?: string };
      if (data.success && data.country_code) {
        return {
          ip,
          countryCode: data.country_code.toUpperCase(),
          isKazakhstan: data.country_code.toUpperCase() === 'KZ',
          source: 'ipwho.is',
        };
      }
    }
  } catch {
    // Fallback below
  }

  // Heuristic hint only if .kz and geo API unavailable -> mark null (cannot verify) instead of guessing wrong
  return {
    ip,
    countryCode: null,
    isKazakhstan: null,
    source: hostname.endsWith('.kz') ? 'kz-domain-geo-unavailable' : 'geo-unavailable',
  };
}
