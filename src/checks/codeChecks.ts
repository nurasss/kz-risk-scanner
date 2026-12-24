import { extractSnippetAround } from '@/lib/evidence';
import { detectTextLanguages } from '@/lib/lang';
import { calculateFineForRule, getCheckRuleById } from '@/lib/rules';
import type { CheckResult, CheckStatus, CrawlArtifact, ScannedForm, ScannedPage } from '@/lib/types';

function makeResult(
  ruleId: string,
  status: CheckStatus,
  opts: {
    summary?: string;
    pageUrl?: string | null;
    quote?: string | null;
    screenshotKey?: string | null;
    evidenceVerified?: boolean;
    pagesChecked?: string[];
  } = {}
): CheckResult {
  const rule = getCheckRuleById(ruleId);
  return {
    checkId: rule.id,
    code: rule.code,
    topic: rule.topic,
    topicLabel: rule.topicLabel,
    title: rule.title,
    norm: rule.norm,
    lawUrl: rule.lawUrl,
    editionDate: rule.editionDate,
    who: rule.who,
    priority: rule.priority,
    status,
    summary: opts.summary || rule.reportTexts[status] || '',
    pageUrl: opts.pageUrl ?? null,
    quote: opts.quote ?? null,
    screenshotKey: opts.screenshotKey ?? null,
    steps: status === 'risk' || status === 'clarify' ? rule.steps : [],
    fineInfo: status === 'risk' || status === 'clarify' ? calculateFineForRule(rule) : null,
    evidenceVerified: opts.evidenceVerified ?? true,
    pagesChecked: opts.pagesChecked,
  };
}

/**
 * Определяет, удалось ли реально загрузить и прочитать хотя бы одну страницу сайта.
 * Если сайт не открылся, вернул 403/5xx или закрыт в robots.txt — нельзя ставить «Риск».
 */
export function getUnreadableReason(artifact: CrawlArtifact): string | null {
  if (artifact.pages.length === 0) {
    if (artifact.blockedByRobots.length > 0) {
      return 'Доступ к сайту запрещён файлом robots.txt.';
    }
    if (artifact.failedUrls.length > 0) {
      return `Не удалось открыть сайт: ${artifact.failedUrls[0].reason}.`;
    }
    return 'Не удалось загрузить ни одной страницы сайта.';
  }

  const okPages = artifact.pages.filter((p) => p.statusCode > 0 && p.statusCode < 400);
  if (okPages.length === 0) {
    const codes = Array.from(new Set(artifact.pages.map((p) => p.statusCode))).join(', ');
    return `Сайт вернул ошибку доступа (HTTP ${codes}). Проверить содержимое невозможно.`;
  }

  const hasAnyContent = okPages.some(
    (p) => (p.text && p.text.trim().length >= 30) || p.forms.length > 0
  );
  if (!hasAnyContent) {
    return 'Страницы загрузились пустыми или заблокированы защитой от ботов.';
  }

  return null;
}

function getReadablePages(artifact: CrawlArtifact): ScannedPage[] {
  return artifact.pages.filter((p) => p.statusCode > 0 && p.statusCode < 400);
}

export function isSearchOnlyForm(form: ScannedForm): boolean {
  if (form.isForeignService) return false;
  if (form.fields.length === 0) return false;
  const sig = `${form.action} ${form.surroundingText}`.toLowerCase();
  const nonSubmitFields = form.fields.filter(
    (f) => !['submit', 'button', 'hidden', 'image', 'reset'].includes(f.type)
  );
  if (nonSubmitFields.length === 0) return false;

  const allSearchFields = nonSubmitFields.every((f) => {
    const fSig = `${f.type} ${f.name} ${f.placeholder} ${f.label}`.toLowerCase();
    return (
      f.type === 'search' ||
      /(search|поиск|іздеу|найти|^q$|\bquery\b)/i.test(fSig)
    );
  });
  if (allSearchFields) return true;

  if (nonSubmitFields.length === 1 && /(search|поиск|іздеу)/i.test(sig)) {
    return true;
  }
  return false;
}

export function isPersonalDataForm(form: ScannedForm): boolean {
  if (isSearchOnlyForm(form)) return false;
  return form.fields.some((f) => {
    if (['search', 'hidden', 'submit', 'button', 'checkbox', 'radio', 'reset', 'image'].includes(f.type)) {
      return false;
    }
    const sig = `${f.type} ${f.name} ${f.placeholder} ${f.label}`.toLowerCase();
    return (
      f.type === 'email' ||
      f.type === 'tel' ||
      /(phone|tel|телефон|email|e-?mail|почта|name|имя|фио|аты|жөні|surname|фамил|контакт|иин|iin|жсн|birth|рожден)/i.test(
        sig
      )
    );
  });
}

