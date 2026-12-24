import crypto from 'node:crypto';
import type { Browser, Page } from 'playwright';
import { fetchRobotsTxt, isPathAllowedByRobots } from './robots';
import { assertPublicUrl, normalizeTargetUrl, safeFetch, SsrfBlockedError } from './ssrf';
import { inspectTlsCertificate, lookupServerGeo } from './tls';
import type { CrawlArtifact, ScannedForm, ScannedPage, SiteType, TrackerInfo } from './types';

const MAX_PDF_BYTES = 10 * 1024 * 1024; // 10 MB per TZ

const FOREIGN_FORM_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: 'Google Forms', regex: /docs\.google\.com\/forms|forms\.gle/i },
  { name: 'Typeform', regex: /typeform\.com/i },
  { name: 'Tally', regex: /tally\.so/i },
  { name: 'Jotform', regex: /jotform\.com/i },
  { name: 'HubSpot Forms', regex: /hsforms\.com|hubspot\.com\/forms/i },
  { name: 'Yandex Forms', regex: /forms\.yandex\.(ru|kz|com)/i },
  { name: 'Airtable Forms', regex: /airtable\.com/i },
  { name: 'Bitrix24 Cloud', regex: /bitrix24\.(ru|com|site)\/pub\/form/i },
  { name: 'Tilda Forms (внешний)', regex: /forms\.tildacdn\.com/i },
];

