/**
 * Маскирует персональные данные (телефоны, email, ИИН) перед отправкой текста в ИИ.
 * ТЗ стр. 7: «Телефоны, email и ИИН скрывать до отправки в ИИ.»
 */
export function redactPiiForAi(text: string): string {
  if (!text) return '';

  let result = text;

  // Email
  result = result.replace(
    /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
    '[EMAIL]'
  );

  // KZ/RU phones: +7, 8 (7xx), 7xx-xxx-xx-xx etc.
  result = result.replace(
    /(?:\+7|8)[\s\-()]*\d{3}[\s\-()]*\d{3}[\s\-]*\d{2}[\s\-]*\d{2}\b/g,
    '[ТЕЛЕФОН]'
  );

  // International generic phones
  result = result.replace(
    /\+\d{1,3}[\s\-()]{0,2}\d{2,4}[\s\-()]{0,2}\d{3,4}[\s\-]{0,2}\d{2,4}\b/g,
    '[ТЕЛЕФОН]'
  );

  // 12-digit IIN/BIN numbers (preserve when immediately labeled as БИН only if desired,
  // but TZ explicitly says "ИИН скрывать до отправки в ИИ" — so redact any standalone 12-digit IIN pattern
  // while keeping "БИН"/"ИИН" keyword visible so AI knows the label exists!)
  result = result.replace(/\b(\d{12})\b/g, (match, _p1, offset: number, whole: string) => {
    const before = whole.slice(Math.max(0, offset - 15), offset).toLowerCase();
    if (before.includes('бин')) return '[БИН]';
    return '[ИИН]';
  });

  return result;
}
