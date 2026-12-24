import fs from 'node:fs';
import path from 'node:path';
import { getPool } from '../src/lib/db';

async function migrate() {
  const schemaPath = path.join(process.cwd(), 'db', 'schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');
  const pool = getPool();
  try {
    console.log('[db:migrate] Применение db/schema.sql...');
    await pool.query(sql);
    console.log('[db:migrate] Готово.');
  } finally {
    await pool.end();
  }
}

migrate().catch((err) => {
  console.error('[db:migrate] Ошибка:', err);
  process.exit(1);
});
