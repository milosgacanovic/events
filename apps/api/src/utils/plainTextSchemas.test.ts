import { createEventSchema, createOrganizerSchema, updateEventSchema } from "@dr-events/shared";
import { describe, expect, it } from "vitest";

const event = {
  descriptionJson: { html: "<p>Musik &amp; Tanz</p>" },
  attendanceMode: "in_person",
  practiceCategoryId: "11111111-1111-1111-1111-111111111111",
  scheduleKind: "single",
  eventTimezone: "Europe/Zurich",
  singleStartAt: "2027-07-01T10:00:00.000Z",
  singleEndAt: "2027-07-01T12:00:00.000Z",
};

describe("plain-text fields are stored decoded", () => {
  it("decodes the event title and tags, leaves HTML descriptions alone", () => {
    const r = createEventSchema.parse({
      ...event,
      title: "UHURU - Festival f&uuml;r Musik &amp; Tanz",
      tags: ["rock &amp; roll", "ecstatic"],
    });
    expect(r.title).toBe("UHURU - Festival für Musik & Tanz");
    expect(r.tags).toEqual(["rock & roll", "ecstatic"]);
    expect(r.descriptionJson).toEqual({ html: "<p>Musik &amp; Tanz</p>" });
  });

  it("decodes double-encoded and numeric entities", () => {
    expect(createEventSchema.parse({ ...event, title: "Studio de l&amp;#039;ADC" }).title).toBe("Studio de l'ADC");
    expect(createEventSchema.parse({ ...event, title: "Gda&#324;sk" }).title).toBe("Gdańsk");
  });

  it("leaves text without complete entities untouched", () => {
    expect(createEventSchema.parse({ ...event, title: "R&D; Tom & Jerry &copy 2024" }).title).toBe("R&D; Tom & Jerry &copy 2024");
  });

  it("validates length on the decoded text", () => {
    const encoded = "&amp;".repeat(250); // 1250 chars encoded, 250 decoded
    expect(createEventSchema.parse({ ...event, title: encoded }).title).toHaveLength(250);
  });

  it("partial updates: an omitted title stays omitted", () => {
    const r = updateEventSchema.parse({ tags: ["a &amp; b"] });
    expect(r.title).toBeUndefined();
    expect(r.tags).toEqual(["a & b"]);
  });

  it("decodes organizer names, cities and location text; nulls stay null", () => {
    const r = createOrganizerSchema.parse({
      name: "Sun &amp; Moon",
      city: "Z&uuml;rich",
      primaryLocation: { label: "Caf&eacute; Bleu", formattedAddress: "Rue &amp; Co", city: null },
      locations: [{ label: "Hall &#8211; 2", formattedAddress: null, city: "Gen&egrave;ve" }],
    });
    expect(r.name).toBe("Sun & Moon");
    expect(r.city).toBe("Zürich");
    expect(r.primaryLocation).toMatchObject({ label: "Café Bleu", formattedAddress: "Rue & Co", city: null });
    expect(r.locations?.[0]).toMatchObject({ label: "Hall – 2", formattedAddress: null, city: "Genève" });
  });
});
