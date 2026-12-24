/**
 * Нормализация текста и проверка доказательных цитат.
 * ТЗ стр. 7: «Код ищет цитату на странице. Если её там нет, вывод удаляется, статус становится «Не удалось проверить».»
 */
export function normalizeForQuoteMatch(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/[\u00a0\s]+/g, ' ')
    .replace(/[«»„“”"']/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/[^\p{L}\p{N}\s".,:;!?%₸$€₽/-]/gu, '')
    .trim();
}

export function verifyQuoteOnText(quote: string | null | undefined, pageText: string): boolean {
  if (!quote) return false;
  const normQuote = normalizeForQuoteMatch(quote);
  if (normQuote.length < 4) return false;
  const normPage = normalizeForQuoteMatch(pageText);
  if (!normPage) return false;

  if (normPage.includes(normQuote)) return true;

  // Strip surrounding quotes if AI added them
  const stripped = normQuote.replace(/^"+|"+$/g, '').trim();
  if (stripped.length >= 4 && normPage.includes(stripped)) return true;

  // Also check redacted version match: if AI quoted redacted tokens like [ИИН] or [EMAIL]
  // allow comparing against segments without the bracketed placeholder
  const fragments = stripped
    .split(/\[(?:телефон|email|иин|бин)\]/i)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6);

  if (fragments.length > 0 && fragments.every((frag) => normPage.includes(frag))) {
    return true;
  }

  return false;
}

export function extractSnippetAround(text: string, regex: RegExp, radius = 90): string | null {
  if (!text) return null;
  const match = text.match(regex);
  if (!match || match.index === undefined) return null;
  const start = Math.max(0, match.index - radius);
  const end = Math.min(text.length, match.index + match[0].length + radius);
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

export function findKeywordsOnPages(
  pages: Array<{ url: string; text: string }>,
  keywords: string[]
): { found: boolean; pageUrl: string | null; quote: string | null } {
  for (const page of pages) {
    const lower = page.text.toLowerCase();
    for (const kw of keywords) {
      const idx = lower.indexOf(kw.toLowerCase());
      if (idx !== -1) {
        const start = Math.max(0, idx - 60);
        const end = Math.min(page.text.length, idx + kw.length + 100);
        return {
          found: true,
          pageUrl: page.url,
          quote: page.text.slice(start, end).replace(/\s+/g, ' ').trim(),
        };
      }
    }
  }
  return { found: false, pageUrl: null, quote: null };
}
