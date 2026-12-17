import { test, expect, firefox, type Browser, type BrowserContextOptions } from "@playwright/test";

/**
 * Hydration regression test (handoff fix-hydration-and-404, 2026-11-11).
 *
 * Loads several page types under timezone/locale combinations that differ
 * from the server's and fails on any React hydration error (#418/#423/#425).
 * Event URLs come from the live sitemap so the test doesn't rot as events
 * expire.
 *
 * The "stored preference" variants matter: the original bug only fired for
 * visitors who had once picked "Your time" (localStorage), so a plain
 * timezone/locale override does not reproduce it.
 *
 *   BASE_URL=https://events.danceresource.org npx playwright test apps/web/e2e/hydration.spec.ts
 */

const BASE = (process.env.BASE_URL ?? "https://events.danceresource.org").replace(/\/$/, "");
const FIXED_PATHS = [
  "/events",
  "/events/in/gb/london",
  "/series/saturday-noon-rome",
  "/hosts/christian-de-sousa",
];
const HYDRATION = /Minified React error #(418|423|425)|Hydration failed|did not match|hydrat/i;

type Variant = {
  name: string;
  context: BrowserContextOptions;
  /** "Your time" saved in localStorage before the page loads. */
  storedUserTime?: boolean;
  /** dr_locale cookie, as set by the locale switcher. */
  localeCookie?: string;
  /**
   * Run in Firefox: Playwright's Chromium ships no locale data for Icelandic,
   * Georgian and Zulu, so numbers and language/country names it formats come
   * out in English there (a test-browser artifact; desktop Chrome and Firefox
   * have the data).
   */
  firefox?: boolean;
};

const VARIANTS: Variant[] = [
  { name: "Europe/Belgrade sr-Latn-RS", context: { timezoneId: "Europe/Belgrade", locale: "sr-Latn-RS" } },
  { name: "Asia/Tokyo de-DE", context: { timezoneId: "Asia/Tokyo", locale: "de-DE" } },
  { name: "America/Los_Angeles en-US", context: { timezoneId: "America/Los_Angeles", locale: "en-US" } },
  {
    name: "Europe/Belgrade + stored 'Your time'",
    context: { timezoneId: "Europe/Belgrade", locale: "sr-Latn-RS" },
    storedUserTime: true,
  },
  {
    name: "Asia/Tokyo + stored 'Your time' + dr_locale=de",
    context: { timezoneId: "Asia/Tokyo", locale: "de-DE" },
    storedUserTime: true,
    localeCookie: "de",
  },
  // Site language differs from the browser language: dates must follow the
  // site language on the server and in the browser alike.
  { name: "dr_locale=ja, browser en-US", context: { timezoneId: "America/New_York", locale: "en-US" }, localeCookie: "ja" },
  { name: "dr_locale=ar, browser de-DE", context: { timezoneId: "Asia/Dubai", locale: "de-DE" }, localeCookie: "ar" },
  { name: "dr_locale=th, browser en-GB", context: { timezoneId: "Asia/Bangkok", locale: "en-GB" }, localeCookie: "th" },
  { name: "dr_locale=ru, browser ja-JP", context: { timezoneId: "Europe/Moscow", locale: "ja-JP" }, localeCookie: "ru" },
  { name: "dr_locale=sr, browser en-US", context: { timezoneId: "Europe/Belgrade", locale: "en-US" }, localeCookie: "sr" },
  // Chromium has no locale data for these three (see Variant.firefox); dates come
  // from the site's own table (lib/fixedLocaleDates.ts) on both sides.
  { name: "dr_locale=is, browser en-US", context: { timezoneId: "Atlantic/Reykjavik", locale: "en-US" }, localeCookie: "is", firefox: true },
  { name: "dr_locale=ka, browser en-US", context: { timezoneId: "Asia/Tbilisi", locale: "en-US" }, localeCookie: "ka", firefox: true },
  { name: "dr_locale=zu, browser en-US", context: { timezoneId: "Africa/Johannesburg", locale: "en-US" }, localeCookie: "zu", firefox: true },
];

