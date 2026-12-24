import { safeFetch } from './ssrf';

export interface RobotsRules {
  disallow: string[];
  allow: string[];
  found: boolean;
}

export function parseRobotsTxt(content: string, userAgentToken = 'kzriskscanner'): RobotsRules {
  const lines = content.split(/\r?\n/);
  let currentAgents: string[] = [];
  let inBlock = false;
  const specific: { disallow: string[]; allow: string[] } = { disallow: [], allow: [] };
  const wildcard: { disallow: string[]; allow: string[] } = { disallow: [], allow: [] };

  const uaLower = userAgentToken.toLowerCase();

  for (const rawLine of lines) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const field = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();

    if (field === 'user-agent') {
      if (inBlock) {
        currentAgents = [];
        inBlock = false;
      }
      currentAgents.push(value.toLowerCase());
      continue;
    }

    inBlock = true;
    const isSpecific = currentAgents.some((a) => a !== '*' && uaLower.includes(a));
    const isWildcard = currentAgents.includes('*');

    if (field === 'disallow' && value) {
      if (isSpecific) specific.disallow.push(value);
      else if (isWildcard) wildcard.disallow.push(value);
    } else if (field === 'allow' && value) {
      if (isSpecific) specific.allow.push(value);
      else if (isWildcard) wildcard.allow.push(value);
    }
  }

  if (specific.disallow.length > 0 || specific.allow.length > 0) {
    return { ...specific, found: true };
  }
  return { ...wildcard, found: true };
}

function matchesPattern(pathname: string, pattern: string): boolean {
  if (!pattern) return false;
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  const suffix = escaped.endsWith('\\$') ? '$' : '';
  const body = suffix ? escaped.slice(0, -2) : escaped;
  return new RegExp(`^${body}${suffix}`).test(pathname);
}

export function isPathAllowedByRobots(rules: RobotsRules, urlStr: string): boolean {
  if (!rules.found) return true;
  let pathname = '/';
  try {
    const u = new URL(urlStr);
    pathname = u.pathname + u.search;
  } catch {
    return false;
  }

  let bestAllow = -1;
  let bestDisallow = -1;

  for (const p of rules.allow) {
    if (matchesPattern(pathname, p)) bestAllow = Math.max(bestAllow, p.length);
  }
  for (const p of rules.disallow) {
    if (matchesPattern(pathname, p)) bestDisallow = Math.max(bestDisallow, p.length);
  }

  if (bestDisallow === -1) return true;
  return bestAllow >= bestDisallow;
}

export async function fetchRobotsTxt(
  originUrl: string,
  userAgent: string,
  allowPrivate = false
): Promise<RobotsRules> {
  try {
    const robotsUrl = new URL('/robots.txt', originUrl).toString();
    const { response } = await safeFetch(
      robotsUrl,
      { headers: { 'User-Agent': userAgent } },
      { timeoutMs: 7000, maxRedirects: 3, allowPrivate }
    );
    if (!response.ok) return { disallow: [], allow: [], found: false };
    const text = (await response.text()).slice(0, 100_000);
    return parseRobotsTxt(text);
  } catch {
    return { disallow: [], allow: [], found: false };
  }
}
