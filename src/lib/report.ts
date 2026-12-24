import { selectTopThree } from '@/checks';
import { query } from './db';
import { getCheckRules, getMrpKzt, getOwnerQuestions, getRulesConfig } from './rules';
import type {
  CalculatedFine,
  CheckResult,
  CheckStatus,
  OwnerAnswerValue,
  ScanLifecycleStatus,
  ScanReportResponse,
  SiteType,
  TrackerInfo,
} from './types';

interface ScanRow {
  id: string;
  report_token: string;
  url: string;
  site_type: SiteType;
  is_licensed: boolean;
  rules_version: string;
  status: ScanLifecycleStatus;
  progress: number;
  error_message: string | null;
  pages_visited: string[];
  trackers_found: TrackerInfo[];
  created_at: Date;
  completed_at: Date | null;
}

interface ScanResultRow {
  check_id: string;
  status: CheckStatus;
  summary: string;
  page_url: string | null;
  quote: string | null;
  screenshot_key: string | null;
  steps: string[];
  fine_info: CalculatedFine | null;
  checked_by: 'code' | 'ai';
  evidence_verified: boolean;
  pages_checked: string[] | null;
  ai_mode: 'llm' | 'fallback' | null;
}

interface OwnerAnswerRow {
  question_id: string;
  answer: OwnerAnswerValue;
}

export async function getReportByToken(
  token: string,
  cached = false
): Promise<ScanReportResponse | null> {
  const scanRes = await query<ScanRow>(
    `SELECT id, report_token, url, site_type, is_licensed, rules_version, status,
            progress, error_message, pages_visited, trackers_found, created_at, completed_at
     FROM scans
     WHERE report_token = $1
     LIMIT 1`,
    [token]
  );

  if (scanRes.rows.length === 0) return null;
  const scan = scanRes.rows[0];

  const [resultsRes, answersRes] = await Promise.all([
    query<ScanResultRow>(
      `SELECT check_id, status, summary, page_url, quote, screenshot_key, steps,
              fine_info, checked_by, evidence_verified, pages_checked, ai_mode
       FROM scan_results
       WHERE scan_id = $1`,
      [scan.id]
    ),
    query<OwnerAnswerRow>(
      `SELECT question_id, answer FROM owner_answers WHERE scan_id = $1`,
      [scan.id]
    ),
  ]);

  const rules = getCheckRules();
  const ruleMap = new Map(rules.map((r) => [r.id, r]));
  const order = rules.map((r) => r.id);

  const results: CheckResult[] = resultsRes.rows
    .map((row) => {
      const rule = ruleMap.get(row.check_id);
      if (!rule) return null;
      return {
        checkId: rule.id,
        code: rule.code,
        topic: rule.topic,
        topicLabel: rule.topicLabel,
        title: rule.title,
        norm: rule.norm,
        lawUrl: rule.lawUrl,
        editionDate: rule.editionDate,
        who: row.checked_by,
        priority: rule.priority,
        status: row.status,
        summary: row.summary,
        pageUrl: row.page_url,
        quote: row.quote,
        screenshotKey: row.screenshot_key,
        steps: Array.isArray(row.steps) ? row.steps : [],
        fineInfo: row.fine_info,
        evidenceVerified: row.evidence_verified,
        pagesChecked: row.pages_checked ?? undefined,
        aiMode: row.ai_mode ?? undefined,
      } satisfies CheckResult;
    })
    .filter(Boolean) as CheckResult[];

  results.sort((a, b) => order.indexOf(a.checkId) - order.indexOf(b.checkId));

  const answerMap = new Map(answersRes.rows.map((a) => [a.question_id, a.answer]));
  const questionRules = getOwnerQuestions();

  const ownerQuestions = questionRules.map((q) => ({
    ...q,
    answer: answerMap.get(q.id) ?? null,
  }));

  const ownerFindings = ownerQuestions
    .filter((q) => q.answer === 'no' || q.answer === 'unknown')
    .map((q) => ({
      questionId: q.id,
      order: q.order,
      question: q.question,
      norm: q.norm,
      lawUrl: q.lawUrl,
      editionDate: q.editionDate,
      status: 'clarify' as const,
      answer: q.answer!,
      summary: q.clarifyText,
      steps: q.steps,
      source: 'owner_words' as const,
    }));

  const cfg = getRulesConfig();

  return {
    id: scan.id,
    reportToken: scan.report_token,
    url: scan.url,
    siteType: scan.site_type,
    isLicensed: scan.is_licensed,
    rulesVersion: scan.rules_version,
    status: scan.status,
    progress: scan.progress,
    errorMessage: scan.error_message,
    createdAt: scan.created_at.toISOString(),
    completedAt: scan.completed_at ? scan.completed_at.toISOString() : null,
    cached,
    disclaimer: cfg.disclaimer,
    results,
    topThree: selectTopThree(results),
    ownerQuestions,
    ownerFindings,
    pagesVisited: Array.isArray(scan.pages_visited) ? scan.pages_visited : [],
    trackersFound: Array.isArray(scan.trackers_found) ? scan.trackers_found : [],
    notCheckedInfo: cfg.notCheckedInfo,
    mrpUsed: getMrpKzt(),
    mrpYear: cfg.mrpYear,
  };
}
