import slugify from "slugify";

/**
 * Automatic event slugs. Used for every save of an event that has never been
 * published and has no hand-set slug (services/eventSlugService.ts); once an
 * event has been published its slug only changes when someone edits it.
 *
 * Preference order (first free candidate wins):
 *   1. title + city                         emerging-waves-den-haag
 *   2. (1) + start date, if no date yet     emerging-waves-den-haag-2027-02-04
 *   3. (2) + organizer surname              emerging-waves-den-haag-2027-02-04-freitas
 *   4. (3) + numeric suffix                 emerging-waves-den-haag-2027-02-04-freitas-2   (last resort)
 *
 * A long title keeps a date at its end after the cut, and the city is left
 * out when the title already names it.
 *
 * Non-Latin titles are transliterated (any-ascii) before slugifying, so a
 * Hebrew or Cyrillic title no longer collapses to "item". When the title is a
 * placeholder ("TBD") or transliterates to nothing usable, the slug is built
 * from city + organizer instead. Nothing ever produces "item-NNN".
 */

const MAX_SLUG_LENGTH = 90;
const MAX_TITLE_PART_LENGTH = 60;

const PLACEHOLDER_TITLE_SLUGS = new Set([
  "tbd", "tba", "tbc", "to-be-announced", "to-be-determined", "to-be-confirmed",
  "untitled", "untitled-event", "no-title", "event", "new-event", "test", "test-event",
  "n-a", "na", "none", "null", "undefined", "item",
]);

// Path words a future /events/<word>/… route may need (e.g. city pages at
// /events/in/<country>/<city>, proposal B). Never hand them out as event slugs.
const RESERVED_EVENT_SLUGS = new Set(["in", "series", "new", "search", "map", "near", "online"]);

type AnyAscii = (value: string) => string;
let anyAsciiPromise: Promise<AnyAscii> | null = null;

// any-ascii ships as ESM only; the API compiles to CommonJS on Node 20, where
// require() of an ES module is unavailable. A dynamic import works in both.
function loadAnyAscii(): Promise<AnyAscii> {
  anyAsciiPromise ??= import("any-ascii").then((mod) => {
    const fn = (mod as { default?: unknown }).default ?? mod;
    return fn as AnyAscii;
  });
  return anyAsciiPromise;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", ndash: "-", mdash: "-",
  reg: "®", trade: "™", copy: "©",
};

// Imported titles sometimes still carry entities ("A &amp; B"), which used to
// slugify to "a-andamp-b".
function decodeEntities(value: string): string {
  let out = value;
  for (let i = 0; i < 2 && out.includes("&"); i += 1) {
    out = out.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, ref: string) => {
      if (ref[0] === "#") {
        const code = ref[1]?.toLowerCase() === "x" ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : match;
      }
      return NAMED_ENTITIES[ref.toLowerCase()] ?? match;
    });
  }
  return out;
}

export async function toSlugPart(value: string | null | undefined): Promise<string> {
  if (!value) return "";
  const anyAscii = await loadAnyAscii();
  // Trademark signs transliterate to "(R)"/"TM" ("5Rhythms®" → "5rhythmsr"); drop them.
  const ascii = anyAscii(decodeEntities(value).normalize("NFC").replace(/[®™©℠℗]/g, ""));
  return slugify(ascii, { lower: true, strict: true, trim: true });
}

function truncateSlug(slug: string, max: number): string {
  if (slug.length <= max) return slug;
  const cut = slug.slice(0, max);
  const lastHyphen = cut.lastIndexOf("-");
  return (lastHyphen > max / 2 ? cut.slice(0, lastHyphen) : cut).replace(/-+$/, "");
}

function containsTokens(haystack: string, needle: string): boolean {
  return `-${haystack}-`.includes(`-${needle}-`);
}

/** Joins parts, skipping a part already present or one that would push the slug past the limit. */
function joinParts(...parts: string[]): string {
  const tokens: string[] = [];
  for (const part of parts) {
    if (!part) continue;
    // Skip a part already present ("ecstatic-dance-london" + "london").
    if (tokens.length && containsTokens(tokens.join("-"), part)) continue;
    // A later part (city, date, surname) is dropped whole rather than cut in half.
    if (tokens.length && [...tokens, part].join("-").length > MAX_SLUG_LENGTH) continue;
    tokens.push(part);
  }
  return truncateSlug(tokens.join("-"), MAX_SLUG_LENGTH);
}

// ---------------------------------------------------------------------------
// Dates in titles
// ---------------------------------------------------------------------------

// Every UI locale (apps/web/i18n/messages). Month names of all of them, after
// transliteration, are what counts as a month word in a slug.
const MONTH_LOCALES = [
  "ar", "cs", "da", "de", "el", "en", "es", "fi", "fr", "he", "hi", "hr", "hu", "id", "is", "it", "ja", "ka",
  "ko", "nl", "nb", "pl", "pt", "ro", "ru", "sk", "sl", "sr-Latn", "sv", "th", "tr", "uk", "vi", "zh", "zu",
];