function getAllForms(artifact: CrawlArtifact): Array<{ form: ScannedForm; page: ScannedPage }> {
  const out: Array<{ form: ScannedForm; page: ScannedPage }> = [];
  for (const page of getReadablePages(artifact)) {
    for (const form of page.forms) {
      out.push({ form, page });
    }
  }
  return out;
}

const CONSENT_WORDS_REGEX =
  /(соглас|персональн|политик|конфиденциал|келісім|құпия|privacy|consent|обработк[а-яё]*\s+данн)/i;

const NON_CONSENT_CHECKBOX_REGEX =
  /^(запомнить\s+меня|запомнить|remember\s+me|remember|не\s+выходить|keep\s+me\s+signed\s+in|подписаться\s+на\s+новост|подписаться\s+на\s+рассылк)$/i;

function isConsentCheckboxLabel(label: string): boolean {
  const clean = label.replace(/\s+/g, ' ').trim();
  if (!clean) return false;
  if (NON_CONSENT_CHECKBOX_REGEX.test(clean)) return false;
  return CONSENT_WORDS_REGEX.test(clean);
}

function checkPd1(artifact: CrawlArtifact): CheckResult {
  const pdForms = getAllForms(artifact).filter(({ form }) => isPersonalDataForm(form));
  if (pdForms.length === 0) {
    return makeResult('pd-1', 'not_applicable');
  }

  let clarifyMatch: { form: ScannedForm; page: ScannedPage; reason: string; quote: string } | null = null;

  // Forms the visitor really sees go first; a hidden form alone is not proof.
  pdForms.sort((a, b) => Number(b.form.isVisible !== false) - Number(a.form.isVisible !== false));

  for (const { form, page } of pdForms) {
    const text = form.surroundingText;
    // Check ONLY consent-related checkboxes (ignore "Remember me", newsletter, etc.)
    const consentLabels = form.checkboxLabels.filter(isConsentCheckboxLabel);
    const hasConsentCheckbox =
      typeof form.hasConsentCheckbox === 'boolean'
        ? form.hasConsentCheckbox
        : consentLabels.length > 0;
    const consentCheckboxPrechecked =
      typeof form.consentCheckboxPrechecked === 'boolean'
        ? form.consentCheckboxPrechecked
        : form.checkboxPrechecked && consentLabels.length > 0;

    const hasConsentWords = CONSENT_WORDS_REGEX.test(
      `${text} ${consentLabels.join(' ')} ${form.consentLinkText || ''}`
    );
    const hasByClickPhrase =
      /(нажимая\s+кнопку|отправляя\s+форму|нажимая\s+«|нажимая\s+"|түймені\s+басу|отправляя\s+заявку|продолжая,\s*вы\s+соглаша)/i.test(
        text
      );

    const hasAcceptChoice = /(^|\s)(не\s+)?(принимаю|қабылдаймын)(\s|$)/i.test(text);
    if (!hasConsentCheckbox && !hasConsentWords && !form.hasConsentLink && (form.isVisible === false || hasAcceptChoice)) {
      clarifyMatch ??= {
        form,
        page,
        reason: hasAcceptChoice
          ? 'В форме есть выбор «Принимаю / Не принимаю», но не видно, с чем соглашается посетитель.'
          : 'В коде страницы есть скрытая форма без согласия на обработку данных. Проверьте, показывается ли она посетителям.',
        quote: form.snippet,
      };
      continue;
    }

    // Risk: no consent checkbox AND no consent words/link near (or right below) form
    if (!hasConsentCheckbox && !hasConsentWords && !form.hasConsentLink) {
      return makeResult('pd-1', 'risk', {
        summary: 'Форма на сайте запрашивает имя, телефон или email, но рядом нет согласия на обработку данных.',
        pageUrl: form.pageUrl,
        quote: form.snippet || 'Форма ввода контактных данных без чекбокса и ссылки на согласие.',
        screenshotKey: page.screenshotKey || null,
      });
    }

    // Clarify: pre-checked consent checkbox OR consent "by clicking button" without separate checkbox
    if (consentCheckboxPrechecked) {
      clarifyMatch = {
        form,
        page,
        reason: 'У формы галочка согласия на обработку данных стоит заранее.',
        quote: consentLabels.join(' | ') || form.snippet,
      };
    } else if (!hasConsentCheckbox && (hasByClickPhrase || hasConsentWords)) {
      clarifyMatch = {
        form,
        page,
        reason: 'Согласие у формы даётся «нажатием кнопки» или без отдельного чекбокса.',
        quote: form.snippet,
      };
    }
  }

  if (clarifyMatch) {
    return makeResult('pd-1', 'clarify', {
      summary: clarifyMatch.reason,
      pageUrl: clarifyMatch.form.pageUrl,
      quote: clarifyMatch.quote,
      screenshotKey: clarifyMatch.page.screenshotKey || null,
    });
  }

  const firstConsentLabel = pdForms[0].form.checkboxLabels.find(isConsentCheckboxLabel);
  return makeResult('pd-1', 'ok', {
    pageUrl: pdForms[0].form.pageUrl,
    quote: firstConsentLabel || pdForms[0].form.snippet,
  });
}

