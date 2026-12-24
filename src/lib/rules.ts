import fs from 'node:fs';
import path from 'node:path';
import type { CalculatedFine, CheckRule, OwnerQuestionRule, RulesConfig } from './types';

function resolveRulesDir(): string {
  const candidates = [
    path.join(process.cwd(), 'rules'),
    path.resolve(__dirname, '../../rules'),
    path.resolve(__dirname, '../../../rules'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'config.json'))) return dir;
  }
  throw new Error('Не найдена директория rules/ с файлом config.json');
}

let cachedConfig: RulesConfig | null = null;
let cachedChecks: CheckRule[] | null = null;
let cachedQuestions: OwnerQuestionRule[] | null = null;

export function getRulesConfig(): RulesConfig {
  if (cachedConfig) return cachedConfig;
  const dir = resolveRulesDir();
  const raw = fs.readFileSync(path.join(dir, 'config.json'), 'utf8');
  cachedConfig = JSON.parse(raw) as RulesConfig;
  return cachedConfig;
}

export function getMrpKzt(): number {
  const envVal = process.env.MRP_KZT;
  if (envVal) {
    const parsed = Number(envVal);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return getRulesConfig().defaultMrpKzt;
}

export function getCheckRules(): CheckRule[] {
  if (cachedChecks) return cachedChecks;
  const checksDir = path.join(resolveRulesDir(), 'checks');
  const files = fs.readdirSync(checksDir).filter((f) => f.endsWith('.json'));
  const rules = files.map((file) => {
    const raw = fs.readFileSync(path.join(checksDir, file), 'utf8');
    return JSON.parse(raw) as CheckRule;
  });
  const order = [
    'pd-1', 'pd-2', 'pd-3', 'pd-4', 'pd-5', 'pd-6', 'pd-7', 'pd-8',
    'pp-1', 'pp-2', 'pp-3', 'pp-4', 'pp-5',
    'rk-1', 'rk-2',
  ];
  rules.sort((a, b) => {
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  });
  cachedChecks = rules;
  return rules;
}

export function getCheckRuleById(id: string): CheckRule {
  const rule = getCheckRules().find((r) => r.id === id);
  if (!rule) throw new Error(`Правило не найдено: ${id}`);
  return rule;
}

export function getOwnerQuestions(): OwnerQuestionRule[] {
  if (cachedQuestions) return cachedQuestions;
  const raw = fs.readFileSync(path.join(resolveRulesDir(), 'owner-questions.json'), 'utf8');
  cachedQuestions = JSON.parse(raw) as OwnerQuestionRule[];
  return cachedQuestions;
}

export function calculateFineForRule(
  rule: CheckRule,
  options: { includeUnconfirmed?: boolean } = {}
): CalculatedFine | null {
  if (!rule.fineCode) return null;
  const cfg = getRulesConfig();
  const fine = cfg.fines[rule.fineCode];
  if (!fine) return null;

  const allowUnconfirmed =
    options.includeUnconfirmed ?? process.env.SHOW_UNCONFIRMED_FINES === 'true';
  if (!fine.confirmedByLawyer && !allowUnconfirmed) {
    return null;
  }

  const mrp = getMrpKzt();
  return {
    article: fine.article,
    reason: fine.reason,
    mrpUsed: mrp,
    mrpYear: cfg.mrpYear,
    smallKzt: fine.smallMrp * mrp,
    mediumKzt: fine.mediumMrp * mrp,
    largeKzt: fine.largeMrp * mrp,
    confirmedByLawyer: fine.confirmedByLawyer,
  };
}

export function clearRulesCache(): void {
  cachedConfig = null;
  cachedChecks = null;
  cachedQuestions = null;
}