/**
 * Dates are wrapped in <LocalDate> with suppressHydrationWarning, so React
 * itself stays quiet if the server and the browser format a date differently.
 * LocalDate compares after hydration and reports it; this is what fails here.
 */
const DATE_MISMATCH = /\[date-mismatch\]/;

for (const variant of VARIANTS) {
  test(`no hydration errors (${variant.name})`, async ({ browser, request }) => {
    test.setTimeout(180_000);
    const xml = await (await request.get(`${BASE}/sitemap-events-1.xml`)).text();
    const eventPaths = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)]
      .slice(0, 4)
      .map((m) => new URL(m[1]).pathname);
    expect(eventPaths.length, "sitemap-events-1.xml returned no event URLs").toBeGreaterThan(0);

    const ownBrowser: Browser | null = variant.firefox ? await firefox.launch() : null;
    const context = await (ownBrowser ?? browser).newContext(variant.context);
    if (variant.storedUserTime) {
      await context.addInitScript(() => {
        try {
          window.localStorage.setItem("dr-events-time-display-mode", "user");
        } catch {
          // storage blocked: nothing to set
        }
      });
    }
    if (variant.localeCookie) {
      await context.addCookies([{ name: "dr_locale", value: variant.localeCookie, url: BASE }]);
    }

    const failures: string[] = [];
    for (const path of [...FIXED_PATHS, ...eventPaths]) {
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => {
        if (m.type() === "error") errors.push(m.text());
      });
      await page.goto(BASE + path, { waitUntil: "load" });
      await page.waitForTimeout(2000); // let hydration finish
      const bad = errors.filter((e) => HYDRATION.test(e) || DATE_MISMATCH.test(e));
      if (bad.length) failures.push(`${path}: ${bad.length} hydration error(s), first: ${bad[0].slice(0, 160)}`);
      const flagged = await page.locator("[data-date-mismatch]").count();
      if (flagged) failures.push(`${path}: ${flagged} date(s) differ between server and browser`);
      await page.close();
    }

    await context.close();
    await ownBrowser?.close();
    expect(failures, failures.join("\n")).toEqual([]);
  });
}

/**
 * The check above must catch a server/browser date difference even though
 * React's warning is suppressed: serve an event page whose server HTML has
 * one date changed and expect it to be reported.
 */
test("a date that differs between server HTML and browser is detected", async ({ browser, request }) => {
  test.setTimeout(90_000);
  const xml = await (await request.get(`${BASE}/sitemap-events-1.xml`)).text();
  const eventPaths = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].slice(0, 6).map((m) => new URL(m[1]).pathname);
  const context = await browser.newContext({ timezoneId: "Europe/Berlin", locale: "de-DE" });
  await context.addCookies([{ name: "dr_locale", value: "de", url: BASE }]);
  let tested = 0;
  for (const path of eventPaths) {
    const page = await context.newPage();
    let tampered = false;
    await page.route(BASE + path, async (route) => {
      const response = await route.fetch();
      const html = await response.text();
      const changed = html.replace(/(<span[^>]*data-local-date=""[^>]*>)([^<]+)(<\/span>)/, (_m, open, _text, close) => {
        tampered = true;
        return `${open}01. Jan. 1999${close}`;
      });
      await route.fulfill({ response, body: changed });
    });
    const logs: string[] = [];
    page.on("console", (m) => logs.push(m.text()));
    await page.goto(BASE + path, { waitUntil: "load" });
    await page.waitForTimeout(2000);
    if (!tampered) {
      await page.close();
      continue;
    }
    tested += 1;
    expect(await page.locator("[data-date-mismatch]").count(), path).toBeGreaterThan(0);
    expect(logs.some((l) => DATE_MISMATCH.test(l) && l.includes("01. Jan. 1999")), path).toBe(true);
    await page.close();
    break;
  }
  await context.close();
  expect(tested, "no event page with a <LocalDate> in its server HTML").toBe(1);
});

/**
 * Server output, before any JavaScript runs: dates in the raw HTML are
 * already in the site language. With hydration warnings suppressed, a server
 * that fell back to English would otherwise go unnoticed.
 */
