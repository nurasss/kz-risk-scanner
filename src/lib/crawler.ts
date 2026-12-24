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

function classifyPageKind(urlStr: string, linkText = ''): ScannedPage['kind'] {
  const combined = `${urlStr} ${linkText}`.toLowerCase();
  if (/\.pdf(\?|$)/i.test(urlStr)) return 'pdf';
  if (/consent|soglasie|согласи|келісім/.test(combined)) return 'consent';
  if (/privacy|policy|politika|политик|конфиденциал|құпиялылық|персональн/.test(combined)) return 'privacy';
  if (/offer|oferta|terms|dogovor|оферт|договор|условия|шарт/.test(combined)) return 'offer';
  if (/delivery|shipping|dostavk|доставк|жеткізу|оплат|return|возврат|қайтару/.test(combined)) return 'delivery';
  if (/contact|kontakt|контакт|байланыс|about|о-нас|компани/.test(combined)) return 'contacts';
  if (/product|catalog|katalog|shop|tovar|item|service|uslug|тауар|қызмет|товар|услуг|катал/.test(combined)) return 'product';
  if (/form|zayavk|order|zakaz|callback|заявк|заказ|корзин|cart|checkout/.test(combined)) return 'form';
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
  hasCartOrCheckout: boolean;
  hasKazakhVersionLink: boolean;
  hasRussianVersionLink: boolean;
}> {
  return page.evaluate(
    ({ pageUrl, foreignPatterns }) => {
      const title = document.title || '';
      const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120000);
      const html = (document.documentElement?.outerHTML || '').slice(0, 300000);

      const links = Array.from(document.querySelectorAll('a[href]'))
        .map((a) => {
          const rawHref = a.getAttribute('href') || '';
          let abs = rawHref;
          try {
            abs = new URL(rawHref, pageUrl).toString();
          } catch {
            abs = '';
          }
          return { href: abs, text: (a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120) };
        })
        .filter((l) => l.href.startsWith('http://') || l.href.startsWith('https://'));

      const formEls = Array.from(document.querySelectorAll('form'));
      const forms = formEls.map((form) => {
        const rawAction = form.getAttribute('action') || pageUrl;
        let absAction = pageUrl;
        try {
          absAction = new URL(rawAction, pageUrl).toString();
        } catch {
          absAction = rawAction;
        }
        const method = (form.getAttribute('method') || 'GET').toUpperCase();

        const inputs = Array.from(form.querySelectorAll('input, textarea, select'));
        const fields = inputs.map((el) => {
          const id = el.getAttribute('id') || '';
          const labelEl = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : el.closest('label');
          return {
            tag: el.tagName.toLowerCase(),
            type: (el.getAttribute('type') || 'text').toLowerCase(),
            name: el.getAttribute('name') || '',
            placeholder: el.getAttribute('placeholder') || '',
            label: (labelEl?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120),
            required: el.hasAttribute('required'),
          };
        });

        const checkboxes = Array.from(form.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
        const checkboxPrechecked = checkboxes.some((cb) => cb.checked || cb.hasAttribute('checked'));
        const checkboxLabels = checkboxes.map((cb) => {
          const id = cb.getAttribute('id') || '';
          const lbl = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : cb.closest('label');
          return (lbl?.textContent || cb.parentElement?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200);
        });

        const formLinks = Array.from(form.querySelectorAll('a[href]')).map((a) => ({
          href: a.getAttribute('href') || '',
          text: (a.textContent || '').replace(/\s+/g, ' ').trim(),
        }));
        const consentLink = formLinks.find((l) =>
          /соглас|политик|конфиденциал|персональн|privacy|consent|келісім|құпия/i.test(`${l.text} ${l.href}`)
        );

        const surroundingText = (form.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 600);
        const iframeSrcs = Array.from(form.querySelectorAll('iframe[src]')).map((i) => i.getAttribute('src') || '').join(' ');
        const checkTarget = `${absAction} ${iframeSrcs}`;

        let foreignServiceName: string | null = null;
        for (const fp of foreignPatterns) {
          if (new RegExp(fp.source, 'i').test(checkTarget)) {
            foreignServiceName = fp.name;
            break;
          }
        }

        const submitsOverHttp =
          pageUrl.startsWith('http://') || absAction.startsWith('http://');

        return {
          pageUrl,
          action: absAction,
          method,
          fields,
          surroundingText,
          hasCheckbox: checkboxes.length > 0,
          checkboxCount: checkboxes.length,
          checkboxPrechecked,
          checkboxLabels,
          hasConsentLink: Boolean(consentLink),
          consentLinkHref: consentLink ? consentLink.href : null,
          consentLinkText: consentLink ? consentLink.text : null,
          isForeignService: Boolean(foreignServiceName),
          foreignServiceName,
          submitsOverHttp,
          snippet: surroundingText.slice(0, 220),
        };
      });

      // Also detect standalone embedded foreign form iframes (Google Forms, Typeform, etc.)
      const iframes = Array.from(document.querySelectorAll('iframe[src]'));
      for (const iframe of iframes) {
        const src = iframe.getAttribute('src') || '';
        for (const fp of foreignPatterns) {
          if (new RegExp(fp.source, 'i').test(src)) {
            forms.push({
              pageUrl,
              action: src,
              method: 'EMBED',
              fields: [{ tag: 'iframe', type: 'embed', name: fp.name, placeholder: '', label: fp.name, required: false }],
              surroundingText: (iframe.parentElement?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 400),
              hasCheckbox: false,
              checkboxCount: 0,
              checkboxPrechecked: false,
              checkboxLabels: [],
              hasConsentLink: /соглас|политик|privacy|consent/i.test(iframe.parentElement?.textContent || ''),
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

      const langLinkTexts = links.map((l) => `${l.text} ${l.href}`.toLowerCase());
      const hasKazakhVersionLink = langLinkTexts.some(
        (s) => /\b(қаз|kz|kk)\b/.test(s) || /\/(kz|kk)(\/|$|\?)/.test(s)
      );
      const hasRussianVersionLink = langLinkTexts.some(
        (s) => /\b(рус|ru)\b/.test(s) || /\/ru(\/|$|\?)/.test(s)
      );

      return {
        title,
        text,
        html,
        forms,
        links,
        hasCartOrCheckout,
        hasKazakhVersionLink,
        hasRussianVersionLink,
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
  const origin = initialCheck.url.origin;
  const host = initialCheck.url.hostname;

  await options.onProgress?.(5, 'Проверка адреса и сертификата');

  const [tlsInfo, serverGeo, robotsRules] = await Promise.all([
    inspectTlsCertificate(normalizedUrl),
    lookupServerGeo(initialCheck.resolvedIps[0] || null, host),
    fetchRobotsTxt(origin, userAgent, allowPrivate),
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
      ignoreHTTPSErrors: true, // so we can inspect expiring/invalid certs instead of crashing
      javaScriptEnabled: true,
    });

    const page = await context.newPage();
    page.setDefaultTimeout(15000);

    // CRITICAL: Block ALL form submissions, POST/PUT/DELETE/PATCH requests, and SSRF targets
    await page.route('**/*', async (route) => {
      const req = route.request();
      const method = req.method().toUpperCase();
      const reqUrl = req.url();

      // NEVER submit foreign forms!
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
        return route.abort('blockedbyclient');
      }

      if (reqUrl.startsWith('http://') || reqUrl.startsWith('https://')) {
        try {
          await assertPublicUrl(reqUrl, { allowPrivate });
        } catch {
          return route.abort('blockedbyclient');
        }
      }

      // Skip heavy media assets to keep crawl fast under 3 min
      const resourceType = req.resourceType();
      if (['media', 'font'].includes(resourceType)) {
        return route.abort();
      }

      return route.continue();
    });

    let productCount = 0;

    while (queue.length > 0 && pages.length < maxPages) {
      if (Date.now() - startedAtMs >= timeoutMs - 5000) {
        timedOut = true;
        break;
      }

      queue.sort((a, b) => b.priority - a.priority);
      const item = queue.shift()!;
      if (visitedSet.has(item.url)) continue;

      if (!isPathAllowedByRobots(robotsRules, item.url)) {
        blockedByRobots.push(item.url);
        continue;
      }

      visitedSet.add(item.url);

      // Rate limit: max 1 req/sec to the target site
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
        await assertPublicUrl(item.url, { allowPrivate });
        const response = await page.goto(item.url, {
          waitUntil: 'domcontentloaded',
          timeout: 20000,
        });

        // Verify final URL after redirects against SSRF!
        const finalUrl = page.url();
        await assertPublicUrl(finalUrl, { allowPrivate });

        // Give JS forms a brief chance to hydrate
        await page.waitForTimeout(800);

        const data = await extractPageData(page, finalUrl);
        for (const tr of detectTrackers(data.html)) {
          if (!trackerMap.has(tr.name)) trackerMap.set(tr.name, tr);
        }

        // Capture screenshot for home, contacts, policy/consent/offer, or pages with forms
        let screenshotBase64: string | null = null;
        let screenshotKey: string | null = null;
        if (
          takeScreenshots &&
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

        const scannedPage: ScannedPage = {
          url: item.url,
          finalUrl,
          statusCode: response?.status() || 200,
          kind: item.kind,
          title: data.title,
          text: data.text,
          html: data.html,
          forms: data.forms,
          links: data.links.slice(0, 150),
          screenshotKey,
          screenshotBase64,
          hasCartOrCheckout: data.hasCartOrCheckout,
          hasKazakhVersionLink: data.hasKazakhVersionLink,
          hasRussianVersionLink: data.hasRussianVersionLink,
          isPdf: false,
        };
        pages.push(scannedPage);

        const progressPct = Math.min(70, Math.round(10 + (pages.length / maxPages) * 60));
        await options.onProgress?.(progressPct, `Просмотрено страниц: ${pages.length}/${maxPages}`);

        // Enqueue same-origin links by priority
        for (const link of data.links) {
          try {
            const u = new URL(link.href);
            u.hash = '';
            const cleanUrl = u.toString();
            if (u.origin !== origin) continue;
            if (/\.(jpg|jpeg|png|gif|svg|webp|ico|css|js|woff|woff2|zip|rar|mp4|mp3)$/i.test(u.pathname)) {
              continue;
            }
            if (queuedSet.has(cleanUrl) || visitedSet.has(cleanUrl)) continue;

            const kind = classifyPageKind(cleanUrl, link.text);
            if (kind === 'product' && productCount >= 3) continue;
            if (kind === 'product') productCount++;

            queuedSet.add(cleanUrl);
            queue.push({ url: cleanUrl, kind, priority: pagePriority(kind) });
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
            reason: err instanceof Error ? err.message : 'Ошибка загрузки страницы',
          });
        }
      }
    }
  } finally {
    if (browser) await browser.close();
  }

  // Locate primary policy, consent, and offer texts
  const consentPage = pages.find((p) => p.kind === 'consent');
  const policyPage = pages.find((p) => p.kind === 'privacy');
  const offerPage = pages.find((p) => p.kind === 'offer');

  const consentText = consentPage?.text || null;
  const policyText = policyPage?.text || null;
  const offerText = offerPage?.text || null;

  const finishedAt = new Date().toISOString();

  return {
    targetUrl: options.url,
    normalizedUrl,
    siteType: options.siteType,
    isLicensed: options.isLicensed,
    startedAt,
    finishedAt,
    durationMs: Date.now() - startedAtMs,
    pages,
    visitedUrls: pages.map((p) => p.finalUrl || p.url),
    blockedByRobots,
    failedUrls,
    tlsInfo,
    serverGeo,
    trackersFound: Array.from(trackerMap.values()),
    robotsTxtFound: robotsRules.found,
    sitemapOrLinksCount: queuedSet.size,
    consentText,
    consentUrl: consentPage?.finalUrl || null,
    policyText,
    policyUrl: policyPage?.finalUrl || null,
    offerText,
    offerUrl: offerPage?.finalUrl || null,
    formsCount: pages.reduce((acc, p) => acc + p.forms.length, 0),
    timedOut,
  };
}
