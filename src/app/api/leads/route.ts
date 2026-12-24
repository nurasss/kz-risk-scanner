import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { query } from '@/lib/db';

export const dynamic = 'force-dynamic';

const LeadSchema = z.object({
  reportToken: z.string().optional(),
  name: z.string().trim().min(2, 'Укажите ваше имя').max(120),
  contact: z.string().trim().min(5, 'Укажите телефон, WhatsApp, Telegram или email').max(160),
  consentAccepted: z.literal(true, {
    errorMap: () => ({ message: 'Необходимо дать согласие на обработку персональных данных.' }),
  }),
  consentText: z.string().trim().min(20).max(2000),
});

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Некорректный JSON-запрос.' }, { status: 400 });
  }

  const parsed = LeadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Проверьте поля заявки.' },
      { status: 400 }
    );
  }

  const { reportToken, name, contact, consentText } = parsed.data;

  try {
    let scanId: string | null = null;
    if (reportToken) {
      const scanRes = await query<{ id: string }>(
        `SELECT id FROM scans WHERE report_token = $1 LIMIT 1`,
        [reportToken]
      );
      if (scanRes.rows.length > 0) scanId = scanRes.rows[0].id;
    }

    const insertRes = await query<{ id: string; consented_at: Date }>(
      `INSERT INTO leads (scan_id, name, contact, consent_text, consented_at)
       VALUES ($1, $2, $3, $4, NOW())
       RETURNING id, consented_at`,
      [scanId, name, contact, consentText]
    );

    return NextResponse.json(
      {
        id: insertRes.rows[0].id,
        consentedAt: insertRes.rows[0].consented_at.toISOString(),
        message: 'Заявка получена. Мы свяжемся с вами лично по вашему сайту.',
      },
      { status: 201 }
    );
  } catch (err) {
    console.error('[POST /api/leads] Error:', err);
    return NextResponse.json({ error: 'Не удалось сохранить заявку.' }, { status: 500 });
  }
}