let monthWordsPromise: Promise<Set<string>> | null = null;

function loadMonthWords(): Promise<Set<string>> {
  monthWordsPromise ??= (async () => {
    const words = new Set<string>();
    const add = async (value: string) => {
      const slug = await toSlugPart(value.replace(/\./g, ""));
      // Single-token words only; "sept" and "septembre" both count.
      if (slug && !slug.includes("-") && /^[a-z]{3,}$/.test(slug)) words.add(slug);
    };
    for (const locale of MONTH_LOCALES) {
      for (let m = 0; m < 12; m += 1) {
        const date = new Date(Date.UTC(2027, m, 15));
        for (const month of ["long", "short"] as const) {
          for (const fmt of [{ month }, { month, day: "numeric" as const }]) {
            try {
              const parts = new Intl.DateTimeFormat(locale, { ...fmt, timeZone: "UTC" }).formatToParts(date);
              for (const part of parts) if (part.type === "month") await add(part.value);
            } catch {
              // Locale data missing on this runtime: skip it.
            }
          }
        }
      }
    }
    // Common English abbreviations Intl does not produce on its own.
    for (const extra of ["sept", "febr"]) words.add(extra);
    return words;
  })();
  return monthWordsPromise;
}

const YEAR_RE = /^(19|20)\d{2}$/;
const DAY_RE = /^(0?[1-9]|[12]\d|3[01])(st|nd|rd|th|er|e|eme|o|a)?$/;
const MONTH_NUM_RE = /^(0?[1-9]|1[0-2])$/;

/**
 * Length (in tokens) of a full date (day, month, year) that ends `tokens`, or 0.
 * Accepted: 4-fevrier-2027, february-4-2027, 4-2-2027, 2027-02-04.
 */
function trailingDateLength(tokens: string[], months: Set<string>): number {
  const n = tokens.length;
  if (n < 3) return 0;
  const [a, b, c] = tokens.slice(n - 3);
  if (YEAR_RE.test(c)) {
    if (DAY_RE.test(a) && (months.has(b) || MONTH_NUM_RE.test(b))) return 3;
    if (months.has(a) && DAY_RE.test(b)) return 3;
  }
  if (YEAR_RE.test(a) && MONTH_NUM_RE.test(b) && DAY_RE.test(c)) return 3;
  return 0;
}

/** True when a slug already names a date: a full date anywhere, or a day next to a month word. */
async function slugHasDate(slug: string): Promise<boolean> {
  const months = await loadMonthWords();
  const tokens = slug.split("-").filter(Boolean);
  for (let i = 1; i <= tokens.length; i += 1) {
    const head = tokens.slice(0, i);
    if (trailingDateLength(head, months)) return true;
    const last = head[head.length - 1];
    const prev = head[head.length - 2];
    if (prev && ((DAY_RE.test(prev) && months.has(last)) || (months.has(prev) && DAY_RE.test(last)))) return true;
  }
  return false;
}

/**
 * Title part of the slug. A long title is cut at a word boundary; when it ends
 * in a full date, the date is kept after the cut ("…-a-fribourg-4-fevrier-2027"),
 * so copies of the same event on different days stay distinguishable.
 */
async function titleSlugPart(fullTitleSlug: string): Promise<string> {
  if (fullTitleSlug.length <= MAX_TITLE_PART_LENGTH) return fullTitleSlug;
  const tokens = fullTitleSlug.split("-").filter(Boolean);
  const dateLength = trailingDateLength(tokens, await loadMonthWords());
  if (!dateLength) return truncateSlug(fullTitleSlug, MAX_TITLE_PART_LENGTH);
  const date = tokens.slice(-dateLength).join("-");
  const head = truncateSlug(tokens.slice(0, -dateLength).join("-"), MAX_TITLE_PART_LENGTH);
  return head ? `${head}-${date}` : date;
}

export function isUsableTitleSlug(slug: string): boolean {
  if (!slug || PLACEHOLDER_TITLE_SLUGS.has(slug)) return false;
  // At least two letters: "1", "2-3" or a lone transliterated letter is noise.
  return (slug.match(/[a-z]/g) ?? []).length >= 2;
}

/**
 * Imported locations sometimes carry an address fragment as the city
 * ("East 3370 South Salt Lake City"); that is noise in a URL. Only a short,
 * digit-free value is used.
 */
export function usableCitySlug(citySlug: string): string {
  if (!citySlug || /\d/.test(citySlug)) return "";
  return citySlug.split("-").length <= 4 ? citySlug : "";
}

/**
 * True when the title already names the city, in any of its spellings:
 * "Fribourg - Freiburg", "Cologne / Koeln" and "Bremgarten (AG)" each count
 * as present when one of their names is in the title.
 */