const SERVER_LOCALES: Array<{ locale: string; expect: RegExp; notEnglish: boolean }> = [
  // German shares Jan/Feb/Apr/Aug/Nov with English; check the months that differ.
  { locale: "de", expect: /\d{1,2}\.\s?(Jan|Feb|März|Apr|Mai|Juni|Juli|Aug|Sept|Okt|Nov|Dez)\.?\s/, notEnglish: true },
  { locale: "sr", expect: /\d{1,2}\.\s?(jan|feb|mar|apr|maj|jun|jul|avg|sep|okt|nov|dec)\.?\s/, notEnglish: false },
  { locale: "ja", expect: /\d{1,2}月\d{1,2}日/, notEnglish: true },
  { locale: "ar", expect: /(يناير|فبراير|مارس|أبريل|مايو|يونيو|يوليو|أغسطس|سبتمبر|أكتوبر|نوفمبر|ديسمبر)/, notEnglish: true },
  { locale: "th", expect: /(ม\.ค\.|ก\.พ\.|มี\.ค\.|เม\.ย\.|พ\.ค\.|มิ\.ย\.|ก\.ค\.|ส\.ค\.|ก\.ย\.|ต\.ค\.|พ\.ย\.|ธ\.ค\.)/, notEnglish: true },
  { locale: "is", expect: /\d{1,2}\. (jan\.|feb\.|mar\.|apr\.|maí|jún\.|júl\.|ágú\.|sep\.|okt\.|nóv\.|des\.) 20\d\d/, notEnglish: true },
  { locale: "ka", expect: /\d{1,2} (იან|თებ|მარ|აპრ|მაი|ივნ|ივლ|აგვ|სექ|ოქტ|ნოე|დეკ)\.? 20\d\d/, notEnglish: true },
  // Zulu short months mostly match English ("Jan", "Nov"); December is "Dis".
  { locale: "zu", expect: /(Jan|Feb|Mas|Eph|Mey|Jun|Jul|Aga|Sep|Okt|Nov|Dis) \d{1,2}, 20\d\d/, notEnglish: false },
];
// English short months; for German only the ones spelled differently.
const ENGLISH_MONTH = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/;
const ENGLISH_ONLY_MONTH_DE = /\b(Mar|May|Jun|Jul|Oct|Dec)\b/;

for (const { locale, expect: pattern, notEnglish } of SERVER_LOCALES) {
  test(`server HTML dates are already in the site language (${locale})`, async ({ request }) => {
    test.setTimeout(90_000);
    const xml = await (await request.get(`${BASE}/sitemap-events-1.xml`)).text();
    const eventPaths = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].slice(0, 2).map((m) => new URL(m[1]).pathname);
    const dates: string[] = [];
    for (const path of ["/events", "/hosts/christian-de-sousa", ...eventPaths]) {
      const res = await request.get(BASE + path, { headers: { cookie: `dr_locale=${locale}`, "accept-language": "en-US" } });
      expect(res.status(), path).toBe(200);
      const html = await res.text();
      for (const m of html.matchAll(/<span[^>]*data-local-date=""[^>]*>([^<]+)<\/span>/g)) dates.push(`${path}: ${m[1]}`);
    }
    expect(dates.length, "no server-rendered dates found").toBeGreaterThan(0);
    if (process.env.PRINT_DATES) console.log(`${locale}:\n  ${dates.slice(0, 12).join("\n  ")}`);
    for (const d of dates) {
      expect(d, `${locale}: ${d}`).toMatch(pattern);
      expect(d, `${locale}: ${d}`).toMatch(/20\d\d/); // Gregorian year
      expect(d, `${locale}: ${d}`).not.toMatch(/[\u0660-\u0669\u06f0-\u06f9\u0e50-\u0e59]/); // Latin digits
      if (notEnglish) expect(d, `${locale}: ${d}`).not.toMatch(locale === "de" ? ENGLISH_ONLY_MONTH_DE : ENGLISH_MONTH);
    }
  });
}
