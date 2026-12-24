/**
 * Определение языка текста с учётом специфичных букв казахского алфавита.
 * ТЗ стр. 7: «Язык текста определять библиотекой и по буквам ә, ғ, қ, ң, ө, ұ, ү, һ, і.»
 */
const KZ_LETTERS_REGEX = /[әғқңөұүһіӘҒҚҢӨҰҮҺІ]/g;
const CYRILLIC_REGEX = /[а-яА-ЯёЁәғқңөұүһіӘҒҚҢӨҰҮҺІ]/g;
const KZ_COMMON_WORDS = [
  'және', 'үшін', 'болып', 'тауар', 'қызмет', 'бағасы', 'жеткізу',
  'қайтару', 'байланыс', 'сатып', 'алу', 'теңге', 'қазақстан', 'біз',
  'туралы', 'жұмыс', 'мекенжай', 'келісім', 'саясат', 'тапсырыс',
];
const RU_COMMON_WORDS = [
  'и', 'для', 'товар', 'товары', 'услуги', 'цена', 'доставка',
  'возврат', 'контакты', 'купить', 'тенге', 'казахстан', 'о нас',
  'режим', 'работы', 'адрес', 'согласие', 'политика', 'заказ',
  'оплата', 'корзина', 'компания', 'телефон', 'или', 'что',
];

export interface LanguageProfile {
  kzLettersCount: number;
  kzWordsCount: number;
  ruWordsCount: number;
  hasKazakh: boolean;
  hasRussian: boolean;
  dominant: 'kk' | 'ru' | 'mixed' | 'unknown';
}

export function detectTextLanguages(text: string): LanguageProfile {
  const sample = (text || '').slice(0, 40000);
  const lower = sample.toLowerCase();

  const kzLettersCount = (sample.match(KZ_LETTERS_REGEX) || []).length;
  const cyrillicCount = (sample.match(CYRILLIC_REGEX) || []).length;

  let kzWordsCount = 0;
  for (const w of KZ_COMMON_WORDS) {
    if (new RegExp(`(^|[^а-яёәғқңөұүһі])${w}([^а-яёәғқңөұүһі]|$)`, 'i').test(lower)) {
      kzWordsCount++;
    }
  }

  let ruWordsCount = 0;
  for (const w of RU_COMMON_WORDS) {
    if (new RegExp(`(^|[^а-яёәғқңөұүһі])${w}([^а-яёәғқңөұүһі]|$)`, 'i').test(lower)) {
      ruWordsCount++;
    }
  }

  // Note: ignore a single stray letter in language switcher ("ҚАЗ") by requiring either
  // enough Kazakh letters OR Kazakh words alongside letters.
  const hasKazakh = (kzLettersCount >= 5 && kzWordsCount >= 1) || kzLettersCount >= 12 || kzWordsCount >= 3;
  const hasRussian = (ruWordsCount >= 2 && cyrillicCount >= 20) || ruWordsCount >= 4;

  let dominant: LanguageProfile['dominant'] = 'unknown';
  if (hasKazakh && hasRussian) dominant = 'mixed';
  else if (hasKazakh) dominant = 'kk';
  else if (hasRussian) dominant = 'ru';

  return {
    kzLettersCount,
    kzWordsCount,
    ruWordsCount,
    hasKazakh,
    hasRussian,
    dominant,
  };
}
