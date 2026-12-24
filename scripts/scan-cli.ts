import fs from 'node:fs/promises';
import path from 'node:path';
import { runAllChecks, selectTopThree } from '../src/checks';
import { crawlSite } from '../src/lib/crawler';
import { getRulesConfig } from '../src/lib/rules';
import type { SiteType } from '../src/lib/types';

async function main() {
  const args = process.argv.slice(2);
  const url = args[0];
  const siteType = (args[1] as SiteType) || 'service';
  const isLicensed = args.includes('--licensed');
  const outIdx = args.indexOf('--out');
  const outFile = outIdx !== -1 ? args[outIdx + 1] : null;
  const allowPrivate = args.includes('--allow-private');

  if (!url) {
    console.error('Использование: npm run scan:cli -- <url> [shop|service|card] [--licensed] [--out report.json] [--allow-private]');
    process.exit(1);
  }

  console.log(`[scan-cli] Сканирование ${url} (тип: ${siteType}, лицензия: ${isLicensed})`);
  const artifact = await crawlSite({
    url,
    siteType,
    isLicensed,
    allowPrivate,
    takeScreenshots: false,
    onProgress: (pct, stage) => console.log(`  [${pct}%] ${stage}`),
  });

  const results = await runAllChecks(artifact);
  const topThree = selectTopThree(results);
  const cfg = getRulesConfig();

  const report = {
    disclaimer: cfg.disclaimer,
    rulesVersion: cfg.rulesVersion,
    url: artifact.normalizedUrl,
    siteType,
    isLicensed,
    durationMs: artifact.durationMs,
    pagesVisited: artifact.visitedUrls,
    pages: artifact.pages.map((p) => ({ url: p.finalUrl, kind: p.kind, status: p.statusCode, forms: p.forms.length })),
    failedUrls: artifact.failedUrls,
    blockedByRobots: artifact.blockedByRobots,
    unreadPages: (artifact.unreadPages || []).slice(0, 30),
    timedOut: artifact.timedOut,
    trackersFound: artifact.trackersFound,
    topThree: topThree.map((r) => ({ code: r.code, status: r.status, title: r.title, summary: r.summary })),
    results,
  };

  const json = JSON.stringify(report, null, 2);
  if (outFile) {
    const abs = path.resolve(outFile);
    await fs.writeFile(abs, json, 'utf8');
    console.log(`[scan-cli] Отчёт записан в ${abs}`);
  } else {
    console.log(json);
  }
}

main().catch((err) => {
  console.error('[scan-cli] Ошибка:', err);
  process.exit(1);
});
