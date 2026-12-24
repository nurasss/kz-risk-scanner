import { NextRequest, NextResponse } from 'next/server';
import { readScanProgress } from '@/lib/queue';
import { getReportByToken } from '@/lib/report';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: NextRequest,
  context: { params: { token: string } }
) {
  const token = context.params.token;
  if (!token || token.length < 16) {
    return NextResponse.json({ error: 'Некорректная ссылка на отчёт.' }, { status: 400 });
  }

  try {
    const report = await getReportByToken(token);
    if (!report) {
      return NextResponse.json({ error: 'Отчёт не найден.' }, { status: 404 });
    }

    if (report.status === 'queued' || report.status === 'running') {
      try {
        const live = await readScanProgress(report.id);
        if (live) {
          report.progress = live.progress;
          if (live.status === 'running') report.status = 'running';
        }
      } catch {
        // ignore redis read errors during polling
      }
    }

    return NextResponse.json(report, {
      headers: {
        'X-Robots-Tag': 'noindex, nofollow, noarchive',
        'Cache-Control': 'private, no-store, max-age=0',
      },
    });
  } catch (err) {
    console.error('[GET /api/scans/[token]] Error:', err);
    return NextResponse.json({ error: 'Ошибка загрузки отчёта.' }, { status: 500 });
  }
}
