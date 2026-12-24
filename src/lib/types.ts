export type SiteType = 'shop' | 'service' | 'card';

export type CheckStatus =
  | 'risk'
  | 'clarify'
  | 'ok'
  | 'not_applicable'
  | 'cannot_verify';

export type CheckTopic = 'personal_data' | 'consumer_rights' | 'advertising';

export type OwnerAnswerValue = 'yes' | 'no' | 'unknown';

export type ScanLifecycleStatus = 'queued' | 'running' | 'completed' | 'failed';

export interface FineRule {
  article: string;
  reason: string;
  smallMrp: number;
  mediumMrp: number;
  largeMrp: number;
  checks: string[];
  confirmedByLawyer: boolean;
  note: string;
}

export interface CalculatedFine {
  article: string;
  reason: string;
  mrpUsed: number;
  mrpYear: number;
  smallKzt: number;
  mediumKzt: number;
  largeKzt: number;
  confirmedByLawyer: boolean;
}

export interface CheckRule {
  id: string;
  code: string;
  topic: CheckTopic;
  topicLabel: string;
  title: string;
  norm: string;
  lawUrl: string;
  editionDate: string;
  who: 'code' | 'ai';
  priority: number;
  appliesTo: SiteType[];
  fineCode: string | null;
  statusConditions: {
    risk: string | null;
    clarify: string | null;
    ok: string;
  };
  reportTexts: Record<CheckStatus, string>;
  steps: string[];
  needsLawyerReview: boolean;
  lawyerQuestion?: string;
}

export interface RulesConfig {
  rulesVersion: string;
  defaultMrpKzt: number;
  mrpYear: number;
  mrpNote: string;
  disclaimer: string;
  fines: Record<string, FineRule>;
  notCheckedInfo: Array<{ topic: string; reason: string }>;
}

export interface OwnerQuestionRule {
  id: string;
  order: number;
  question: string;
  norm: string;
  lawUrl: string;
  editionDate: string;
  clarifyText: string;
  steps: string[];
}

export interface ScannedFormField {
  tag: string;
  type: string;
  name: string;
  placeholder: string;
  label: string;
  required: boolean;
}

export interface ScannedForm {
  pageUrl: string;
  action: string;
  method: string;
  fields: ScannedFormField[];
  surroundingText: string;
  hasCheckbox: boolean;
  checkboxCount: number;
  checkboxPrechecked: boolean;
  checkboxLabels: string[];
  /** false when the form is in the page code but not shown to the visitor */
  isVisible?: boolean;
  hasConsentCheckbox?: boolean;
  consentCheckboxPrechecked?: boolean;
  hasConsentLink: boolean;
  consentLinkHref: string | null;
  consentLinkText: string | null;
  isForeignService: boolean;
  foreignServiceName: string | null;
  submitsOverHttp: boolean;
  snippet: string;
}

export interface ScannedPage {
  url: string;
  finalUrl: string;
  statusCode: number;
  kind: 'home' | 'contacts' | 'privacy' | 'consent' | 'offer' | 'delivery' | 'product' | 'form' | 'pdf' | 'other';
  title: string;
  text: string;
  html?: string;
  forms: ScannedForm[];
  links: Array<{ href: string; text: string }>;
  telLinks?: string[];
  /** a language menu exists, but its options are visible only after a click */
  hasLanguageMenu?: boolean;
  screenshotKey?: string | null;
  screenshotBase64?: string | null;
  hasCartOrCheckout: boolean;
  hasKazakhVersionLink: boolean;
  hasRussianVersionLink: boolean;
  isPdf: boolean;
  error?: string;
}

export interface TlsInfo {
  protocol: string;
  validTo: string | null;
  daysRemaining: number | null;
  issuer: string | null;
  /** false when the certificate chain or host name could not be verified */
  trusted?: boolean;
  error?: string;
}

export interface ServerGeoInfo {
  ip: string | null;
  countryCode: string | null;
  isKazakhstan: boolean | null;
  source: string;
}

export interface TrackerInfo {
  name: string;
  category: string;
  matched: string;
}

export interface CrawlArtifact {
  targetUrl: string;
  normalizedUrl: string;
  siteType: SiteType;
  isLicensed: boolean;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  pages: ScannedPage[];
  visitedUrls: string[];
  blockedByRobots: string[];
  failedUrls: Array<{ url: string; reason: string }>;
  /** links that were found but not opened because the page limit was reached */
  unreadPages?: Array<{ url: string; kind: ScannedPage['kind'] }>;
  tlsInfo: TlsInfo;
  serverGeo: ServerGeoInfo;
  trackersFound: TrackerInfo[];
  robotsTxtFound: boolean;
  sitemapOrLinksCount: number;
  consentText: string | null;
  consentUrl: string | null;
  policyText: string | null;
  policyUrl: string | null;
  offerText: string | null;
  offerUrl: string | null;
  formsCount: number;
  timedOut: boolean;
}

export interface CheckResult {
  checkId: string;
  code: string;
  topic: CheckTopic;
  topicLabel: string;
  title: string;
  norm: string;
  lawUrl: string;
  editionDate: string;
  who: 'code' | 'ai';
  priority: number;
  status: CheckStatus;
  summary: string;
  pageUrl: string | null;
  quote: string | null;
  screenshotKey: string | null;
  steps: string[];
  fineInfo: CalculatedFine | null;
  evidenceVerified: boolean;
  pagesChecked?: string[];
  aiMode?: 'llm' | 'fallback';
}

export interface ScanJobPayload {
  scanId: string;
  url: string;
  normalizedUrl: string;
  siteType: SiteType;
  isLicensed: boolean;
  reportToken: string;
}

export interface ScanReportResponse {
  id: string;
  reportToken: string;
  url: string;
  siteType: SiteType;
  isLicensed: boolean;
  rulesVersion: string;
  status: ScanLifecycleStatus;
  progress: number;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
  cached: boolean;
  disclaimer: string;
  results: CheckResult[];
  topThree: CheckResult[];
  ownerQuestions: Array<OwnerQuestionRule & { answer: OwnerAnswerValue | null }>;
  ownerFindings: Array<{
    questionId: string;
    order: number;
    question: string;
    norm: string;
    lawUrl: string;
    editionDate: string;
    status: 'clarify';
    answer: OwnerAnswerValue;
    summary: string;
    steps: string[];
    source: 'owner_words';
  }>;
  pagesVisited: string[];
  trackersFound: TrackerInfo[];
  notCheckedInfo: Array<{ topic: string; reason: string }>;
  mrpUsed: number;
  mrpYear: number;
}
