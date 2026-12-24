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

function isPersonalDataForm(form: ScannedForm): boolean {
  return form.fields.some((f) => {
    const sig = `${f.type} ${f.name} ${f.placeholder} ${f.label}`.toLowerCase();
    return (
      f.type === 'email' ||
      f.type === 'tel' ||
      /phone|tel|телефон|email|mail|почта|e-mail|name|имя|фио|аты|жөні|surname|фамил|контакт|иин|iin|bin|бин|birth|рожден/.test(sig)
    );
  });
}

function getAllForms(artifact: CrawlArtifact): Array<{ form: ScannedForm; page: ScannedPage }> {
  const out: Array<{ form: ScannedForm; page: ScannedPage }> = [];
  for (const page of artifact.pages) {
    for (const form of page.forms) {
      out.push({ form, page });
    }
  }
  return out;
}

function checkPd1(artifact: CrawlArtifact): CheckResult {
  const pdForms = getAllForms(artifact).filter(({ form }) => isPersonalDataForm(form));
  if (pdForms.length === 0) {
    return makeResult('pd-1', 'not_applicable');
  }

  let clarifyMatch: { form: ScannedForm; page: ScannedPage; reason: string; quote: string } | null = null;

  for (const { form, page } of pdForms) {
    const text = form.surroundingText;
    const hasConsentWords =
      /соглас|персональн|политик|конфиденциал|келісім|құпия/i.test(
        `${text} ${form.checkboxLabels.join(' ')} ${form.consentLinkText || ''}`
      );
    const hasByClickPhrase =
      /нажимая\s+кнопку|отправляя\s+форму|нажимая\s+«|нажимая\s+"|түймені\s+басу/i.test(text);

    // Risk: no checkbox AND no consent words/link near form
    if (!form.hasCheckbox && !hasConsentWords && !form.hasConsentLink) {
      return makeResult('pd-1', 'risk', {
        summary: 'Форма на сайте запрашивает имя, телефон или email, но рядом нет согласия на обработку данных.',
        pageUrl: form.pageUrl,
        quote: form.snippet || 'Форма ввода контактных данных без чекбокса и ссылки на согласие.',
        screenshotKey: page.screenshotKey || null,
      });
    }

    // Clarify: pre-checked checkbox OR consent "by clicking button" without separate checkbox
    if (form.checkboxPrechecked) {
      clarifyMatch = {
        form,
        page,
        reason: 'У формы галочка согласия на обработку данных стоит заранее.',
        quote: form.checkboxLabels.join(' | ') || form.snippet,
      };
    } else if (!form.hasCheckbox && (hasByClickPhrase || hasConsentWords)) {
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

  return makeResult('pd-1', 'ok', {
    pageUrl: pdForms[0].form.pageUrl,
    quote: pdForms[0].form.checkboxLabels[0] || pdForms[0].form.snippet,
  });
}

function checkPd3(artifact: CrawlArtifact): CheckResult {
  const forms = getAllForms(artifact);
  if (forms.length === 0) return makeResult('pd-3', 'not_applicable');

  const excessiveRegex =
    /(?<![а-яёәғқңөұүһіa-z0-9])(иин|iin|жсн|удостоверен\w*|паспорт\w*|скан\w*|дата\s*рожден\w*|birth|dob|туған\s*күні)(?![а-яёәғқңөұүһіa-z0-9])/i;

  for (const { form, page } of forms) {
    for (const field of form.fields) {
      const sig = `${field.name} ${field.placeholder} ${field.label}`.trim();
      if (excessiveRegex.test(sig) || (field.type === 'file' && /удост|паспорт|id|doc|скан/i.test(sig))) {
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
  const forms = getAllForms(artifact);
  if (forms.length === 0) return makeResult('pd-4', 'not_applicable');

  const foreignForms = forms.filter(({ form }) => form.isForeignService);
  if (foreignForms.length === 0) return makeResult('pd-4', 'ok');

  const allConsentTexts = [
    artifact.consentText || '',
    artifact.policyText || '',
    ...foreignForms.map(({ form }) => form.surroundingText),
  ].join(' ');

  const mentionsCrossBorder =
    /трансгранич|за\s+рубеж|иностранн\w+\s+государств|передач\w+\s+за\s+пределы|шетелге/i.test(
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
  const policyPage = artifact.pages.find((p) => p.kind === 'privacy' || p.kind === 'consent');
  if (!policyPage) {
    return makeResult('pd-7', 'not_applicable');
  }

  const text = policyPage.text;
  const hasForeignLaw = /152-?фз|федеральн\w+\s+закон\w*\s+рф|росси\w+\s+федерац|gdpr|регламент\w*\s+ес/i.test(text);
  const hasKzLaw = /94-?v|республик\w+\s+казахстан|закон\w*\s+рк/i.test(text);

  if (hasForeignLaw && !hasKzLaw) {
    const quote = extractSnippetAround(
      text,
      /152-?фз|федеральн\w+\s+закон\w*\s+рф|gdpr/i,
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
  const placeholderMatch = text.match(templatePlaceholderRegex);
  if (placeholderMatch) {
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
  const allForms = getAllForms(artifact);
  const httpForm = allForms.find(({ form }) => form.submitsOverHttp);

  if (httpForm) {
    return makeResult('pd-8', 'risk', {
      summary: 'Страница с формой открывается по незащищённому HTTP или отправляет форму по HTTP.',
      pageUrl: httpForm.form.pageUrl,
      quote: `URL формы: ${httpForm.form.pageUrl}, action: ${httpForm.form.action}`,
      screenshotKey: httpForm.page.screenshotKey || null,
    });
  }

  if (artifact.normalizedUrl.startsWith('http://')) {
    const home = artifact.pages[0];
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

function checkPp1(artifact: CrawlArtifact): CheckResult {
  if (artifact.siteType === 'card') return makeResult('pp-1', 'not_applicable');

  const combined = artifact.pages.map((p) => p.text).join(' \n ');
  const contactsPage = artifact.pages.find((p) => p.kind === 'contacts') || artifact.pages[0];

  const hasPhone = /(?:\+7|8)[\s\-()]*\d{3}[\s\-()]*\d{3}[\s\-]*\d{2}[\s\-]*\d{2}/.test(combined);
  const hasAddress =
    /(г\.\s*(алматы|астана|шымкент|караганда|актобе|атырау|актау|павлодар|костанай|тараз|уральск|усть-каменогорск|семей|кызылорда|петропавловск|кокшетау|туркестан|талдыкорган)|ул\.|улица|пр\.|проспект|мкр\.|микрорайон|дом\s+\d+|д\.\s*\d+|офис\s+\d+|көшесі|даңғылы|мекенжай)/i.test(
      combined
    );

  if (!hasPhone || !hasAddress) {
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

  const hasEntityName = /(?<![а-яёәғқңөұүһі])(тоо|ип|ао|жшс|жк|товарищество с ограниченной ответственностью|индивидуальный предприниматель)(?![а-яёәғқңөұүһі])/i.test(combined);
  const hasSchedule = /(режим работы|график работы|пн[-–—]пт|пн[-–—]вс|ежедневно|с\s*\d{1,2}[:.]\d{2}\s*до\s*\d{1,2}[:.]\d{2}|жұмыс уақыты)/i.test(combined);
  const hasBinIin = /(?<![а-яёәғқңөұүһі])(бин|иин|жсн|бсн|свидетельств\w*|регистраци\w*)(?![а-яёәғқңөұүһі])/i.test(combined);

  if (!hasEntityName || !hasSchedule || !hasBinIin) {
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

  const combined = artifact.pages.map((p) => `${p.text} ${p.links.map((l) => l.href).join(' ')}`).join(' \n ');
  const contactsPage = artifact.pages.find((p) => p.kind === 'contacts') || artifact.pages[0];

  const authorityRegex =
    /(комитет по защите прав потребителей|защит\w+\s+прав\s+потребителей|eotinish|gov\.kz\/memleket\/entities\/mti|qaztutynushy|тұтынушылардың\s+құқықтарын\s+қорғау)/i;
  const match = combined.match(authorityRegex);

  if (!match) {
    return makeResult('pp-2', 'risk', {
      summary: 'На сайте нет контактов уполномоченного органа по защите прав потребителей и ссылки на его сайт.',
      pageUrl: contactsPage?.finalUrl || artifact.normalizedUrl,
      screenshotKey: contactsPage?.screenshotKey || null,
      pagesChecked: artifact.visitedUrls,
    });
  }

  const hasRightToCourt = /(в\s+суд|обратиться\s+в\s+уполномоченн|досудебн|сотқа\s+жүгіну)/i.test(combined);
  if (!hasRightToCourt) {
    const quote = extractSnippetAround(
      artifact.pages.map((p) => p.text).join(' '),
      authorityRegex,
      80
    );
    return makeResult('pp-2', 'clarify', {
      summary: 'Ссылка или упоминание уполномоченного органа есть, но не сказано о праве обратиться туда или в суд.',
      pageUrl: contactsPage?.finalUrl || artifact.normalizedUrl,
      quote,
      screenshotKey: contactsPage?.screenshotKey || null,
    });
  }

  const quote = extractSnippetAround(
    artifact.pages.map((p) => p.text).join(' '),
    authorityRegex,
    80
  );
  return makeResult('pp-2', 'ok', {
    pageUrl: contactsPage?.finalUrl || artifact.normalizedUrl,
    quote,
  });
}

function checkPp3(artifact: CrawlArtifact): CheckResult {
  if (artifact.siteType === 'card') return makeResult('pp-3', 'not_applicable');

  const productOrHome = artifact.pages.filter((p) => p.kind === 'product' || p.kind === 'home');
  const targetPages = productOrHome.length > 0 ? productOrHome : artifact.pages;
  const combinedText = targetPages.map((p) => p.text).join(' ');
  const lang = detectTextLanguages(combinedText);

  const hasBothLinks = artifact.pages.some(
    (p) => p.hasKazakhVersionLink || p.hasRussianVersionLink
  );

  if (lang.hasKazakh && lang.hasRussian) {
    // Check balance: if Kazakh content is tiny compared to Russian (or vice versa), mark clarify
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

  if ((lang.hasRussian || lang.hasKazakh) && hasBothLinks) {
    return makeResult('pp-3', 'clarify', {
      summary: 'Переключатель языка найден, но на просмотренных карточках вторая языковая версия переведена не полностью.',
      pageUrl: targetPages[0]?.finalUrl || artifact.normalizedUrl,
      quote: `Обнаружен преимущественно один язык: ${lang.dominant === 'ru' ? 'русский' : 'казахский'}`,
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

  const combined = artifact.pages.map((p) => p.text).join(' ');
  const kztRegex = /\d[\d\s.,]{0,12}\s*(₸|тг\.?|тенге|теңге|kzt)/i;
  const foreignPriceRegex = /(\$\s*\d[\d\s.,]*|\d[\d\s.,]*\s*(usd|eur|€|₽|rub|руб\.?))/i;
  const onRequestRegex = /цена\s+по\s+запросу|стоимость\s+по\s+запросу|бағасы\s+сұраныс\s+бойынша/i;

  const hasKzt = kztRegex.test(combined);
  const foreignPage = artifact.pages.find((p) => foreignPriceRegex.test(p.text));
  const onRequestPage = artifact.pages.find((p) => onRequestRegex.test(p.text));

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

  const kztPage = artifact.pages.find((p) => kztRegex.test(p.text));
  return makeResult('pp-4', 'ok', {
    pageUrl: kztPage?.finalUrl || artifact.normalizedUrl,
    quote: kztPage ? extractSnippetAround(kztPage.text, kztRegex, 40) : null,
  });
}

function checkRk1(artifact: CrawlArtifact): CheckResult {
  if (!artifact.isLicensed) {
    return makeResult('rk-1', 'not_applicable');
  }

  const combined = artifact.pages.map((p) => p.text).join(' ');
  const licenseRegex = /(лицензи\w*[^.\n]{0,40}№?\s*[a-zA-Zа-яА-Я0-9/-]{4,}|№\s*[a-zA-Z0-9/-]{5,}[^.\n]{0,40}лицензи)/i;
  const licensePage = artifact.pages.find((p) => licenseRegex.test(p.text));

  if (!licensePage) {
    return makeResult('rk-1', 'risk', {
      summary: 'Отмечена лицензируемая деятельность, но номер лицензии и выдавший орган на сайте не найдены.',
      pageUrl: artifact.normalizedUrl,
      pagesChecked: artifact.visitedUrls,
    });
  }

  const quote = extractSnippetAround(licensePage.text, licenseRegex, 80);
  const hasIssuer = /(выдана?|орган|министерств|комитет|акимат|управлени|агентств|национальный банк)/i.test(combined);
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
