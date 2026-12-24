import { NextRequest, NextResponse } from 'next/server';
import { getScreenshot } from '@/lib/storage';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: NextRequest,
  context: { params: { key: string[] } }
) {
  const key = (context.params.key || []).join('/');
  if (!key || key.includes('..')) {
    return NextResponse.json({ error: 'Некорректный ключ скриншота.' }, { status: 400 });
  }

  const buf = await getScreenshot(key);
  if (!buf) {
    return NextResponse.json({ error: 'Скриншот не найден или удалён по сроку хранения.' }, { status: 404 });
  }

  return new NextResponse(new Uint8Array(buf), {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'private, max-age=3600',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}
