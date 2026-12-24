CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Проверка: адрес сайта, тип сайта, время, версия правил, состояние
CREATE TABLE IF NOT EXISTS scans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_token TEXT NOT NULL UNIQUE,
  url TEXT NOT NULL,
  normalized_url TEXT NOT NULL,
  site_type TEXT NOT NULL CHECK (site_type IN ('shop', 'service', 'card')),
  is_licensed BOOLEAN NOT NULL DEFAULT FALSE,
  rules_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')) DEFAULT 'queued',
  progress INTEGER NOT NULL DEFAULT 0,
  requester_ip_hash TEXT NOT NULL,
  pages_visited JSONB NOT NULL DEFAULT '[]'::jsonb,
  trackers_found JSONB NOT NULL DEFAULT '[]'::jsonb,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_scans_report_token ON scans(report_token);
CREATE INDEX IF NOT EXISTS idx_scans_cache_lookup ON scans(normalized_url, site_type, is_licensed, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scans_rate_limit ON scans(requester_ip_hash, created_at DESC);

-- Результат: номер проверки, статус, адрес страницы, цитата, скриншот
CREATE TABLE IF NOT EXISTS scan_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scan_id UUID NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  check_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('risk', 'clarify', 'ok', 'not_applicable', 'cannot_verify')),
  summary TEXT NOT NULL DEFAULT '',
  page_url TEXT,
  quote TEXT,
  screenshot_key TEXT,
  steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  fine_info JSONB,
  checked_by TEXT NOT NULL CHECK (checked_by IN ('code', 'ai')),
  evidence_verified BOOLEAN NOT NULL DEFAULT TRUE,
  pages_checked JSONB,
  ai_mode TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (scan_id, check_id)
);

CREATE INDEX IF NOT EXISTS idx_scan_results_scan_id ON scan_results(scan_id);
CREATE INDEX IF NOT EXISTS idx_scan_results_created_at ON scan_results(created_at);

-- Ответы владельца на 6 вопросов
CREATE TABLE IF NOT EXISTS owner_answers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scan_id UUID NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL,
  answer TEXT NOT NULL CHECK (answer IN ('yes', 'no', 'unknown')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (scan_id, question_id)
);

CREATE INDEX IF NOT EXISTS idx_owner_answers_scan_id ON owner_answers(scan_id);

-- Заявка: имя, контакт, текст и время согласия
CREATE TABLE IF NOT EXISTS leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scan_id UUID REFERENCES scans(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  contact TEXT NOT NULL,
  consent_text TEXT NOT NULL,
  consented_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_leads_created_at ON leads(created_at DESC);
