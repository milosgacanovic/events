import { describe, expect, it, vi } from "vitest";
import { hostBioPlainText, hostProseBioText, isHostIndexable, THIN_HOST_MIN_BIO_CHARS } from "@dr-events/shared";

import { HOST_PAGE_PAST_EVENTS_FROM_SQL, isOrganizerIndexable, listIndexableHostsForSitemap } from "./organizerRepo";

const thin = {
  status: "published",
  hasUpcomingEvent: false,
  hasPastEventShown: false,
  bioLength: 0,
};

describe("isHostIndexable (thin-host policy)", () => {
  it("noindexes a host whose page shows no event and has no prose bio", () => {
    expect(isHostIndexable(thin)).toBe(false);
  });
  it("indexes a host with an upcoming event", () => {
    expect(isHostIndexable({ ...thin, hasUpcomingEvent: true })).toBe(true);
  });
  it("indexes a host whose page lists a past published event", () => {
    expect(isHostIndexable({ ...thin, hasPastEventShown: true })).toBe(true);
  });
  it("indexes a host with a real bio, from 300 prose characters", () => {
    expect(isHostIndexable({ ...thin, bioLength: THIN_HOST_MIN_BIO_CHARS })).toBe(true);
    expect(isHostIndexable({ ...thin, bioLength: THIN_HOST_MIN_BIO_CHARS - 1 })).toBe(false);
  });
  it("never indexes an unpublished host", () => {
    expect(isHostIndexable({ ...thin, status: "draft", hasUpcomingEvent: true })).toBe(false);
  });
  it("never indexes a directory-source host, however active or described", () => {
    const busy = { ...thin, hasUpcomingEvent: true, hasPastEventShown: true, bioLength: 5000 };
    expect(isHostIndexable(busy)).toBe(true);
    expect(isHostIndexable({ ...busy, isDirectorySource: true })).toBe(false);
    expect(isHostIndexable({ ...busy, isDirectorySource: false })).toBe(true);
  });
});

describe("hostBioPlainText", () => {
  it("measures description_html as rendered text (entities decoded once, tags gone)", () => {
    expect(hostBioPlainText("<p>Dance &amp; movement</p><p>since 2001</p>", {})).toBe("Dance & movement since 2001");
  });
  it("falls back to the description JSON like the host page does", () => {
    expect(hostBioPlainText(null, { html: "<p>From JSON</p>" })).toBe("From JSON");
    expect(hostBioPlainText("", { bio: "Bio", description: "More" })).toBe("Bio More");
    expect(hostBioPlainText(null, { text: "plain" })).toBe("plain");
    expect(hostBioPlainText(null, null)).toBe("");
  });
});

describe("hostProseBioText (bio length for the thin-host rule)", () => {
  const prose = "I have taught 5Rhythms in Paris since 2010 & love it.";

  it("drops the importer's source-links footer, with or without its marker comments", () => {
    const footer =
      '<p>5Rhythms: <a href="https://www.5rhythms.com/teachers/x">https://www.5rhythms.com/teachers/x</a><br>' +
      'Open Floor: <a href="https://openfloor.org/teachers/x/">https://openfloor.org/teachers/x/</a></p>';
    const marked = `<!-- dr-importer:source-links:start -->${footer}<!-- dr-importer:source-links:end -->`;
    expect(hostProseBioText(null, { bio: `<p>${prose}</p>`, description: marked })).toBe(prose);
    // The HTML sanitizer strips comments from description_html.
    expect(hostProseBioText(`<p>${prose}</p>${footer}`, {})).toBe(prose);
    expect(hostProseBioText(footer, {})).toBe("");
  });

  it("drops bare URLs, e-mail addresses, label-only lines and truncation marks", () => {
    const html = `<p>${prose} […]</p><p>Website:<br>https://example.org</p><p>Contact: me@example.org</p>`;
    expect(hostProseBioText(html, {})).toBe(prose);
  });

  it("keeps prose that merely mentions a link, without counting the URL", () => {
    expect(hostProseBioText("<p>Read more at https://example.org about my work.</p>", {})).toBe(
      "Read more at about my work.",
    );
  });

  it("uses the same source fallbacks as the page", () => {
    expect(hostProseBioText(null, { html: "<p>From JSON</p>" })).toBe("From JSON");
    expect(hostProseBioText("", { bio: "Bio", info: "Info", description: "More" })).toBe("Bio Info More");
    expect(hostProseBioText(null, { text: "plain" })).toBe("plain");
    expect(hostProseBioText(null, null)).toBe("");
  });

  it("a 300-char bio that is mostly a footer is thin", () => {
    const line = (label: string, url: string) => `${label}: <a href="${url}">${url}</a>`;
    const footer = `<p>${[
      line("5Rhythms", "https://www.5rhythms.com/teachers/Some+Very+Long+Teacher+Name+For+Padding"),
      line("Open Floor", "https://openfloor.org/teachers/some-very-long-teacher-name-for-padding/"),
      line("Movement Medicine", "https://www.schoolofmovementmedicine.com/teachers/some-very-long-name/"),
    ].join("<br>")}</p>`;
    const html = `<p>${prose}</p>${footer}`;
    expect(hostBioPlainText(html, {}).length).toBeGreaterThanOrEqual(THIN_HOST_MIN_BIO_CHARS);
    expect(hostProseBioText(html, {})).toBe(prose);
  });
});

describe("host page and sitemap share one predicate", () => {
  const row = {
    id: "h1",
    slug: "past-only",
    status: "published",
    updated_at: new Date("2026-12-01T00:00:00Z"),
    description_html: null,
    description_json: {},
    has_upcoming: false,
    is_directory_source: false,
  };

  it("past events count only through the page's own past-list predicate", async () => {
    const query = vi.fn(async (_sql: string, _values?: unknown[]) => ({ rows: [{ ...row, has_past_shown: true }] }));
    expect(await isOrganizerIndexable({ query } as never, "h1")).toBe(true);
    const sql = query.mock.calls[0][0];
    // The page's own past list, which has published events only: a host with
    // nothing but cancelled events stays thin.
    const past = sql.slice(sql.indexOf("past as ("));
    expect(past).toContain(HOST_PAGE_PAST_EVENTS_FROM_SQL);
    expect(HOST_PAGE_PAST_EVENTS_FROM_SQL).toMatch(/e\.status = 'published'/);
    // Full history: no time window, neither here nor in the list.
    expect(sql).not.toMatch(/\binterval\b/);
  });

  it("page and sitemap agree for the same rows", async () => {
    const rows = [
      { ...row, slug: "past-only", has_past_shown: true },
      { ...row, slug: "nothing", has_past_shown: false },
      { ...row, slug: "footer-only", has_past_shown: false, description_html: "<p>5Rhythms: <a href=\"https://x.org\">" + "https://x.org/".padEnd(400, "a") + "</a></p>" },
    ];
    const query = vi.fn(async (_sql: string, values?: unknown[]) => ({
      rows: values?.[0] ? rows.filter((r) => r.id === values[0]) : rows,
    }));
    const sitemap = (await listIndexableHostsForSitemap({ query } as never)).map((i) => i.slug);
    expect(sitemap).toEqual(["past-only"]);
  });
});