async function titleNamesCity(titleSlug: string, rawCity: string | null | undefined): Promise<boolean> {
  if (!rawCity) return false;
  // "Köln" transliterates to "koln", while cities are often stored as "Koeln".
  const fold = (slug: string) => slug.replace(/([aou])e/g, "$1");
  const titleFolded = fold(titleSlug);
  const names = rawCity.split(/\s*[/,(]\s*|\s+-\s+/).map((name) => name.replace(/\)/g, "").trim());
  for (const name of [rawCity, ...names]) {
    const slug = await toSlugPart(name);
    if (slug.length >= 3 && (containsTokens(titleSlug, slug) || containsTokens(titleFolded, fold(slug)))) return true;
  }
  return false;
}

export function surnameSlug(organizerSlug: string): string {
  const tokens = organizerSlug.split("-").filter(Boolean);
  return tokens.length > 1 ? tokens[tokens.length - 1] : (tokens[0] ?? "");
}

export type EventSlugContext = {
  title: string;
  city?: string | null;
  organizerName?: string | null;
  /** First day of the event in its own timezone, YYYY-MM-DD. Used on a clash. */
  startDate?: string | null;
};

/**
 * Ordered slug candidates, before any numeric suffix. Never empty.
 *
 *   1. title + city                  (city left out when the title names it)
 *   2. (1) + start date              only when the slug has no date yet
 *   3. (2) + organizer surname
 * The last candidate gets -2, -3 … when all are taken.
 */
export async function eventSlugCandidates(ctx: EventSlugContext): Promise<string[]> {
  const [titleFull, cityRaw, organizerPart] = await Promise.all([
    toSlugPart(ctx.title),
    toSlugPart(ctx.city),
    toSlugPart(ctx.organizerName),
  ]);
  const title = await titleSlugPart(titleFull);
  const surname = surnameSlug(organizerPart);
  const startDate = ctx.startDate && /^\d{4}-\d{2}-\d{2}$/.test(ctx.startDate) ? ctx.startDate : "";

  const candidates: string[] = [];
  let base: string;
  if (isUsableTitleSlug(title)) {
    const cityPart = (await titleNamesCity(title, ctx.city)) ? "" : usableCitySlug(cityRaw);
    base = joinParts(title, cityPart);
  } else {
    // Placeholder or untransliterable title: city + organizer.
    const cityPart = usableCitySlug(cityRaw);
    if (cityPart && organizerPart) base = joinParts(cityPart, organizerPart);
    else if (organizerPart) base = organizerPart;
    else if (cityPart) base = joinParts("event", cityPart);
    else base = "event";
  }
  candidates.push(base);
  const dated = startDate && !(await slugHasDate(base)) ? joinParts(base, startDate) : base;
  if (dated !== base) candidates.push(dated);
  if (surname && isUsableTitleSlug(title)) {
    const withSurname = joinParts(dated, surname);
    if (withSurname !== dated) candidates.push(withSurname);
  }
  return Array.from(new Set(candidates.filter(Boolean)));
}

export function isReservedEventSlug(slug: string): boolean {
  return RESERVED_EVENT_SLUGS.has(slug);
}

/** Format of a slug typed by hand: lowercase ASCII words joined by single hyphens. */
export const EVENT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const EVENT_SLUG_MIN_LENGTH = 3;
export { MAX_SLUG_LENGTH as EVENT_SLUG_MAX_LENGTH };

export type ManualSlugProblem = "invalid" | "reserved";

export function checkManualSlugFormat(slug: string): ManualSlugProblem | null {
  if (slug.length < EVENT_SLUG_MIN_LENGTH || slug.length > MAX_SLUG_LENGTH || !EVENT_SLUG_PATTERN.test(slug)) {
    return "invalid";
  }
  if (isReservedEventSlug(slug)) return "reserved";
  return null;
}

/**
 * First free slug. `isFree` checks both live slugs and the slug-history
 * table, so an event never takes over another event's redirected URL.
 */
export async function generateEventSlug(
  ctx: EventSlugContext,
  isFree: (candidate: string) => Promise<boolean>,
): Promise<string> {
  const isFreeSlug = async (candidate: string) => !RESERVED_EVENT_SLUGS.has(candidate) && isFree(candidate);
  const candidates = await eventSlugCandidates(ctx);
  for (const candidate of candidates) {
    if (await isFreeSlug(candidate)) return candidate;
  }
  const last = candidates[candidates.length - 1];
  for (let i = 2; i <= 50; i += 1) {
    const candidate = `${last}-${i}`;
    if (await isFreeSlug(candidate)) return candidate;
  }
  for (let i = 0; i < 20; i += 1) {
    const candidate = `${last}-${Math.floor(1000 + Math.random() * 9000000)}`;
    if (await isFreeSlug(candidate)) return candidate;
  }
  throw new Error("Could not generate unique slug for events");
}
