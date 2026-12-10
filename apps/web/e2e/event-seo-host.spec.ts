// Event <title> / lead host rules (browserless):
// - directory-source hosts (scraped listing sites) are never named;
// - "with {host}" is dropped when the title already names the host.
import { expect, test } from "@playwright/test";

import {
  buildEventLead,
  buildEventSeoTitle,
  normalizeForNameMatch,
  seoHosts,
  titleContainsHostName,
} from "../lib/eventSeo";

const date = { dateWithWeekday: "Fri 11 Dec 2026", dateWithoutWeekday: "11 Dec 2026" };

test.describe("titleContainsHostName", () => {
  test("matches ignoring case, accents and punctuation", () => {
    expect(titleContainsHostName("Ecstatic Dance London", "Ecstatic Dance London")).toBe(true);
    expect(titleContainsHostName("ECSTATIC DANCE LONDON – Winter", "Ecstatic Dance London")).toBe(true);
    expect(titleContainsHostName("Tanz mit Rene-Andre Müller", "René André Muller")).toBe(true);
    expect(titleContainsHostName("Sunday Waves, Café Ritmo!", "cafe ritmo")).toBe(true);
    expect(titleContainsHostName("Ecstatic Dance", "Ecstatic Dance")).toBe(true);
  });
  test("needs whole words", () => {
    expect(titleContainsHostName("Ecstatic Dance London", "Ecstatic Dance Lond")).toBe(false);
    expect(titleContainsHostName("Annabelle's Waves", "Anna")).toBe(false);
    expect(titleContainsHostName("5Rhythms Waves", "Anneli Radestad")).toBe(false);
    expect(titleContainsHostName("Anything", "  ")).toBe(false);
  });
  test("normalizes", () => {
    expect(normalizeForNameMatch("  Café–Bar! Ñandú ")).toBe("cafe bar nandu");
  });
});

test.describe("buildEventSeoTitle host guard", () => {
  test("drops 'with {host}' when the title names the host", () => {
    const t = buildEventSeoTitle({ locale: "en", title: "Ecstatic Dance London", host: "Ecstatic Dance London", place: "London", ...date });
    expect(t).toBe("Ecstatic Dance London · London · Fri 11 Dec 2026 | DanceResource");
  });
  test("keeps 'with {host}' for a normal host", () => {
    const t = buildEventSeoTitle({ locale: "en", title: "Waves", host: "Anna Smith", place: "Oslo", ...date });
    expect(t).toBe("Waves with Anna Smith · Oslo · Fri 11 Dec 2026 | DanceResource");
  });
  test("no host → no 'with'", () => {
    const t = buildEventSeoTitle({ locale: "en", title: "Ecstatic Dance", host: null, place: "Germany / Deutschland", ...date });
    expect(t).toBe("Ecstatic Dance · Germany / Deutschland · Fri 11 Dec 2026");
    expect(t).not.toContain(" with ");
  });
});

test.describe("seoHosts (directory sources)", () => {
  const directory = { organizer_name: "Ecstatic Dance", isDirectorySource: true };
  const real = { organizer_name: "Berta Sha", isDirectorySource: false };
  const legacy = { organizer_name: "Old API host" }; // field absent = not a directory

  test("only host is a directory → none", () => {
    expect(seoHosts([directory])).toEqual([]);
  });
  test("a real co-host is used instead, never a substitute name", () => {
    expect(seoHosts([directory, real]).map((h) => h.organizer_name)).toEqual(["Berta Sha"]);
    expect(seoHosts([legacy])).toEqual([legacy]);
  });
  test("lead sentence leaves the host out when none qualifies", () => {
    const host = seoHosts([directory])[0]?.organizer_name ?? null;
    const lead = buildEventLead({ locale: "en", kind: "Ecstatic Dance Recurring Class", host, place: "Tarragona", online: false, date: "Thu 10 Dec 2026" });
    expect(lead).toBe("Ecstatic Dance Recurring Class in Tarragona on Thu 10 Dec 2026.");
    const online = buildEventLead({ locale: "en", kind: "Class", host, place: null, online: true, date: "Thu 10 Dec 2026" });
    expect(online).toBe("Online Class on Thu 10 Dec 2026.");
  });
});