function checkPd3(artifact: CrawlArtifact): CheckResult {
  const forms = getAllForms(artifact).filter(({ form }) => !isSearchOnlyForm(form));
  if (forms.length === 0) return makeResult('pd-3', 'not_applicable');

  // Cyrillic-safe regex: catches "Дата рождения", "Дату рождения", "Удостоверение", "Удостоверения", "ИИН", "Скан паспорта"
  const excessiveRegex =
    /(?<![а-яёәғқңөұүһіa-z0-9])(иин|iin|жсн|удостоверен[а-яё]*|паспорт[а-яё]*|скан[а-яё]*|дат[ауые]\s*рожден[а-яё]*|birth|dob|туған\s*күні)(?![а-яёәғқңөұүһіa-z0-9])/i;

  for (const { form, page } of forms) {
    for (const field of form.fields) {
      const sig = `${field.name} ${field.placeholder} ${field.label}`.trim();
      if (excessiveRegex.test(sig) || (field.type === 'file' && /(удост|паспорт|id|doc|скан)/i.test(sig))) {
        return makeResult('pd-3', 'clarify', {
          summary: `Форма запрашивает потенциально избыточные данные (${field.label || field.placeholder || field.name}).`,
          pageUrl: form.pageUrl,
          quote: sig.slice(0, 200),
          screenshotKey: page.screenshotKey || null,
        });
      }
    }
  }

  return makeResult('pd-3', 'ok');
}

function checkPd4(artifact: CrawlArtifact): CheckResult {
  const forms = getAllForms(artifact).filter(({ form }) => !isSearchOnlyForm(form));
  if (forms.length === 0) return makeResult('pd-4', 'not_applicable');

  const foreignForms = forms.filter(({ form }) => form.isForeignService);
  if (foreignForms.length === 0) return makeResult('pd-4', 'ok');

  const allConsentTexts = [
    artifact.consentText || '',
    artifact.policyText || '',
    ...foreignForms.map(({ form }) => form.surroundingText),
  ].join(' ');

  const mentionsCrossBorder =
    /(трансгранич|за\s+рубеж|иностранн[а-яё]*\s+государств|передач[а-яё]*\s+за\s+пределы|шетелге)/i.test(
      allConsentTexts
    );

  const first = foreignForms[0];
  if (!mentionsCrossBorder) {
    return makeResult('pd-4', 'risk', {
      summary: `Форма использует зарубежный сервис (${first.form.foreignServiceName}), но в согласии нет слов о передаче данных за рубеж.`,
      pageUrl: first.form.pageUrl,
      quote: `${first.form.foreignServiceName}: ${first.form.action}`,
      screenshotKey: first.page.screenshotKey || null,
    });
  }

  return makeResult('pd-4', 'clarify', {
    summary: `Форма использует зарубежный сервис (${first.form.foreignServiceName}). Слова о передаче за рубеж есть, но неизвестно, где основная база.`,
    pageUrl: first.form.pageUrl,
    quote: `${first.form.foreignServiceName}: ${first.form.action}`,
    screenshotKey: first.page.screenshotKey || null,
  });
}

function checkPd5(artifact: CrawlArtifact): CheckResult {
  const geo = artifact.serverGeo;
  if (geo.isKazakhstan === null) {
    return makeResult('pd-5', 'cannot_verify', {
      summary: 'Не удалось определить страну размещения IP-адреса сервера сайта.',
      pageUrl: artifact.normalizedUrl,
      quote: geo.ip ? `IP: ${geo.ip}` : null,
    });
  }
  if (!geo.isKazakhstan) {
    return makeResult('pd-5', 'clarify', {
      summary: `IP-адрес сервера (${geo.ip}) определяется за пределами Казахстана (${geo.countryCode}). Основная база клиентов при этом может находиться в РК.`,
      pageUrl: artifact.normalizedUrl,
      quote: `IP: ${geo.ip}, страна по базе геолокации: ${geo.countryCode}`,
    });
  }
  return makeResult('pd-5', 'ok', {
    pageUrl: artifact.normalizedUrl,
    quote: `IP: ${geo.ip} (${geo.countryCode})`,
  });
}

