import { runAllChecks } from '@/checks';
import { query } from './db';
import { saveScreenshot } from './storage';
import type { CrawlArtifact } from './types';

/**
 * Сохраняет скриншоты в S3/MinIO (или локальное хранилище), прогоняет 11 проверок кодом + 4 проверки ИИ
 * со сверкой цитат и записывает результаты в PostgreSQL.
 * Вызывается в доверенном процессе (web / finalizer), а не в изолированном контейнере браузера.
 */
export async function finalizeScanSuccess(scanId: string, artifact: CrawlArtifact): Promise<void> {
  // 1. Persist screenshots from temporary base64 payloads into S3/storage and remap keys
  const keyMap = new Map<string, string>();
  for (const page of artifact.pages) {
    if (page.screenshotKey && page.screenshotBase64) {
      const storageKey = `scans/${scanId}/${page.screenshotKey}`;
      try {
        const buf = Buffer.from(page.screenshotBase64, 'base64');
        await saveScreenshot(storageKey, buf);
        keyMap.set(page.screenshotKey, storageKey);
        page.screenshotKey = storageKey;
      } catch {
        page.screenshotKey = null;
      }
      // Drop base64 immediately so memory stays low
      page.screenshotBase64 = null;
    }
  }

  // 2. Run all 15 checks (11 code + 4 AI with PII redaction + quote verification)
  const results = await runAllChecks(artifact);

  // 3. Persist results in DB inside a single batch
  for (const r of results) {
    const mappedScreenshot = r.screenshotKey ? (keyMap.get(r.screenshotKey) ?? r.screenshotKey) : null;
    await query(
      `INSERT INTO scan_results (
         scan_id, check_id, status, summary, page_url, quote, screenshot_key,
         steps, fine_info, checked_by, evidence_verified, pages_checked, ai_mode
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (scan_id, check_id) DO UPDATE SET
         status = EXCLUDED.status,
         summary = EXCLUDED.summary,
         page_url = EXCLUDED.page_url,
         quote = EXCLUDED.quote,
         screenshot_key = EXCLUDED.screenshot_key,
         steps = EXCLUDED.steps,
         fine_info = EXCLUDED.fine_info,
         checked_by = EXCLUDED.checked_by,
         evidence_verified = EXCLUDED.evidence_verified,
         pages_checked = EXCLUDED.pages_checked,
         ai_mode = EXCLUDED.ai_mode`,
      [
        scanId,
        r.checkId,
        r.status,
        r.summary,
        r.pageUrl,
        r.quote,
        mappedScreenshot,
        JSON.stringify(r.steps),
        r.fineInfo ? JSON.stringify(r.fineInfo) : null,
        r.who,
        r.evidenceVerified,
        r.pagesChecked ? JSON.stringify(r.pagesChecked) : null,
        r.aiMode ?? null,
      ]
    );
  }

  await query(
    `UPDATE scans
     SET status = 'completed',
         progress = 100,
         pages_visited = $2,
         trackers_found = $3,
         error_message = NULL,
         completed_at = NOW()
     WHERE id = $1`,
    [
      scanId,
      JSON.stringify(artifact.visitedUrls),
      JSON.stringify(artifact.trackersFound),
    ]
  );
}

export async function finalizeScanFailure(scanId: string, errorMessage: string): Promise<void> {
  await query(
    `UPDATE scans
     SET status = 'failed',
         progress = 100,
         error_message = $2,
         completed_at = NOW()
     WHERE id = $1`,
    [scanId, errorMessage.slice(0, 500)]
  );
}
