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

function getClientIp(req: NextRequest): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  const realIp = req.headers.get('x-real-ip');
  if (realIp) return realIp.trim();
  return '127.0.0.1';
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

  // 2. 1-hour cache check: return existing report for the same site without re-scanning
  try {
    const cached = await query<{ id: string; report_token: string; status: string }>(
      `SELECT id, report_token, status
       FROM scans
       WHERE normalized_url = $1
         AND site_type = $2
         AND is_licensed = $3
         AND status IN ('queued', 'running', 'completed')
         AND created_at > NOW() - ($4::text || ' minutes')::interval
       ORDER BY created_at DESC
       LIMIT 1`,
      [cacheKey, siteType, isLicensed, String(cacheTtlMinutes)]
    );

    if (cached.rows.length > 0) {
      const row = cached.rows[0];
      return NextResponse.json(
        {
          id: row.id,
          reportToken: row.report_token,
          reportUrl: `/report/${row.report_token}`,
          status: row.status,
          cached: true,
        },
        { status: 200 }
      );
    }

    // 3. Rate limit: 3 scans per day per IP (without registration)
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

    // 4. Create scan record & enqueue BullMQ job
    const reportToken = generateReportToken();
    const rulesVersion = getRulesConfig().rulesVersion;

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