const TRACKER_PATTERNS: Array<{ name: string; category: string; regex: RegExp }> = [
  { name: 'Google Analytics', category: 'Аналитика', regex: /googletagmanager\.com\/gtag|google-analytics\.com|gtag\(/i },
  { name: 'Google Tag Manager', category: 'Тег-менеджер', regex: /googletagmanager\.com\/gtm\.js/i },
  { name: 'Meta Pixel', category: 'Реклама', regex: /connect\.facebook\.net|fbq\(/i },
  { name: 'Яндекс.Метрика', category: 'Аналитика', regex: /mc\.yandex\.(ru|kz)|ym\(/i },
  { name: 'TikTok Pixel', category: 'Реклама', regex: /analytics\.tiktok\.com|ttq\./i },
];

function stripWww(host: string): string {
  return host.toLowerCase().replace(/^www\./, '');
}

function isSameSiteUrl(candidateUrl: string, baseUrl: string): boolean {
  try {
    const a = new URL(candidateUrl);
    const b = new URL(baseUrl);
    return stripWww(a.hostname) === stripWww(b.hostname);
  } catch {
    return false;
  }
}

export function classifyPageKind(urlStr: string, linkText = ''): ScannedPage['kind'] {
  const text = linkText.replace(/\s+/g, ' ').trim().toLowerCase();
  let path = urlStr.toLowerCase();
  try {
    path = decodeURIComponent(new URL(urlStr).pathname).toLowerCase();
  } catch {
    // keep the raw string
  }
  const combined = `${path} ${text}`;
  if (/\.pdf$/i.test(path)) return 'pdf';
  if (/consent|soglasie|согласи|келісім/.test(combined)) return 'consent';
  if (/privacy|politika|политик|конфиденциал|құпиялылық|персональн/.test(combined)) return 'privacy';
  // Contract pages only: «/offers/smartfony» and «Условия возврата» are not a public offer.
  if (
    /oferta|public-?offer|offer-?contract|dogovor|(^|\/)terms|agreement|soglashenie/.test(path) ||
    /оферт|публичн[а-яё]*\s+договор|договор\s+купли|пользовательск[а-яё]*\s+соглашени|условия\s+(продажи|покупки|использования)|жария\s+шарт/.test(text)
  ) {
    return 'offer';
  }
  if (/delivery|shipping|dostavk|доставк|жеткізу|оплат|return|vozvrat|возврат|қайтару/.test(combined)) return 'delivery';
  if (
    /contact|kontakt|rekvizit|\/(stores?|shops?|filial[a-z]*|branches|address(es)?|adresa?)(\/|$)/.test(path) ||
    /контакт|байланыс|реквизит|адреса|филиал|^магазины|пункты\s+выдачи|наши\s+магазины|дүкендер/.test(text)
  ) {
    return 'contacts';
  }
  if (/form|zayavk|feedback|callback|checkout|(^|\/)(cart|order|zakaz)/.test(path) || /заявк|обратн[а-яё]*\s+(связь|звонок)|написать\s+нам|корзин/.test(text)) return 'form';
  if (/product|catalog|katalog|tovar|item|service|uslug|offers?\/|тауар|қызмет|товар|услуг|катал/.test(combined)) return 'product';
  return 'other';
}

function pagePriority(kind: ScannedPage['kind']): number {
  switch (kind) {
    case 'home': return 100;
    case 'privacy': return 95;
    case 'consent': return 94;
    case 'offer': return 90;
    case 'contacts': return 88;
    case 'delivery': return 82;
    case 'form': return 80;
    case 'product': return 70;
    case 'pdf': return 65;
    default: return 30;
  }
}

/** One section of a big site must not use up all 15 pages before contacts and the contract are read. */
const MAX_PER_KIND: Partial<Record<ScannedPage['kind'], number>> = {
  privacy: 2,
  consent: 2,
  offer: 3,
  contacts: 3,
  delivery: 2,
  form: 2,
  product: 3,
};

/** Breaks ties inside one kind: the public contract goes before the loyalty programme rules. */
function linkBonus(kind: ScannedPage['kind'], urlStr: string, linkText: string): number {
  const s = `${urlStr} ${linkText}`.toLowerCase();
  if (kind === 'offer' && /публичн[а-яё]*\s+договор|publichn|oferta|публичн[а-яё]*\s+оферт|купли/.test(s)) return 1;
  if (kind === 'contacts' && /contact|kontakt|контакт|rekvizit|реквизит/.test(s)) return 1;
  return 0;
}

function detectTrackers(html: string): TrackerInfo[] {
  const found: TrackerInfo[] = [];
  for (const t of TRACKER_PATTERNS) {
    const m = html.match(t.regex);
    if (m) {
      found.push({ name: t.name, category: t.category, matched: m[0] });
    }
  }
  return found;
}

/** Turns a raw Playwright/network error into one short sentence safe to show in a report. */
export function describeLoadError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND/i.test(raw)) return 'домен не найден';
  if (/ERR_CONNECTION_REFUSED|ECONNREFUSED/i.test(raw)) return 'сервер отклонил соединение';
  if (/ERR_CONNECTION_(RESET|CLOSED)|ECONNRESET/i.test(raw)) return 'сервер разорвал соединение';
  if (/timeout|ERR_(CONNECTION_)?TIMED_OUT/i.test(raw)) return 'сайт не ответил вовремя';
  if (/ERR_SSL|ERR_CERT/i.test(raw)) return 'ошибка защищённого соединения';
  if (/ERR_TOO_MANY_REDIRECTS/i.test(raw)) return 'слишком много перенаправлений';
  return 'страница не загрузилась';
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function parsePdfFromUrl(
  pdfUrl: string,
  userAgent: string,
  allowPrivate: boolean
): Promise<{ text: string; finalUrl: string; statusCode: number } | null> {
  try {
    const { response, finalUrl } = await safeFetch(
      pdfUrl,
      { headers: { 'User-Agent': userAgent } },
      { timeoutMs: 15000, maxRedirects: 4, allowPrivate }
    );
    if (!response.ok) return null;
    const contentLength = Number(response.headers.get('content-length') || '0');
    if (contentLength > MAX_PDF_BYTES) return null;

    const arrBuf = await response.arrayBuffer();
    if (arrBuf.byteLength > MAX_PDF_BYTES) return null;

    const pdfParseModule = await import('pdf-parse');
    const pdfParse = (pdfParseModule.default || pdfParseModule) as (buf: Buffer) => Promise<{ text: string }>;
    const parsed = await pdfParse(Buffer.from(arrBuf));
    return {
      text: (parsed.text || '').replace(/\s+/g, ' ').trim().slice(0, 120_000),
      finalUrl,
      statusCode: response.status,
    };
  } catch {
    return null;
  }
}

export interface CrawlOptions {
  url: string;
  siteType: SiteType;
  isLicensed: boolean;
  maxPages?: number;
  timeoutMs?: number;
  requestDelayMs?: number;
  userAgent?: string;
  allowPrivate?: boolean;
  takeScreenshots?: boolean;
  onProgress?: (pct: number, stage: string) => Promise<void> | void;
}

async function extractPageData(page: Page, finalUrl: string): Promise<{
  title: string;
  text: string;
  html: string;
  forms: ScannedForm[];
  links: Array<{ href: string; text: string }>;
  telLinks: string[];
  hasCartOrCheckout: boolean;
  hasKazakhVersionLink: boolean;
  hasRussianVersionLink: boolean;
  hasLanguageMenu: boolean;
}> {
  return page.evaluate(
    ({ pageUrl, foreignPatterns }) => {
      const CONSENT_RE =
        /(соглас|персональн|политик|конфиденциал|келісім|құпия|privacy|consent|обработк[а-яё]*\s+данн)/i;
      const NON_CONSENT_RE =
        /^(запомнить\s+меня|запомнить|remember\s+me|remember|не\s+выходить|keep\s+me\s+signed\s+in)$/i;

      const title = document.title || '';
      const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120000);
      const html = (document.documentElement?.outerHTML || '').slice(0, 300000);

      const rawAnchors = Array.from(document.querySelectorAll('a[href]'));
      const telLinks = rawAnchors
        .map((a) => (a.getAttribute('href') || '').trim())
        .filter((h) => /^tel:/i.test(h))
        .map((h) => h.replace(/^tel:/i, '').trim())
        .filter(Boolean);

      const links = rawAnchors
        .map((a) => {
          const rawHref = a.getAttribute('href') || '';
          if (/^(tel|mailto|javascript):/i.test(rawHref)) return { href: '', text: '' };
          let abs = rawHref;
          try {
            abs = new URL(rawHref, pageUrl).toString();
          } catch {
            abs = '';
          }
          return { href: abs, text: (a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120) };
        })
        .filter((l) => l.href.startsWith('http://') || l.href.startsWith('https://'));

      function getCheckboxLabel(cb: HTMLInputElement): string {
        const id = cb.getAttribute('id') || '';
        const lbl = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : cb.closest('label');
        return (lbl?.textContent || cb.parentElement?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 240);
      }

      function getNearbyConsentContext(container: Element): {
        extraText: string;
        extraLinks: Array<{ href: string; text: string }>;
        extraCheckboxes: HTMLInputElement[];
      } {
        const parts: string[] = [];
        const extraLinks: Array<{ href: string; text: string }> = [];
        const extraCheckboxes: HTMLInputElement[] = [];

        // Check up to 2 immediate following siblings (common pattern: <form>...</form><p>Нажимая кнопку...</p>)
        let sib = container.nextElementSibling;
        for (let i = 0; i < 2 && sib; i++) {
          const t = (sib.textContent || '').replace(/\s+/g, ' ').trim();
          if (t && t.length <= 500 && CONSENT_RE.test(t)) {
            parts.push(t);
            extraLinks.push(
              ...Array.from(sib.querySelectorAll('a[href]')).map((a) => ({
                href: a.getAttribute('href') || '',
                text: (a.textContent || '').replace(/\s+/g, ' ').trim(),
              }))
            );
            extraCheckboxes.push(
              ...(Array.from(sib.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[])
            );
          }
          sib = sib.nextElementSibling;
        }

        // Also check parent container text if small and clearly wraps the form + disclaimer
        const parent = container.parentElement;
        if (parent && parent.tagName !== 'BODY' && parent.tagName !== 'MAIN') {
          const pt = (parent.textContent || '').replace(/\s+/g, ' ').trim();
          if (pt.length <= 900 && CONSENT_RE.test(pt)) {
            parts.push(pt.slice(0, 450));
            extraLinks.push(
              ...Array.from(parent.querySelectorAll('a[href]')).map((a) => ({
                href: a.getAttribute('href') || '',
                text: (a.textContent || '').replace(/\s+/g, ' ').trim(),
              }))
            );
          }
        }

        return { extraText: parts.join(' '), extraLinks, extraCheckboxes };
      }

      function buildFormInfo(el: Element, rawAction: string, method: string, isWidget = false): ScannedForm | null {
        const inputs = Array.from(el.querySelectorAll('input, textarea, select'));
        const fields = inputs.map((inp) => {
          const id = inp.getAttribute('id') || '';
          const labelEl = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : inp.closest('label');
          return {
            tag: inp.tagName.toLowerCase(),
            type: (inp.getAttribute('type') || (inp.tagName.toLowerCase() === 'textarea' ? 'textarea' : 'text')).toLowerCase(),
            name: inp.getAttribute('name') || '',
            placeholder: inp.getAttribute('placeholder') || '',
            label: (labelEl?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120),
            required: inp.hasAttribute('required'),
          };
        });

        // Exclude search bars early
        const nonSubmit = fields.filter((f) => !['submit', 'button', 'hidden', 'image', 'reset'].includes(f.type));
        if (!isWidget && el.getAttribute('role') === 'search') return null;
        if (
          nonSubmit.length > 0 &&
          nonSubmit.every((f) => {
            const fSig = `${f.type} ${f.name} ${f.placeholder} ${f.label}`.toLowerCase();
            return f.type === 'search' || /(search|поиск|іздеу|найти|^q$|\bquery\b)/i.test(fSig);
          })
        ) {
          return null;
        }

        const nearby = getNearbyConsentContext(el);
        const insideCheckboxes = Array.from(el.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
        const allCheckboxes = [...insideCheckboxes, ...nearby.extraCheckboxes];
        const checkboxLabels = allCheckboxes.map(getCheckboxLabel);

        const consentCheckboxes = allCheckboxes.filter((cb, idx) => {
          const lbl = (checkboxLabels[idx] || '').trim();
          if (!lbl || NON_CONSENT_RE.test(lbl)) return false;
          return CONSENT_RE.test(lbl);
        });

        const hasConsentCheckbox = consentCheckboxes.length > 0;
        const consentCheckboxPrechecked = consentCheckboxes.some((cb) => cb.checked || cb.hasAttribute('checked'));
        const checkboxPrechecked = allCheckboxes.some((cb) => cb.checked || cb.hasAttribute('checked'));

        const insideLinks = Array.from(el.querySelectorAll('a[href]')).map((a) => ({
          href: a.getAttribute('href') || '',
          text: (a.textContent || '').replace(/\s+/g, ' ').trim(),
        }));
        const allLinks = [...insideLinks, ...nearby.extraLinks];
        const consentLink = allLinks.find((l) => CONSENT_RE.test(`${l.text} ${l.href}`));

        const baseText = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 600);
        const surroundingText = `${baseText} ${nearby.extraText}`.replace(/\s+/g, ' ').trim().slice(0, 1000);

        const iframeSrcs = Array.from(el.querySelectorAll('iframe[src]'))
          .map((i) => i.getAttribute('src') || '')
          .join(' ');
        const checkTarget = `${rawAction} ${iframeSrcs}`;

        let foreignServiceName: string | null = null;
        for (const fp of foreignPatterns) {
          if (new RegExp(fp.source, 'i').test(checkTarget)) {
            foreignServiceName = fp.name;
            break;
          }
        }

        const submitsOverHttp = pageUrl.startsWith('http://') || rawAction.startsWith('http://');

        const rect = el.getBoundingClientRect();
        const isVisible =
          rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden' && el.getClientRects().length > 0;

        return {
          pageUrl,
          isVisible,
          action: rawAction,
          method,
          fields,
          surroundingText,
          hasCheckbox: allCheckboxes.length > 0,
          checkboxCount: allCheckboxes.length,
          checkboxPrechecked,
          checkboxLabels,
          hasConsentCheckbox,
          consentCheckboxPrechecked,
          hasConsentLink: Boolean(consentLink),
          consentLinkHref: consentLink ? consentLink.href : null,
          consentLinkText: consentLink ? consentLink.text : null,
          isForeignService: Boolean(foreignServiceName),
          foreignServiceName,
          submitsOverHttp,
          snippet: surroundingText.slice(0, 220),
        };
      }

      const forms: ScannedForm[] = [];

      // 1. Standard <form> elements
      for (const form of Array.from(document.querySelectorAll('form'))) {
        const rawAction = form.getAttribute('action') || pageUrl;
        let absAction = pageUrl;
        try {
          absAction = new URL(rawAction, pageUrl).toString();
        } catch {
          absAction = rawAction;
        }
        const info = buildFormInfo(form, absAction, (form.getAttribute('method') || 'GET').toUpperCase(), false);
        if (info) forms.push(info);
      }

      // 2. Form-less JS/SPA lead widgets (inputs NOT inside any <form>, grouped in a container with a button)
      const orphanInputs = Array.from(document.querySelectorAll('input, textarea')).filter((inp) => {
        if (inp.closest('form')) return false;
        const type = (inp.getAttribute('type') || 'text').toLowerCase();
        if (['search', 'hidden', 'submit', 'button', 'checkbox', 'radio', 'reset', 'image'].includes(type)) {
          return false;
        }
        const sig = `${type} ${inp.getAttribute('name') || ''} ${inp.getAttribute('placeholder') || ''}`.toLowerCase();
        return (
          type === 'email' ||
          type === 'tel' ||
          /(phone|tel|телефон|email|e-?mail|почта|name|имя|фио|контакт|иин|iin)/i.test(sig)
        );
      });

      const seenWidgetContainers = new Set<Element>();
      for (const inp of orphanInputs) {
        let container: Element | null = inp.parentElement;
        while (container && container.tagName !== 'BODY' && container.tagName !== 'HTML') {
          const hasButton = container.querySelector('button, [role="button"], input[type="submit"], input[type="button"]');
          if (hasButton) break;
          container = container.parentElement;
        }
        if (!container || container.tagName === 'BODY' || seenWidgetContainers.has(container)) continue;
        seenWidgetContainers.add(container);

        const info = buildFormInfo(container, pageUrl, 'JS_WIDGET', true);
        if (info) forms.push(info);
      }

      // 3. Standalone embedded foreign form iframes (Google Forms, Typeform, etc.)
      for (const iframe of Array.from(document.querySelectorAll('iframe[src]'))) {
        const src = iframe.getAttribute('src') || '';
        for (const fp of foreignPatterns) {
          if (new RegExp(fp.source, 'i').test(src)) {
            const pText = (iframe.parentElement?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 400);
            forms.push({
              pageUrl,
              action: src,
              method: 'EMBED',
              fields: [{ tag: 'iframe', type: 'embed', name: fp.name, placeholder: '', label: fp.name, required: false }],
              surroundingText: pText,
              hasCheckbox: false,
              checkboxCount: 0,
              checkboxPrechecked: false,
              checkboxLabels: [],
              hasConsentCheckbox: false,
              consentCheckboxPrechecked: false,
              hasConsentLink: CONSENT_RE.test(pText),
              consentLinkHref: null,
              consentLinkText: null,
              isForeignService: true,
              foreignServiceName: fp.name,
              submitsOverHttp: src.startsWith('http://'),
              snippet: `Встроенная форма ${fp.name}: ${src}`,
            });
            break;
          }
        }
      }

      const lowerText = text.toLowerCase();
      const hasCartOrCheckout =
        /в корзину|оформить заказ|перейти к оплате|онлайн-оплата|checkout|add to cart/i.test(lowerText) ||
        Boolean(document.querySelector('[class*="cart" i], [id*="cart" i], [class*="checkout" i]'));

      // Strict language switcher detection: NEVER match ".kz" in the domain hostname!
      // Language switchers are often buttons or <option>, not links.
      const langLabels = Array.from(document.querySelectorAll('button, [role="button"], option, [data-lang], span, div, li, p, a'))
        .filter((el) => el.children.length === 0 || /^(BUTTON|OPTION)$/.test(el.tagName))
        .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase())
        .filter((t) => t.length > 0 && t.length <= 16);
      // «Рус ▾» or an aria-label «Выбор языка»: the list of languages opens only after a click.
      const hasLanguageMenu =
        Boolean(document.querySelector('link[rel="alternate"][hreflang^="kk"], link[rel="alternate"][hreflang^="kz"]')) ||
        Array.from(document.querySelectorAll('button, [role="button"], [aria-haspopup]')).some((el) => {
          const label = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`.toLowerCase();
          const t = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
          return /language|язык|тіл/.test(label) || /^(рус|ru|русский|қаз|kz|eng|en)$/.test(t);
        });
      const KZ_LABEL_RE = /^(қаз|қазақша|қазақ тілі|қз|каз|казахский|kz|kaz|kk|kazakh)$/;
      const RU_LABEL_RE = /^(рус|русский|русский язык|ру|ru|rus|russian)$/;

      const hasKazakhVersionLink = langLabels.some((t) => KZ_LABEL_RE.test(t)) || links.some((l) => {
        const t = l.text.trim().toLowerCase();
        if (KZ_LABEL_RE.test(t)) return true;
        try {
          const u = new URL(l.href);
          if (/^\/(kz|kk|kaz)(\/|$)/i.test(u.pathname)) return true;
          const langParam = (u.searchParams.get('lang') || u.searchParams.get('locale') || '').toLowerCase();
          if (['kz', 'kk', 'kaz'].includes(langParam)) return true;
        } catch {
          // ignore
        }
        return false;
      });

      const hasRussianVersionLink = langLabels.some((t) => RU_LABEL_RE.test(t)) || links.some((l) => {
        const t = l.text.trim().toLowerCase();
        if (RU_LABEL_RE.test(t)) return true;
        try {
          const u = new URL(l.href);
          if (/^\/(ru|rus)(\/|$)/i.test(u.pathname)) return true;
          const langParam = (u.searchParams.get('lang') || u.searchParams.get('locale') || '').toLowerCase();
          if (['ru', 'rus'].includes(langParam)) return true;
        } catch {
          // ignore
        }
        return false;
      });

      return {
        title,
        text,
        html,
        forms,
        links,
        telLinks,
        hasCartOrCheckout,
        hasKazakhVersionLink,
        hasRussianVersionLink,
        hasLanguageMenu,
      };
    },
    {
      pageUrl: finalUrl,
      foreignPatterns: FOREIGN_FORM_PATTERNS.map((f) => ({ name: f.name, source: f.regex.source })),
    }
  );
}

export async function crawlSite(options: CrawlOptions): Promise<CrawlArtifact> {
  const maxPages = Math.min(options.maxPages ?? Number(process.env.SCAN_MAX_PAGES || 15), 15);
  const timeoutMs = Math.min(options.timeoutMs ?? Number(process.env.SCAN_TIMEOUT_MS || 180000), 180000);
  const requestDelayMs = options.requestDelayMs ?? Number(process.env.SCAN_REQUEST_DELAY_MS || 1000);
  const userAgent =
    options.userAgent ||
    process.env.SCANNER_USER_AGENT ||
    'KZRiskScanner/1.0 (+https://example.kz/contacts; contact@example.kz)';
  const allowPrivate = options.allowPrivate ?? process.env.ALLOW_PRIVATE_NETWORKS_FOR_TESTS === 'true';
  const takeScreenshots = options.takeScreenshots ?? true;

  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const normalizedUrl = normalizeTargetUrl(options.url);

  // 1. SSRF check before opening browser
  const initialCheck = await assertPublicUrl(normalizedUrl, { allowPrivate });
  let effectiveBaseUrl = initialCheck.url.origin;
  const host = initialCheck.url.hostname;

  await options.onProgress?.(5, 'Проверка адреса и сертификата');

  const [tlsInfo, serverGeo, robotsRules] = await Promise.all([
    inspectTlsCertificate(normalizedUrl),
    lookupServerGeo(initialCheck.resolvedIps[0] || null, host),
    fetchRobotsTxt(effectiveBaseUrl, userAgent, allowPrivate),
  ]);

  const pages: ScannedPage[] = [];
  const visitedSet = new Set<string>();
  const blockedByRobots: string[] = [];
  const failedUrls: Array<{ url: string; reason: string }> = [];
  const trackerMap = new Map<string, TrackerInfo>();
  let timedOut = false;

  const queue: Array<{ url: string; kind: ScannedPage['kind']; priority: number }> = [
    { url: normalizedUrl, kind: 'home', priority: 100 },
  ];
  const queuedSet = new Set<string>([normalizedUrl]);

  const playwright = await import('playwright');
  let browser: Browser | null = null;

  try {
    browser = await playwright.chromium.launch({
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
      ],
    });

    const context = await browser.newContext({
      userAgent,
      viewport: { width: 1366, height: 900 },
      ignoreHTTPSErrors: true,
      javaScriptEnabled: true,
    });

    // CRITICAL: tsx/esbuild injects __name() helper into named functions passed to page.evaluate.
    // Define it in every page context before any evaluation runs.
    await context.addInitScript({ content: 'globalThis.__name = (f) => f;' });

    const page = await context.newPage();
    page.setDefaultTimeout(15000);

    // 2. CRITICAL: CDP Fetch interception fires on EVERY redirect hop (unlike page.route alone!).
    // Blocks SSRF targets (including redirect-to-localhost/metadata) AND blocks all form submissions.
    const cdp = await context.newCDPSession(page);
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: '*', requestStage: 'Request' }],
    });

    cdp.on('Fetch.requestPaused', async (event) => {
      const reqUrl = event.request.url;
      const method = (event.request.method || 'GET').toUpperCase();

      try {
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
          await cdp.send('Fetch.failRequest', {
            requestId: event.requestId,
            errorReason: 'BlockedByClient',
          });
          return;
        }

        if (reqUrl.startsWith('http://') || reqUrl.startsWith('https://')) {
          await assertPublicUrl(reqUrl, { allowPrivate });
        }

        await cdp.send('Fetch.continueRequest', { requestId: event.requestId });
      } catch {
        try {
          await cdp.send('Fetch.failRequest', {
            requestId: event.requestId,
            errorReason: 'BlockedByClient',
          });
        } catch {
          // request may already be closed
        }
      }
    });

    // Secondary Playwright route guard (drops heavy media/fonts and double-checks methods)
    await page.route('**/*', async (route) => {
      const req = route.request();
      const method = req.method().toUpperCase();
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
        return route.abort('blockedbyclient');
      }
      if (['media', 'font'].includes(req.resourceType())) {
        return route.abort();
      }
      return route.continue();
    });

    const readPerKind = new Map<ScannedPage['kind'], number>();

    while (queue.length > 0 && pages.length < maxPages) {
      if (Date.now() - startedAtMs >= timeoutMs - 5000) {
        timedOut = true;
        break;
      }

      queue.sort((a, b) => b.priority - a.priority);
      const item = queue.shift()!;
      if (visitedSet.has(item.url)) continue;

      if ((readPerKind.get(item.kind) ?? 0) >= (MAX_PER_KIND[item.kind] ?? Infinity)) {
        continue;
      }

      if (!isPathAllowedByRobots(robotsRules, item.url)) {
        blockedByRobots.push(item.url);
        continue;
      }

      visitedSet.add(item.url);

      if (pages.length > 0 && requestDelayMs > 0) {
        await sleep(requestDelayMs);
      }

      // Handle PDF links directly
      if (item.kind === 'pdf' || /\.pdf(\?|$)/i.test(item.url)) {
        const pdf = await parsePdfFromUrl(item.url, userAgent, allowPrivate);
        if (pdf) {
          pages.push({
            url: item.url,
            finalUrl: pdf.finalUrl,
            statusCode: pdf.statusCode,
            kind: classifyPageKind(item.url) === 'pdf' ? 'privacy' : classifyPageKind(item.url),
            title: 'PDF-документ',
            text: pdf.text,
            forms: [],
            links: [],
            hasCartOrCheckout: false,
            hasKazakhVersionLink: false,
            hasRussianVersionLink: false,
            isPdf: true,
          });
        } else {
          failedUrls.push({ url: item.url, reason: 'Не удалось скачать или прочитать PDF (лимит 10 МБ)' });
        }
        continue;
      }

      try {
        // Preflight redirect chain with safeFetch so SSRF redirects are rejected early.
        // On non-SSRF errors (e.g. expired/self-signed TLS certificate), let Chromium load the URL
        // with ignoreHTTPSErrors: true while CDP Fetch still blocks every redirect hop to private IPs.
        let safeNavUrl = item.url;
        let preflightStatus: number | undefined;
        try {
          const preflight = await safeFetch(
            item.url,
            { method: 'GET', headers: { 'User-Agent': userAgent } },
            { timeoutMs: 12000, maxRedirects: 5, allowPrivate }
          );
          safeNavUrl = preflight.finalUrl;
          preflightStatus = preflight.response.status;
          try {
            await preflight.response.body?.cancel();
          } catch {
            // ignore
          }
        } catch (preflightErr) {
          if (preflightErr instanceof SsrfBlockedError) {
            throw preflightErr;
          }
          // Non-SSRF failure (likely broken TLS / self-signed cert) -> let Chromium open it directly
          safeNavUrl = item.url;
        }

        await assertPublicUrl(safeNavUrl, { allowPrivate });

        const response = await page.goto(safeNavUrl, {
          waitUntil: 'domcontentloaded',
          timeout: 20000,
        });

        const finalUrl = page.url();
        await assertPublicUrl(finalUrl, { allowPrivate });

        // If home redirected (site.kz -> www.site.kz OR moved to another public domain), adopt the new origin
        if (item.kind === 'home' && /^https?:\/\//i.test(finalUrl)) {
          effectiveBaseUrl = new URL(finalUrl).origin;
        }

        const statusCode = response?.status() ?? preflightStatus ?? 200;

        // The same page reached by another address (redirect, http/https, www) must not count twice.
        if (pages.some((p) => p.finalUrl === finalUrl)) {
          visitedSet.add(finalUrl);
          continue;
        }
        visitedSet.add(finalUrl);

        await page.waitForTimeout(700);
        // Stores, prices and contacts often load after the page itself.
        await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => undefined);

        const data = await extractPageData(page, finalUrl);
        for (const tr of detectTrackers(data.html)) {
          if (!trackerMap.has(tr.name)) trackerMap.set(tr.name, tr);
        }

        let screenshotBase64: string | null = null;
        let screenshotKey: string | null = null;
        if (
          takeScreenshots &&
          statusCode < 400 &&
          (item.kind === 'home' ||
            data.forms.length > 0 ||
            ['privacy', 'consent', 'offer', 'contacts'].includes(item.kind)) &&
          pages.length < 8
        ) {
          try {
            const buf = await page.screenshot({ type: 'png', fullPage: false, timeout: 8000 });
            screenshotBase64 = buf.toString('base64');
            screenshotKey = `raw-${crypto.randomUUID()}.png`;
          } catch {
            // screenshot failure should not break scan
          }
        }

        pages.push({
          url: item.url,
          finalUrl,
          statusCode,
          kind: item.kind,
          title: data.title,
          text: data.text,
          html: data.html,
          forms: data.forms,
          links: data.links.slice(0, 150),
          telLinks: data.telLinks,
          screenshotKey,
          screenshotBase64,
          hasCartOrCheckout: data.hasCartOrCheckout,
          hasKazakhVersionLink: data.hasKazakhVersionLink,
          hasRussianVersionLink: data.hasRussianVersionLink,
          hasLanguageMenu: data.hasLanguageMenu,
          isPdf: false,
        });
        readPerKind.set(item.kind, (readPerKind.get(item.kind) ?? 0) + 1);

        const progressPct = Math.min(70, Math.round(10 + (pages.length / maxPages) * 60));
        await options.onProgress?.(progressPct, `Просмотрено страниц: ${pages.length}/${maxPages}`);

        // Enqueue same-site links (handles site.kz <-> www.site.kz cleanly!)
        for (const link of data.links) {
          try {
            const u = new URL(link.href);
            u.hash = '';
            const cleanUrl = u.toString();
            if (!isSameSiteUrl(cleanUrl, effectiveBaseUrl)) continue;
            if (/\.(jpg|jpeg|png|gif|svg|webp|ico|css|js|woff|woff2|zip|rar|mp4|mp3)$/i.test(u.pathname)) {
              continue;
            }
            if (queuedSet.has(cleanUrl) || visitedSet.has(cleanUrl)) continue;

            const kind = classifyPageKind(cleanUrl, link.text);
            queuedSet.add(cleanUrl);
            queue.push({ url: cleanUrl, kind, priority: pagePriority(kind) + linkBonus(kind, cleanUrl, link.text) });
          } catch {
            // ignore invalid link
          }
        }
      } catch (err) {
        if (err instanceof SsrfBlockedError) {
          if (item.kind === 'home') throw err;
          failedUrls.push({ url: item.url, reason: err.message });
        } else {
          failedUrls.push({
            url: item.url,
            reason: describeLoadError(err),
          });
        }
      }
    }
  } finally {
    if (browser) await browser.close();
  }

  const unreadPages = queue.filter((q) => !visitedSet.has(q.url)).map((q) => ({ url: q.url, kind: q.kind }));

  const readable = pages.filter((p) => p.statusCode > 0 && p.statusCode < 400);
  const consentPage = readable.find((p) => p.kind === 'consent');
  const policyPage = readable.find((p) => p.kind === 'privacy');
  const offerPage = readable.find((p) => p.kind === 'offer');

  return {
    targetUrl: options.url,
    normalizedUrl,
    siteType: options.siteType,
    isLicensed: options.isLicensed,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAtMs,
    pages,
    visitedUrls: pages.map((p) => p.finalUrl || p.url),
    blockedByRobots,
    failedUrls,
    unreadPages,
    tlsInfo,
    serverGeo,
    trackersFound: Array.from(trackerMap.values()),
    robotsTxtFound: robotsRules.found,
    sitemapOrLinksCount: queuedSet.size,
    consentText: consentPage?.text || null,
    consentUrl: consentPage?.finalUrl || null,
    policyText: policyPage?.text || null,
    policyUrl: policyPage?.finalUrl || null,
    offerText: offerPage?.text || null,
    offerUrl: offerPage?.finalUrl || null,
    formsCount: readable.reduce((acc, p) => acc + p.forms.length, 0),
    timedOut,
  };
}
