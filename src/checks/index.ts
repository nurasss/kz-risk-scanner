import { runAiChecks } from './aiChecks';
import { runCodeChecks } from './codeChecks';
import type { CheckResult, CrawlArtifact } from '@/lib/types';

export async function runAllChecks(artifact: CrawlArtifact): Promise<CheckResult[]> {
  const codeResults = runCodeChecks(artifact);
  const aiResults = await runAiChecks(artifact);
  const all = [...codeResults, ...aiResults];

  const order = [
    'pd-1', 'pd-2', 'pd-3', 'pd-4', 'pd-5', 'pd-6', 'pd-7', 'pd-8',
    'pp-1', 'pp-2', 'pp-3', 'pp-4', 'pp-5',
    'rk-1', 'rk-2',
  ];

  all.sort((a, b) => {
    const ia = order.indexOf(a.checkId);
    const ib = order.indexOf(b.checkId);
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  });

  return all;
}

export function selectTopThree(results: CheckResult[]): CheckResult[] {
  const rankStatus = (s: CheckResult['status']): number => {
    if (s === 'risk') return 3;
    if (s === 'clarify') return 2;
    if (s === 'cannot_verify') return 1;
    return 0;
  };

  return results
    .filter((r) => r.status === 'risk' || r.status === 'clarify')
    .sort((a, b) => {
      const sd = rankStatus(b.status) - rankStatus(a.status);
      if (sd !== 0) return sd;
      return b.priority - a.priority;
    })
    .slice(0, 3);
}