function checkPd7(artifact: CrawlArtifact): CheckResult {
  const policyPage = getReadablePages(artifact).find((p) => p.kind === 'privacy' || p.kind === 'consent');
  if (!policyPage) {
    return makeResult('pd-7', 'not_applicable');
  }

  const text = policyPage.text;
  const hasForeignLaw =
    /(152-?фз|федеральн[а-яё]*\s+закон[а-яё]*\s+(рф|росси)|росси[а-яё]*\s+федерац|gdpr|регламент[а-яё]*\s+ес)/i.test(
      text
    );
  const hasKzLaw =
    /(94-?v|республик[а-яё]*\s+казахстан|закон[а-яё]*\s+рк)/i.test(text);

  if (hasForeignLaw && !hasKzLaw) {
    const quote = extractSnippetAround(
      text,
      /(152-?фз|федеральн[а-яё]*\s+закон[а-яё]*\s+(рф|росси)|gdpr)/i,
      70
    );
    return makeResult('pd-7', 'clarify', {
      summary: 'Политика ссылается только на иностранное право (152-ФЗ или GDPR) без упоминания Закона РК № 94-V.',
      pageUrl: policyPage.finalUrl,
      quote,
      screenshotKey: policyPage.screenshotKey || null,
    });
  }

  const templatePlaceholderRegex =
    /\[(название|наименование|компания|адрес|email|телефон|бин|иин|сайт|город)\]|_{4,}|ооо\s*«\s*\.{2,}|example\.com|yourcompany/i;
  if (templatePlaceholderRegex.test(text)) {
    const quote = extractSnippetAround(text, templatePlaceholderRegex, 70);
    return makeResult('pd-7', 'clarify', {
      summary: 'В тексте политики обнаружены незаполненные поля шаблона.',
      pageUrl: policyPage.finalUrl,
      quote,
      screenshotKey: policyPage.screenshotKey || null,
    });
  }

  return makeResult('pd-7', 'ok', { pageUrl: policyPage.finalUrl });
}

function checkPd8(artifact: CrawlArtifact): CheckResult {
  const allForms = getAllForms(artifact).filter(({ form }) => !isSearchOnlyForm(form));
  const httpForm = allForms.find(({ form }) => form.submitsOverHttp);

  if (httpForm) {
    return makeResult('pd-8', 'risk', {
      summary: 'Страница с формой открывается по незащищённому HTTP или отправляет форму по HTTP.',
      pageUrl: httpForm.form.pageUrl,
      quote: `URL формы: ${httpForm.form.pageUrl}, action: ${httpForm.form.action}`,
      screenshotKey: httpForm.page.screenshotKey || null,
    });
  }

  const readable = getReadablePages(artifact);
  if (artifact.normalizedUrl.startsWith('http://')) {
    const home = readable[0];
    if (home && home.finalUrl.startsWith('http://')) {
      return makeResult('pd-8', 'risk', {
        summary: 'Сайт открывается по незащищённому протоколу HTTP без перенаправления на HTTPS.',
        pageUrl: home.finalUrl,
        quote: home.finalUrl,
        screenshotKey: home.screenshotKey || null,
      });
    }
  }

  const tls = artifact.tlsInfo;
  if (tls.daysRemaining !== null && tls.daysRemaining <= 14) {
    return makeResult('pd-8', 'clarify', {
      summary:
        tls.daysRemaining < 0
          ? `Срок действия TLS-сертификата истёк (${tls.validTo}).`
          : `TLS-сертификат истекает через ${tls.daysRemaining} дн. (${tls.validTo}).`,
      pageUrl: artifact.normalizedUrl,
      quote: `Сертификат действителен до: ${tls.validTo}`,
    });
  }

  if (tls.trusted === false) {
    return makeResult('pd-8', 'clarify', {
      summary:
        'Подлинность TLS-сертификата не подтвердилась: он самоподписанный, выдан на другой домен или настроен не полностью. Посетители могут видеть предупреждение браузера.',
      pageUrl: artifact.normalizedUrl,
      quote: `Сертификат действителен до: ${tls.validTo}`,
    });
  }

  if (tls.protocol === 'https:' && tls.error) {
    return makeResult('pd-8', 'cannot_verify', {
      summary: `Не удалось проверить TLS-сертификат: ${tls.error}`,
      pageUrl: artifact.normalizedUrl,
    });
  }

  return makeResult('pd-8', 'ok', {
    pageUrl: artifact.normalizedUrl,
    quote: tls.validTo ? `HTTPS, сертификат действителен до ${tls.validTo}` : 'HTTPS',
  });
}

/** Contacts or the contract exist on the site but were not opened: silence proves nothing. */
function hasUnreadPages(artifact: CrawlArtifact, kinds: ScannedPage['kind'][]): boolean {
  const readable = getReadablePages(artifact);
  return kinds.some(
    (kind) =>
      !readable.some((p) => p.kind === kind) && (artifact.unreadPages || []).some((p) => p.kind === kind)
  );
}

