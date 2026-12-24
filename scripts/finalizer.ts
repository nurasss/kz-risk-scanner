import IORedis from 'ioredis';
import { finalizeScanFailure, finalizeScanSuccess } from '../src/lib/finalize';
import { FINALIZE_LIST_KEY, type FinalizeMessage } from '../src/lib/queue';

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
const redis = new IORedis(redisUrl, { maxRetriesPerRequest: null });

console.log(`[finalizer] Ожидание результатов обхода в ${FINALIZE_LIST_KEY}...`);

let running = true;

async function loop() {
  while (running) {
    try {
      const item = await redis.blpop(FINALIZE_LIST_KEY, 5);
      if (!item) continue;
      const [, raw] = item;
      const msg = JSON.parse(raw) as FinalizeMessage;
      console.log(`[finalizer] Обработка ${msg.scanId} (ok=${msg.ok})`);

      if (msg.ok && msg.artifact) {
        await finalizeScanSuccess(msg.scanId, msg.artifact);
        await redis.set(
          `kz-scan-progress:${msg.scanId}`,
          JSON.stringify({ progress: 100, status: 'completed' }),
          'EX',
          600
        );
        console.log(`[finalizer] Отчёт ${msg.scanId} сохранён.`);
      } else {
        await finalizeScanFailure(msg.scanId, msg.error || 'Не удалось выполнить сканирование');
        console.log(`[finalizer] Зафиксирована ошибка ${msg.scanId}.`);
      }
    } catch (err) {
      console.error('[finalizer] Ошибка обработки:', err);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

function shutdown() {
  running = false;
  redis.disconnect();
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

loop();
