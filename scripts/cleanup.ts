import { getPool } from '../src/lib/db';
import { deleteScreenshot } from '../src/lib/storage';

/**
 * Автоочистка по ТЗ стр. 8:
 * «Скриншоты и цитаты удаляются через 30 дней, заявки удаляются по запросу или когда цель достигнута.»
 */
async function cleanup() {
  const retentionDays = Math.max(1, Number(process.env.SCREENSHOT_RETENTION_DAYS || 30));
  const pool = getPool();

  try {
    console.log(`[cleanup] Удаление скриншотов и цитат старше ${retentionDays} дн...`);

    const staleRows = await pool.query<{ id: string; screenshot_key: string | null }>(
      `SELECT id, screenshot_key
       FROM scan_results
       WHERE created_at < NOW() - ($1::text || ' days')::interval
         AND (screenshot_key IS NOT NULL OR quote IS NOT NULL)`,
      [String(retentionDays)]
    );

    let filesDeleted = 0;
    for (const row of staleRows.rows) {
      if (row.screenshot_key) {
        await deleteScreenshot(row.screenshot_key);
        filesDeleted++;
      }
    }

    const updated = await pool.query(
      `UPDATE scan_results
       SET screenshot_key = NULL, quote = NULL
       WHERE created_at < NOW() - ($1::text || ' days')::interval
         AND (screenshot_key IS NOT NULL OR quote IS NOT NULL)`,
      [String(retentionDays)]
    );

    console.log(
      `[cleanup] Очищено записей: ${updated.rowCount ?? 0}, удалено скриншотов: ${filesDeleted}`
    );
  } finally {
    await pool.end();
  }
}

cleanup().catch((err) => {
  console.error('[cleanup] Ошибка:', err);
  process.exit(1);
});
