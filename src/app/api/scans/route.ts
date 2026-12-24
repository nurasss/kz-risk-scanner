import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { generateReportToken, hashIp, query } from '@/lib/db';
import { enqueueScanJob } from '@/lib/queue';
import { getRulesConfig } from '@/lib/rules';
import { assertPublicUrl, canonicalUrlForCache, SsrfBlockedError } from '@/lib/ssrf';

export const dynamic = 'force-dynamic';

const CreateScanSchema = z.object({
  url: z.string().trim().min(3, 'Укажите адрес сайта').max(500),
  siteType: z.enum(['shop', 'service', 'card']),
  isLicensed: z.boolean().optional().default(false),
});

/**
 * Безопасное извлечение IP-адреса клиента для лимита 3 проверки/сутки.
 * По умолчанию НЕ доверяет клиентскому заголовку X-Forwarded-For, чтобы его нельзя было подделать.
 * За reverse proxy (nginx/Caddy/Cloudflare) задайте TRUST_PROXY=true и при необходимости REAL_IP_HEADER или TRUSTED_PROXY_HOPS.
 */
function getClientIp(req: NextRequest): string {
  const trustProxy = process.env.TRUST_PROXY === 'true';
  if (trustProxy) {
    const customHeader = process.env.REAL_IP_HEADER?.toLowerCase();
    if (customHeader) {
      const val = req.headers.get(customHeader)?.trim();
      if (val) return val.split(',')[0].trim();
    }

    const xRealIp = req.headers.get('x-real-ip')?.trim();
    if (xRealIp) return xRealIp;

    const forwarded = req.headers.get('x-forwarded-for');
    if (forwarded) {
      const parts = forwarded
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      const hops = Math.max(1, Number(process.env.TRUSTED_PROXY_HOPS || 1));
      if (parts.length > 0) {
        return parts[Math.max(0, parts.length - hops)];
      }
    }
  }

  return req.ip?.trim() || 'direct-unknown';
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Некорректный JSON-запрос.' }, { status: 400 });
  }

  const parsed = CreateScanSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Проверьте введённые данные.' },
      { status: 400 }
    );
  }

  const { url: rawUrl, siteType, isLicensed } = parsed.data;

  // 1. SSRF validation before caching or queueing
  let normalizedUrl: string;
  try {
    const validated = await assertPublicUrl(rawUrl);
    normalizedUrl = validated.url.toString();
  } catch (err) {
    const message =
      err instanceof SsrfBlockedError
        ? err.message
        : 'Не удалось проверить адрес сайта.';
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const cacheKey = canonicalUrlForCache(normalizedUrl);
  const cacheTtlMinutes = Math.max(1, Number(process.env.SCAN_CACHE_TTL_MINUTES || 60));

  try {
    // 2. Rate limit: 3 scans per day per IP (checked BEFORE cache cloning too)
    const rateLimit = Math.max(1, Number(process.env.RATE_LIMIT_PER_IP_PER_DAY || 3));
    const ipHash = hashIp(getClientIp(req));
    const countRes = await query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM scans
       WHERE requester_ip_hash = $1
         AND created_at > NOW() - INTERVAL '24 hours'`,
      [ipHash]
    );
    const usedToday = Number(countRes.rows[0]?.cnt || 0);
    if (usedToday >= rateLimit) {
      return NextResponse.json(
        {
          error: `Достигнут лимит: ${rateLimit} проверки в сутки с одного IP-адреса. Попробуйте снова позже.`,
        },
        { status: 429 }
      );
    }

    const rulesVersion = getRulesConfig().rulesVersion;
    const reportToken = generateReportToken();

    // 3. 1-hour cache check: NEVER leak the previous user's report_token or owner_answers!
    // Preserve original created_at/completed_at so 1-hour cache and 30-day retention expire cleanly.
    const cachedCompleted = await query<{
      id: string;
      pages_visited: unknown;
      trackers_found: unknown;
      created_at: Date;
      completed_at: Date | null;
    }>(
      `SELECT id, pages_visited, trackers_found, created_at, completed_at
       FROM scans
       WHERE normalized_url = $1
         AND site_type = $2
         AND is_licensed = $3
         AND status = 'completed'
         AND created_at > NOW() - ($4::text || ' minutes')::interval
       ORDER BY created_at DESC
       LIMIT 1`,
      [cacheKey, siteType, isLicensed, String(cacheTtlMinutes)]
    );

    if (cachedCompleted.rows.length > 0) {
      const source = cachedCompleted.rows[0];
      const cloneRes = await query<{ id: string }>(
        `INSERT INTO scans (
           report_token, url, normalized_url, site_type, is_licensed,
           rules_version, status, progress, requester_ip_hash,
           pages_visited, trackers_found, created_at, completed_at
         ) VALUES ($1,$2,$3,$4,$5,$6,'completed',100,$7,$8,$9,$10,$11)
         RETURNING id`,
        [
          reportToken,
          normalizedUrl,
          cacheKey,
          siteType,
          isLicensed,
          rulesVersion,
          ipHash,
          JSON.stringify(source.pages_visited || []),
          JSON.stringify(source.trackers_found || []),
          source.created_at,
          source.completed_at ?? source.created_at,
        ]
      );
      const newScanId = cloneRes.rows[0].id;

      await query(
        `INSERT INTO scan_results (
           scan_id, check_id, status, summary, page_url, quote, screenshot_key,
           steps, fine_info, checked_by, evidence_verified, pages_checked, ai_mode, created_at
         )
         SELECT $1, check_id, status, summary, page_url, quote, screenshot_key,
                steps, fine_info, checked_by, evidence_verified, pages_checked, ai_mode, created_at
         FROM scan_results
         WHERE scan_id = $2`,
        [newScanId, source.id]
      );

      return NextResponse.json(
        {
          id: newScanId,
          reportToken,
          reportUrl: `/report/${reportToken}`,
          status: 'completed',
          cached: true,
        },
        { status: 201 }
      );
    }

    // 4. Create new queued scan record & enqueue BullMQ job
    const insertRes = await query<{ id: string }>(
      `INSERT INTO scans (
         report_token, url, normalized_url, site_type, is_licensed,
         rules_version, status, progress, requester_ip_hash
       ) VALUES ($1,$2,$3,$4,$5,$6,'queued',0,$7)
       RETURNING id`,
      [reportToken, normalizedUrl, cacheKey, siteType, isLicensed, rulesVersion, ipHash]
    );

    const scanId = insertRes.rows[0].id;

    await enqueueScanJob({
      scanId,
      url: normalizedUrl,
      normalizedUrl: cacheKey,
      siteType,
      isLicensed,
      reportToken,
    });

    return NextResponse.json(
      {
        id: scanId,
        reportToken,
        reportUrl: `/report/${reportToken}`,
        status: 'queued',
        cached: false,
      },
      { status: 201 }
    );
  } catch (err) {
    console.error('[POST /api/scans] Error:', err);
    return NextResponse.json(
      { error: 'Не удалось поставить проверку в очередь. Проверьте подключение к базе и Redis.' },
      { status: 500 }
    );
  }
}
