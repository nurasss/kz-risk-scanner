import { Worker } from 'bullmq';
import IORedis from 'ioredis';
import { crawlSite } from '../src/lib/crawler';
import {
  FINALIZE_LIST_KEY,
  SCAN_QUEUE_NAME,
  type FinalizeMessage,
} from '../src/lib/queue';
import type { ScanJobPayload } from '../src/lib/types';

/**
 * Изолированный воркер сканера (Playwright).
 * ТЗ стр. 7: «Браузер запускать в отдельном контейнере без доступа к базе и секретам.»
 * Этот процесс использует ТОЛЬКО REDIS_URL. У него нет DATABASE_URL, AI_API_KEY и S3-секретов.
 */
const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
const connection = new IORedis(redisUrl, { maxRetriesPerRequest: null });
const publisher = new IORedis(redisUrl, { maxRetriesPerRequest: null });

console.log(`[scanner-worker] Запуск изолированного воркера. Очередь: ${SCAN_QUEUE_NAME}`);

const worker = new Worker<ScanJobPayload>(
  SCAN_QUEUE_NAME,
  async (job) => {
    const { scanId, url, siteType, isLicensed } = job.data;
    console.log(`[scanner-worker] Начато сканирование ${scanId}: ${url} (${siteType})`);

    await publisher.set(
      `kz-scan-progress:${scanId}`,
      JSON.stringify({ progress: 5, status: 'running' }),
      'EX',
      600
    );

    try {
      const artifact = await crawlSite({
        url,
        siteType,
        isLicensed,
        onProgress: async (progress) => {
          await publisher.set(
            `kz-scan-progress:${scanId}`,
            JSON.stringify({ progress, status: 'running' }),
            'EX',
            600
          );
        },
      });

      const msg: FinalizeMessage = { scanId, ok: true, artifact };
      await publisher.rpush(FINALIZE_LIST_KEY, JSON.stringify(msg));
      await publisher.set(
        `kz-scan-progress:${scanId}`,
        JSON.stringify({ progress: 85, status: 'running' }),
        'EX',
        600
      );
      console.log(
        `[scanner-worker] Обход завершён ${scanId}: страниц=${artifact.pages.length}, форм=${artifact.formsCount}, время=${artifact.durationMs}мс`
      );
      return { pages: artifact.pages.length, durationMs: artifact.durationMs };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Ошибка сканирования';
      console.error(`[scanner-worker] Ошибка ${scanId}: ${message}`);
      const msg: FinalizeMessage = { scanId, ok: false, error: message };
      await publisher.rpush(FINALIZE_LIST_KEY, JSON.stringify(msg));
      await publisher.set(
        `kz-scan-progress:${scanId}`,
        JSON.stringify({ progress: 100, status: 'failed' }),
        'EX',
        600
      );
      throw err;
    }
  },
  {
    connection: connection as never,
    concurrency: Number(process.env.WORKER_CONCURRENCY || 2),
  }
);

worker.on('failed', (job, err) => {
  console.error(`[scanner-worker] Job failed (${job?.id}): ${err.message}`);
});

async function shutdown() {
  console.log('[scanner-worker] Завершение работы...');
  await worker.close();
  connection.disconnect();
  publisher.disconnect();
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
