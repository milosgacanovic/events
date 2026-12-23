import { describe, expect, it } from "vitest";

import { checkManualSlugFormat, eventSlugCandidates, generateEventSlug, isUsableTitleSlug, toSlugPart } from "./eventSlug";

function freeExcept(taken: string[]) {
  const set = new Set(taken);
  return async (candidate: string) => !set.has(candidate);
}

describe("generateEventSlug (new events)", () => {
  it("uses title + city when free", async () => {
    const slug = await generateEventSlug(
      { title: "Emerging Waves", city: "Den Haag", organizerName: "Ana Freitas" },
      freeExcept([]),
    );
    expect(slug).toBe("emerging-waves-den-haag");
  });

  it("adds the organizer surname on a generic-title collision, numbers only as last resort", async () => {
    const ctx = { title: "Emerging Waves", city: "Den Haag", organizerName: "Ana Freitas" };
    expect(await generateEventSlug(ctx, freeExcept(["emerging-waves-den-haag"]))).toBe(
      "emerging-waves-den-haag-freitas",
    );
    expect(
      await generateEventSlug(ctx, freeExcept(["emerging-waves-den-haag", "emerging-waves-den-haag-freitas"])),
    ).toBe("emerging-waves-den-haag-freitas-2");
  });

  it("transliterates a Hebrew title instead of producing item-NNN", async () => {
    const slug = await generateEventSlug(
      { title: "ריקוד אקסטטי", city: "Tel Aviv", organizerName: "Noa Levi" },
      freeExcept([]),
    );
    expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(slug).not.toMatch(/^item/);
    expect(slug.endsWith("-tel-aviv")).toBe(true);
    expect(slug.length).toBeGreaterThan("-tel-aviv".length);
  });

  it("transliterates Serbian Cyrillic", async () => {
    const slug = await generateEventSlug(
      { title: "Плес у Београду", city: "Београд", organizerName: "Милош Гачановић" },
      freeExcept([]),
    );
    // "Beogradu" contains the city token only as a substring, so the city is appended.
    expect(slug).toBe("ples-u-beogradu-beograd");
  });

  it("transliterates Arabic", async () => {
    const slug = await generateEventSlug({ title: "رقص النشوة", city: "Dubai", organizerName: null }, freeExcept([]));
    expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(slug).not.toMatch(/^item/);
    expect(slug.endsWith("-dubai")).toBe(true);
  });

  it("builds a placeholder title (TBD) from city + organizer", async () => {
    expect(
      await generateEventSlug({ title: "TBD", city: "Den Haag", organizerName: "Ana Freitas" }, freeExcept([])),
    ).toBe("den-haag-ana-freitas");
    expect(await generateEventSlug({ title: "tbd", city: null, organizerName: "Ana Freitas" }, freeExcept([]))).toBe(
      "ana-freitas",
    );
    expect(await generateEventSlug({ title: "TBD", city: null, organizerName: null }, freeExcept([]))).toBe("event");
    expect(await generateEventSlug({ title: "TBD", city: null, organizerName: null }, freeExcept(["event"]))).toBe(
      "event-2",
    );
  });

  it("does not repeat a city already in the title", async () => {
    const candidates = await eventSlugCandidates({
      title: "Ecstatic Dance London",
      city: "London",
      organizerName: "Ecstatic Dance London",
    });
    expect(candidates[0]).toBe("ecstatic-dance-london");
  });

  it("ignores an address fragment passed as the city", async () => {
    expect(
      await generateEventSlug(
        { title: "Ecstatic Dance Salt Lake City", city: "East 3370 South Salt Lake City", organizerName: null },
        freeExcept([]),
      ),
    ).toBe("ecstatic-dance-salt-lake-city");
    expect(
      await generateEventSlug(
        { title: "Undersky Dance", city: "Bainbridge Island", organizerName: null },
        freeExcept([]),
      ),
    ).toBe("undersky-dance-bainbridge-island");
  });

  it("decodes HTML entities instead of slugging them (no '-andamp-')", async () => {
    expect(await toSlugPart("Breath &amp; Movement")).toBe("breath-and-movement");
  });

  it("drops trademark signs instead of transliterating them", async () => {
    expect(await toSlugPart("5Rhythms® Waves")).toBe("5rhythms-waves");
    expect(await toSlugPart("Open Floor™ Lab &reg;")).toBe("open-floor-lab");
  });

  it("drops the city for online events when none is given and keeps slugs bounded", async () => {
    const slug = await generateEventSlug(
      { title: "A".repeat(10) + " " + "very long title words ".repeat(10), city: null, organizerName: null },
      freeExcept([]),
    );
    expect(slug.length).toBeLessThanOrEqual(90);
    expect(slug).not.toMatch(/-$/);
  });
});

