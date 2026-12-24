import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { query } from '@/lib/db';
import { getReportByToken } from '@/lib/report';
import { getOwnerQuestions } from '@/lib/rules';

export const dynamic = 'force-dynamic';

const AnswersSchema = z.object({
  answers: z
    .array(
      z.object({
        questionId: z.string().min(1),
        answer: z.enum(['yes', 'no', 'unknown']),
      })
    )
    .min(1)
    .max(10),
});

export async function POST(
  req: NextRequest,
  context: { params: { token: string } }
) {
  const token = context.params.token;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Некорректный JSON-запрос.' }, { status: 400 });
  }

  const parsed = AnswersSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Проверьте ответы на вопросы.' }, { status: 400 });
  }

  const validIds = new Set(getOwnerQuestions().map((q) => q.id));

  try {
    const scanRes = await query<{ id: string }>(
      `SELECT id FROM scans WHERE report_token = $1 LIMIT 1`,
      [token]
    );
    if (scanRes.rows.length === 0) {
      return NextResponse.json({ error: 'Отчёт не найден.' }, { status: 404 });
    }
    const scanId = scanRes.rows[0].id;

    for (const item of parsed.data.answers) {
      if (!validIds.has(item.questionId)) continue;
      await query(
        `INSERT INTO owner_answers (scan_id, question_id, answer)
         VALUES ($1, $2, $3)
         ON CONFLICT (scan_id, question_id)
         DO UPDATE SET answer = EXCLUDED.answer, created_at = NOW()`,
        [scanId, item.questionId, item.answer]
      );
    }

    const updated = await getReportByToken(token);
    return NextResponse.json(updated);
  } catch (err) {
    console.error('[POST /api/scans/[token]/answers] Error:', err);
    return NextResponse.json({ error: 'Не удалось сохранить ответы.' }, { status: 500 });
  }
}
