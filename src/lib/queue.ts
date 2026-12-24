import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import type { CrawlArtifact, ScanJobPayload } from './types';

export const SCAN_QUEUE_NAME = 'kz-scan-jobs';
export const FINALIZE_LIST_KEY = 'kz-scan-finalize-queue';

let redisClient: IORedis | null = null;
let scanQueue: Queue<ScanJobPayload> | null = null;

export function getRedisUrl(): string {
  return process.env.REDIS_URL || 'redis://localhost:6379';
}

export function getRedis(): IORedis {
  if (!redisClient) {
    redisClient = new IORedis(getRedisUrl(), {
      maxRetriesPerRequest: null,
      lazyConnect: false,
    });
  }
  return redisClient;
}

export function getScanQueue(): Queue<ScanJobPayload> {
  if (!scanQueue) {
    scanQueue = new Queue<ScanJobPayload>(SCAN_QUEUE_NAME, {
      connection: getRedis() as never,
      defaultJobOptions: {
        attempts: 2,
        backoff: { type: 'exponential', delay: 3000 },
        removeOnComplete: 100,
        removeOnFail: 200,
      },
    });
  }
  return scanQueue;
}

export interface FinalizeMessage {
  scanId: string;
  ok: boolean;
  artifact?: CrawlArtifact;
  error?: string;
}

export async function enqueueScanJob(payload: ScanJobPayload): Promise<void> {
  await getScanQueue().add('scan', payload, { jobId: payload.scanId });
}

export async function publishScanProgress(
  scanId: string,
  progress: number,
  status: 'running' | 'completed' | 'failed' = 'running'
): Promise<void> {
  const key = `kz-scan-progress:${scanId}`;
  await getRedis().set(key, JSON.stringify({ progress, status }), 'EX', 600);
}

export async function readScanProgress(
  scanId: string
): Promise<{ progress: number; status: string } | null> {
  const raw = await getRedis().get(`kz-scan-progress:${scanId}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as { progress: number; status: string };
  } catch {
    return null;
  }
}
