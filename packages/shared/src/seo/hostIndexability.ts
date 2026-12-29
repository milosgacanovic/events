import { htmlToPlainText } from "../text/htmlToPlainText";

/**
 * Single source of truth for "should this host page be indexed?"
 * (SEO round 3, Proposal C: thin-host policy, approved 2026-11-11;
 * tightened 2026-12-10 to what the page actually shows).
 *
 * Used by BOTH the host detail endpoint (which drives the page's robots meta)
 * and the hosts sitemap endpoint, so the two can't disagree.
 *
 * A published host is indexed only when at least one holds:
 *   1. it has an upcoming published + public event;
 *   2. its page lists at least one past event (the host page's past-events
 *      list, HOST_PAGE_PAST_EVENTS_FROM_SQL in the API: the full history of
 *      published events; cancelled events are not listed and don't count);
 *   3. its bio has THIN_HOST_MIN_BIO_CHARS of prose (hostProseBioText:
 *      generated text such as the importer's source-links footer, bare URLs
 *      and "Label:" lines don't count).
 * Otherwise the page stays 200 (`noindex, follow`) and becomes indexable
 * again by itself when an event is added or a bio is written.
 *
 * A directory-source host (a scraped listing site standing in for many
 * unrelated organizers) is never indexed, whatever its activity or bio.
 */
export const THIN_HOST_MIN_BIO_CHARS = 300;

export type HostIndexabilityInput = {
  status: string | null | undefined;
  hasUpcomingEvent: boolean;
  /** The host page lists at least one past published (not cancelled) event. */
  hasPastEventShown: boolean;
  /** Length of the bio's prose (see hostProseBioText). */
  bioLength: number;
  /** organizers.is_directory_source — set by an admin. */
  isDirectorySource?: boolean;
};

export function isHostIndexable(input: HostIndexabilityInput): boolean {
  if (input.status && input.status !== "published") return false;
  if (input.isDirectorySource) return false;
  if (input.hasUpcomingEvent) return true;
  if (input.hasPastEventShown) return true;
  return input.bioLength >= THIN_HOST_MIN_BIO_CHARS;
}

function stringField(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  return typeof v === "string" ? v : "";
}

/**
 * The bio text the host page renders: `description_html`, else the
 * description JSON's html / bio + info + description / text — the same
 * fallbacks OrganizerDetailClient uses.
 */
export function hostBioPlainText(descriptionHtml: string | null | undefined, descriptionJson: unknown): string {
  if (descriptionHtml && descriptionHtml.trim()) return htmlToPlainText(descriptionHtml);
  const json = descriptionJson && typeof descriptionJson === "object" ? (descriptionJson as Record<string, unknown>) : {};
  const html = stringField(json, "html");
  if (html.trim()) return htmlToPlainText(html);
  const sections = ["bio", "info", "description"].map((k) => stringField(json, k).trim()).filter(Boolean);
  if (sections.length) return htmlToPlainText(sections.join(" "));
  return htmlToPlainText(stringField(json, "text"));
}

/** The importer's per-teacher source-links footer (dr-events-importer). */
const SOURCE_LINKS_BLOCK = /<!--\s*dr-importer:source-links:start\s*-->[\s\S]*?<!--\s*dr-importer:source-links:end\s*-->/gi;
const URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>"]+/gi;
const EMAIL_PATTERN = /[^\s<>"@]+@[^\s<>"@]+\.[a-z]{2,}/gi;
/** A line that is only a label, e.g. "Open Floor:" once its link is gone. */
const LABEL_ONLY_LINE = /^[^.!?]{0,40}:$/;
const TRUNCATION_MARK = /\[(?:…|\.\.\.)\]/g;

function proseLines(html: string): string[] {
  const lines = html.replace(SOURCE_LINKS_BLOCK, "\n").split(/<br\s*\/?>|<\/(?:p|li|div|h[1-6])>|\n/i);
  const kept: string[] = [];
  for (const line of lines) {
    const text = htmlToPlainText(line)
      .replace(URL_PATTERN, " ")
      .replace(EMAIL_PATTERN, " ")
      .replace(TRUNCATION_MARK, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!text || LABEL_ONLY_LINE.test(text)) continue;
    kept.push(text);
  }
  return kept;
}

/**
 * The prose part of the bio the page shows (same source fallbacks as
 * hostBioPlainText), for the thin-host rule. Drops generated text: the
 * importer's source-links footer, URLs and e-mail addresses, lines that are
 * only a label ("Website:", "5Rhythms:" once the link is removed) and "[…]"
 * truncation marks.
 */
export function hostProseBioText(descriptionHtml: string | null | undefined, descriptionJson: unknown): string {
  let html: string;
  if (descriptionHtml && descriptionHtml.trim()) {
    html = descriptionHtml;
  } else {
    const json = descriptionJson && typeof descriptionJson === "object" ? (descriptionJson as Record<string, unknown>) : {};
    const jsonHtml = stringField(json, "html");
    const sections = ["bio", "info", "description"].map((k) => stringField(json, k).trim()).filter(Boolean);
    html = jsonHtml.trim() ? jsonHtml : sections.length ? sections.join("\n") : stringField(json, "text");
  }
  return proseLines(html).join(" ");
}