function hasStillLoadingContacts(artifact: CrawlArtifact): boolean {
  return getReadablePages(artifact).some(
    (p) => p.kind === 'contacts' && /(загружаем|загрузка|идёт\s+загрузка|жүктелуде|loading)\S*/i.test(p.text)
  );
}

function hasFailedContactsPage(artifact: CrawlArtifact): boolean {
  const contactsFailedInPages = artifact.pages.some(
    (p) => p.kind === 'contacts' && (p.statusCode === 0 || p.statusCode >= 400)
  );
  if (contactsFailedInPages) return true;
  return artifact.failedUrls.some((f) => /contact|kontakt|контакт|байланыс/i.test(f.url));
}

/**
 * «Алматы, Абая 10» — адрес, а «доставка по Алматы от 500 тенге» и «Алматы, 2 дня» — нет.
 * Нужны: запятая после города, название улицы с заглавной буквы и номер дома без единицы измерения.
 */
export function hasBareCityAddress(text: string, cities: string): boolean {
  const street =
    /^\s*,\s*[А-ЯЁӘҒҚҢӨҰҮҺІA-Z][^\s,]*(?:\s+[^\s\d,]+){0,2},?\s+(?![78][\s(-]+\d{3})\d{1,4}(?!\d|[:.]\d)(?!\s*(?:₸|%|тг|тенге|теңге|kzt|дн|дня|день|мин|час|лет|год|шт|кг|км))/;
  for (const m of text.matchAll(new RegExp(`(?:${cities})`, 'gi'))) {
    if (street.test(text.slice(m.index + m[0].length, m.index + m[0].length + 80))) return true;
  }
  return false;
}

function checkPp1(artifact: CrawlArtifact): CheckResult {
  if (artifact.siteType === 'card') return makeResult('pp-1', 'not_applicable');

  const readable = getReadablePages(artifact);
  const combined = readable.map((p) => p.text).join(' \n ');
  const telSource = readable.flatMap((p) => p.telLinks || []).join(' ');
  const contactsPage = readable.find((p) => p.kind === 'contacts') || readable[0];

  const phoneRegex = /(?:\+7|8)[\s\-()]*\d{3}[\s\-()]*\d{3}[\s\-]*\d{2}[\s\-]*\d{2}/;
  const hasPhone = phoneRegex.test(combined) || phoneRegex.test(telSource);

  const kzCities =
    'алматы|астана|нур-султан|шымкент|караганда|қарағанды|актобе|ақтөбе|атырау|актау|ақтау|павлодар|костанай|қостанай|тараз|уральск|орал|усть-каменогорск|өскемен|семей|кызылорда|қызылорда|петропавловск|кокшетау|көкшетау|туркестан|түркістан|талдыкорган|талдықорған';

  const hasAddress =
    new RegExp(`г\\.\\s*(${kzCities})`, 'i').test(combined) ||
    hasBareCityAddress(combined, kzCities) ||
    /(ул\.|улица|пр\.|проспект|мкр\.|микрорайон|дом\s+\d+|д\.\s*\d+|офис\s+\d+|көшесі|даңғылы|мекенжай|үй\s*\d+)/i.test(
      combined
    );

  if (!hasPhone || !hasAddress) {
    if (hasFailedContactsPage(artifact)) {
      return makeResult('pp-1', 'cannot_verify', {
        summary: 'Страница «Контакты» не открылась или вернула ошибку сервера — проверить сведения о продавце невозможно.',
        pageUrl: contactsPage?.finalUrl || artifact.normalizedUrl,
        pagesChecked: artifact.visitedUrls,
      });
    }
    if (hasUnreadPages(artifact, ['contacts']) || hasStillLoadingContacts(artifact)) {
      return makeResult('pp-1', 'cannot_verify', {
        summary: 'Страница с адресами и телефонами есть, но прочитать её полностью не удалось.',
        pageUrl: contactsPage?.finalUrl || artifact.normalizedUrl,
        pagesChecked: artifact.visitedUrls,
      });
    }
    const missing = [!hasAddress ? 'фактический адрес' : null, !hasPhone ? 'телефон' : null]
      .filter(Boolean)
      .join(' и ');
    return makeResult('pp-1', 'risk', {
      summary: `На просмотренных страницах не найден ${missing} продавца.`,
      pageUrl: contactsPage?.finalUrl || artifact.normalizedUrl,
      quote: null,
      screenshotKey: contactsPage?.screenshotKey || null,
      pagesChecked: artifact.visitedUrls,
    });
  }

  const hasEntityName =
    /(?<![а-яёәғқңөұүһі])(тоо|ип|ао|жшс|жк|товарищество с ограниченной ответственностью|индивидуальный предприниматель)(?![а-яёәғқңөұүһі])/i.test(
      combined
    );
  const hasSchedule =
    /(режим работы|график работы|пн[-–—]пт|пн[-–—]вс|ежедневно|с\s*\d{1,2}[:.]\d{2}\s*до\s*\d{1,2}[:.]\d{2}|жұмыс уақыты)/i.test(
      combined
    );
  const hasBinIin =
    /(?<![а-яёәғқңөұүһі])(бин|иин|жсн|бсн|свидетельств[а-яё]*|регистраци[а-яё]*)(?![а-яёәғқңөұүһі])/i.test(
      combined
    );

  if (!hasEntityName || !hasSchedule || !hasBinIin) {
    if (hasFailedContactsPage(artifact)) {
      return makeResult('pp-1', 'cannot_verify', {
        summary: 'Страница «Контакты» вернула ошибку — не удалось проверить все сведения о продавце.',
        pageUrl: contactsPage?.finalUrl || artifact.normalizedUrl,
        pagesChecked: artifact.visitedUrls,
      });
    }
    const missing = [
      !hasEntityName ? 'наименование (ТОО/ИП)' : null,
      !hasSchedule ? 'режим работы' : null,
      !hasBinIin ? 'данные о регистрации (БИН/ИИН)' : null,
    ]
      .filter(Boolean)
      .join(', ');
    return makeResult('pp-1', 'clarify', {
      summary: `Адрес и телефон найдены, но отсутствует: ${missing}.`,
      pageUrl: contactsPage?.finalUrl || artifact.normalizedUrl,
      screenshotKey: contactsPage?.screenshotKey || null,
      pagesChecked: artifact.visitedUrls,
    });
  }

  return makeResult('pp-1', 'ok', { pageUrl: contactsPage?.finalUrl || artifact.normalizedUrl });
}

function checkPp2(artifact: CrawlArtifact): CheckResult {
  if (artifact.siteType === 'card') return makeResult('pp-2', 'not_applicable');

  const readable = getReadablePages(artifact);
  const combined = readable.map((p) => `${p.text} ${p.links.map((l) => l.href).join(' ')}`).join(' \n ');
  const contactsPage = readable.find((p) => p.kind === 'contacts') || readable[0];

  // A contact, a link or the body itself — not just the name of the consumer protection law.
  const authorityRegex =
    /((комитет|департамент|управлени|инспекци|орган)[а-яё]*[^.]{0,80}защит[а-яё]*\s+прав\s+потребителей|защит[а-яё]*\s+прав\s+потребителей[^.]{0,80}(уполномоченн[а-яё]*\s+орган|комитет|департамент)|eotinish|gov\.kz\/memleket\/entities\/(mti|kzpp)|qaztutynushy|(комитет|департамент|уәкілетті\s+орган)[^.]{0,80}тұтынушылардың\s+құқықтарын\s+қорғау|тұтынушылардың\s+құқықтарын\s+қорғау[^.]{0,80}(комитет|департамент|уәкілетті))/i;
  const lawMentionRegex = /(защит[а-яё]*\s+прав\s+потребителей|тұтынушылардың\s+құқықтарын\s+қорғау)/i;
  const match = combined.match(authorityRegex);

  if (!match) {
    if (hasFailedContactsPage(artifact)) {
      return makeResult('pp-2', 'cannot_verify', {
        summary: 'Страница «Контакты» вернула ошибку — проверить раздел о защите прав потребителей невозможно.',
        pageUrl: contactsPage?.finalUrl || artifact.normalizedUrl,
        pagesChecked: artifact.visitedUrls,
      });
    }
    if (hasUnreadPages(artifact, ['contacts', 'offer'])) {
      return makeResult('pp-2', 'cannot_verify', {
        summary: 'Договор или страница контактов есть, но не были прочитаны, поэтому сведения о госоргане проверить не удалось.',
        pageUrl: contactsPage?.finalUrl || artifact.normalizedUrl,
        pagesChecked: artifact.visitedUrls,
      });
    }
    if (lawMentionRegex.test(combined)) {
      const page = readable.find((p) => lawMentionRegex.test(p.text)) || contactsPage;
      return makeResult('pp-2', 'clarify', {
        summary: 'Закон о защите прав потребителей упомянут, но контактов уполномоченного органа или ссылки на его сайт не видно.',
        pageUrl: page?.finalUrl || artifact.normalizedUrl,
        quote: page ? extractSnippetAround(page.text, lawMentionRegex, 80) : null,
        screenshotKey: page?.screenshotKey || null,
      });
    }
    return makeResult('pp-2', 'risk', {
      summary: 'На сайте нет контактов уполномоченного органа по защите прав потребителей и ссылки на его сайт.',
      pageUrl: contactsPage?.finalUrl || artifact.normalizedUrl,
      screenshotKey: contactsPage?.screenshotKey || null,
      pagesChecked: artifact.visitedUrls,
    });
  }

  const hasRightToCourt = /(в\s+суд|обратиться\s+в\s+уполномоченн|досудебн|сотқа\s+жүгіну)/i.test(combined);
  const authorityPage = readable.find((p) => authorityRegex.test(p.text)) || contactsPage;
  const quote = authorityPage ? extractSnippetAround(authorityPage.text, authorityRegex, 80) : null;

  if (!hasRightToCourt) {
    return makeResult('pp-2', 'clarify', {
      summary: 'Ссылка или упоминание уполномоченного органа есть, но не сказано о праве обратиться туда или в суд.',
      pageUrl: authorityPage?.finalUrl || artifact.normalizedUrl,
      quote,
      screenshotKey: authorityPage?.screenshotKey || null,
    });
  }

  return makeResult('pp-2', 'ok', {
    pageUrl: authorityPage?.finalUrl || artifact.normalizedUrl,
    quote,
  });
}

function checkPp3(artifact: CrawlArtifact): CheckResult {
  if (artifact.siteType === 'card') return makeResult('pp-3', 'not_applicable');

  const readable = getReadablePages(artifact);
  const productOrHome = readable.filter((p) => p.kind === 'product' || p.kind === 'home');
  const targetPages = productOrHome.length > 0 ? productOrHome : readable;
  const combinedText = targetPages.map((p) => p.text).join(' ');
  const lang = detectTextLanguages(combinedText);

  const hasKzSwitcher = readable.some((p) => p.hasKazakhVersionLink);
  const hasRuSwitcher = readable.some((p) => p.hasRussianVersionLink);
  const hasRealBothSwitchers = hasKzSwitcher && hasRuSwitcher;

  if (lang.hasKazakh && lang.hasRussian) {
    if (lang.kzLettersCount < 25 && artifact.siteType === 'shop') {
      return makeResult('pp-3', 'clarify', {
        summary: 'Найдены фрагменты на казахском и русском языках, но вторая версия выглядит неполной.',
        pageUrl: targetPages[0]?.finalUrl || artifact.normalizedUrl,
        quote: `Букв казахского алфавита (ә, ғ, қ, ң, ө, ұ, ү, һ, і): ${lang.kzLettersCount}`,
      });
    }
    return makeResult('pp-3', 'ok', {
      pageUrl: targetPages[0]?.finalUrl || artifact.normalizedUrl,
      quote: `Найдены оба языка (kz-буквы: ${lang.kzLettersCount}, ru-слова: ${lang.ruWordsCount})`,
    });
  }

  const hasMenu = readable.some((p) => p.hasLanguageMenu);
  if (hasMenu && !(lang.dominant === 'kk' ? hasRuSwitcher : hasKzSwitcher)) {
    return makeResult('pp-3', 'clarify', {
      summary: 'На сайте есть меню выбора языка, но вторую версию карточек сканер не открывал. Проверьте, переведены ли описания.',
      pageUrl: targetPages[0]?.finalUrl || artifact.normalizedUrl,
    });
  }

  if (hasRealBothSwitchers || (lang.dominant === 'ru' && hasKzSwitcher) || (lang.dominant === 'kk' && hasRuSwitcher)) {
    return makeResult('pp-3', 'clarify', {
      summary: 'Переключатель языка найден, но на просмотренных карточках вторая языковая версия переведена не полностью.',
      pageUrl: targetPages[0]?.finalUrl || artifact.normalizedUrl,
      quote: `Обнаружен преимущественно один язык: ${lang.dominant === 'ru' ? 'русский' : 'казахский'}`,
    });
  }

  const productPages = artifact.pages.filter((p) => p.kind === 'product');
  if (productPages.length > 0 && productPages.every((p) => p.statusCode >= 400)) {
    return makeResult('pp-3', 'cannot_verify', {
      summary: 'Карточки товаров или услуг не открылись, поэтому язык описаний проверить не удалось.',
      pagesChecked: artifact.visitedUrls,
    });
  }

  return makeResult('pp-3', 'risk', {
    summary: `Карточки товаров или описания услуг найдены только на одном языке (${lang.dominant === 'kk' ? 'казахском' : 'русском'}).`,
    pageUrl: targetPages[0]?.finalUrl || artifact.normalizedUrl,
    quote: targetPages[0]?.text.slice(0, 180) || null,
    screenshotKey: targetPages[0]?.screenshotKey || null,
  });
}

function checkPp4(artifact: CrawlArtifact): CheckResult {
  if (artifact.siteType === 'card') return makeResult('pp-4', 'not_applicable');

  const readable = getReadablePages(artifact);
  const combined = readable.map((p) => p.text).join(' ');
  const kztRegex = /\d[\d\s.,]{0,12}\s*(₸|тг\.?|тенге|теңге|kzt)/i;
  const foreignPriceRegex = /(\$\s*\d[\d\s.,]*|\d[\d\s.,]*\s*(usd|eur|€|₽|rub|руб\.?))/i;
  const onRequestRegex = /цена\s+по\s+запросу|стоимость\s+по\s+запросу|бағасы\s+сұраныс\s+бойынша/i;

  const hasKzt = kztRegex.test(combined);
  const foreignPage = readable.find((p) => foreignPriceRegex.test(p.text));
  const onRequestPage = readable.find((p) => onRequestRegex.test(p.text));

  if (foreignPage && !hasKzt) {
    const quote = extractSnippetAround(foreignPage.text, foreignPriceRegex, 60);
    return makeResult('pp-4', 'risk', {
      summary: 'На сайте найдены цены только в иностранной валюте без указания стоимости в тенге.',
      pageUrl: foreignPage.finalUrl,
      quote,
      screenshotKey: foreignPage.screenshotKey || null,
    });
  }

  if (onRequestPage && !hasKzt) {
    const quote = extractSnippetAround(onRequestPage.text, onRequestRegex, 60);
    return makeResult('pp-4', 'clarify', {
      summary: 'Цена указана как «по запросу» без указания суммы в тенге.',
      pageUrl: onRequestPage.finalUrl,
      quote,
      screenshotKey: onRequestPage.screenshotKey || null,
    });
  }

  if (!hasKzt) {
    return makeResult('pp-4', 'cannot_verify', {
      summary: 'На просмотренных страницах не удалось найти блок с ценами.',
      pagesChecked: artifact.visitedUrls,
    });
  }

  const kztPage = readable.find((p) => kztRegex.test(p.text));
  return makeResult('pp-4', 'ok', {
    pageUrl: kztPage?.finalUrl || artifact.normalizedUrl,
    quote: kztPage ? extractSnippetAround(kztPage.text, kztRegex, 40) : null,
  });
}

function checkRk1(artifact: CrawlArtifact): CheckResult {
  if (!artifact.isLicensed) {
    return makeResult('rk-1', 'not_applicable');
  }

  const readable = getReadablePages(artifact);
  const combined = readable.map((p) => p.text).join(' ');

  // Require an actual license number containing digits (prevents matching phrases like «лицензированные специалисты»).
  const licenseRegex =
    /(?:гос\.?\s*)?лицензи(?:я|и|ей|ю|ей)?\s*(?:№|номер|no\.?|#)?\s*[:\-–—]?\s*(?=[a-z0-9/-]*\d)[a-z0-9][a-z0-9/-]{3,}|№\s*(?=[a-z0-9/-]*\d)[a-z0-9][a-z0-9/-]{3,}\s*(?:от\s+[\d.]+\s*)?(?:лицензи(?:я|и))/i;

  const licensePage = readable.find((p) => licenseRegex.test(p.text));

  if (!licensePage) {
    return makeResult('rk-1', 'risk', {
      summary: 'Отмечена лицензируемая деятельность, но номер лицензии и выдавший орган на сайте не найдены.',
      pageUrl: artifact.normalizedUrl,
      pagesChecked: artifact.visitedUrls,
    });
  }

  const quote = extractSnippetAround(licensePage.text, licenseRegex, 80);
  const hasIssuer =
    /(выдан[ао]?|орган|министерств[а-яё]*|комитет[а-яё]*|акимат[а-яё]*|управлени[а-яё]*|агентств[а-яё]*|национальн[а-яё]*\s+банк)/i.test(
      combined
    );
  if (!hasIssuer) {
    return makeResult('rk-1', 'clarify', {
      summary: 'Номер лицензии найден, но не указан государственный орган, выдавший её.',
      pageUrl: licensePage.finalUrl,
      quote,
      screenshotKey: licensePage.screenshotKey || null,
    });
  }

  return makeResult('rk-1', 'ok', {
    pageUrl: licensePage.finalUrl,
    quote,
  });
}

export function runCodeChecks(artifact: CrawlArtifact): CheckResult[] {
  const unreadableReason = getUnreadableReason(artifact);
  if (unreadableReason) {
    const ids = ['pd-1', 'pd-3', 'pd-4', 'pd-5', 'pd-7', 'pd-8', 'pp-1', 'pp-2', 'pp-3', 'pp-4', 'rk-1'];
    return ids.map((id) =>
      id === 'pd-5'
        ? checkPd5(artifact)
        : makeResult(id, 'cannot_verify', {
            summary: unreadableReason,
            pageUrl: artifact.normalizedUrl,
            pagesChecked: artifact.visitedUrls,
          })
    );
  }

  return [
    checkPd1(artifact),
    checkPd3(artifact),
    checkPd4(artifact),
    checkPd5(artifact),
    checkPd7(artifact),
    checkPd8(artifact),
    checkPp1(artifact),
    checkPp2(artifact),
    checkPp3(artifact),
    checkPp4(artifact),
    checkRk1(artifact),
  ];
}
