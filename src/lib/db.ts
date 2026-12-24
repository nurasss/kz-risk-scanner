import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import crypto from 'node:crypto';

let pool: Pool | null = null;

export function getPool(): Pool {
  if (!pool) {
    const connectionString =
      process.env.DATABASE_URL || 'postgresql://scanner:scanner_password@localhost:5432/kz_scanner';
    pool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });
  }
  return pool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[]
): Promise<QueryResult<T>> {
  return getPool().query<T>(text, params);
}

export function hashIp(ip: string): string {
  const salt = process.env.IP_HASH_SALT || 'kz-risk-scanner-default-salt';
  return crypto.createHash('sha256').update(`${salt}:${ip}`).digest('hex');
}

export function generateReportToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}