describe("reserved slugs", () => {
  it("never returns a reserved route word", async () => {
    expect(await generateEventSlug({ title: "In", city: null, organizerName: null }, freeExcept([]))).toBe("in-2");
    expect(await generateEventSlug({ title: "In", city: "Berlin", organizerName: null }, freeExcept([]))).toBe(
      "in-berlin",
    );
  });
});

describe("isUsableTitleSlug", () => {
  it("rejects placeholders and noise", () => {
    expect(isUsableTitleSlug("tbd")).toBe(false);
    expect(isUsableTitleSlug("tba")).toBe(false);
    expect(isUsableTitleSlug("event")).toBe(false);
    expect(isUsableTitleSlug("2")).toBe(false);
    expect(isUsableTitleSlug("")).toBe(false);
    expect(isUsableTitleSlug("waves")).toBe(true);
  });
});

describe("slug rules: dates, cities, clashes", () => {
  const giorgi = "freedomDANCE: danse libre, consciente et intuitive à Fribourg avec Giorgi, jeudi 4 février 2027";

  it("keeps a date at the end of a long title after the cut", async () => {
    const [first] = await eventSlugCandidates({ title: giorgi, city: "Fribourg - Freiburg", organizerName: "Giorgi Risse" });
    expect(first).toBe("freedomdance-danse-libre-consciente-et-intuitive-a-fribourg-4-fevrier-2027");
    const [english] = await eventSlugCandidates({
      title: "Ecstatic Dance with live music and cacao ceremony in the old town, February 4, 2027",
      city: null,
    });
    expect(english.endsWith("-february-4-2027")).toBe(true);
    const [iso] = await eventSlugCandidates({
      title: "Ecstatic Dance with live music and cacao ceremony in the old town 2027-02-04",
      city: null,
    });
    expect(iso.endsWith("-2027-02-04")).toBe(true);
  });

  it("does not treat a non-month word before a number and year as a date", async () => {
    const [slug] = await eventSlugCandidates({
      title: "Ecstatic Dance with live music and cacao ceremony in the old town summer 10 2027",
      city: null,
    });
    expect(slug.endsWith("-summer-10-2027")).toBe(false);
  });

  it("leaves the city out when the title names it in any of its spellings", async () => {
    expect((await eventSlugCandidates({ title: "Sunday Dance Fribourg", city: "Fribourg - Freiburg" }))[0]).toBe(
      "sunday-dance-fribourg",
    );
    expect((await eventSlugCandidates({ title: "Sunday Dance Köln", city: "Cologne / Koeln" }))[0]).toBe(
      "sunday-dance-koln",
    );
    expect((await eventSlugCandidates({ title: "Sunday Dance", city: "Cologne / Koeln" }))[0]).toBe(
      "sunday-dance-cologne-koeln",
    );
  });

  it("on a clash tries the start date before the surname, numbers last", async () => {
    const ctx = { title: "Sunday Dance", city: "Den Haag", organizerName: "Ana Freitas", startDate: "2027-02-04" };
    expect(await eventSlugCandidates(ctx)).toEqual([
      "sunday-dance-den-haag",
      "sunday-dance-den-haag-2027-02-04",
      "sunday-dance-den-haag-2027-02-04-freitas",
    ]);
    expect(
      await generateEventSlug(ctx, freeExcept(["sunday-dance-den-haag", "sunday-dance-den-haag-2027-02-04"])),
    ).toBe("sunday-dance-den-haag-2027-02-04-freitas");
    expect(
      await generateEventSlug(
        ctx,
        freeExcept(["sunday-dance-den-haag", "sunday-dance-den-haag-2027-02-04", "sunday-dance-den-haag-2027-02-04-freitas"]),
      ),
    ).toBe("sunday-dance-den-haag-2027-02-04-freitas-2");
  });

  it("does not add the start date when the slug already has a date", async () => {
    const candidates = await eventSlugCandidates({
      title: "Danse 4 février",
      city: "Genève",
      organizerName: "Ana Freitas",
      startDate: "2027-02-04",
    });
    expect(candidates).toEqual(["danse-4-fevrier-geneve", "danse-4-fevrier-geneve-freitas"]);
  });

  it("checks the format of a hand-set slug", () => {
    expect(checkManualSlugFormat("cours-danse-4-fevrier")).toBeNull();
    expect(checkManualSlugFormat("ab")).toBe("invalid");
    expect(checkManualSlugFormat("Cours-Danse")).toBe("invalid");
    expect(checkManualSlugFormat("cours--danse")).toBe("invalid");
    expect(checkManualSlugFormat("-cours")).toBe("invalid");
    expect(checkManualSlugFormat("é-danse")).toBe("invalid");
    expect(checkManualSlugFormat("a".repeat(91))).toBe("invalid");
    expect(checkManualSlugFormat("series")).toBe("reserved");
  });
});
