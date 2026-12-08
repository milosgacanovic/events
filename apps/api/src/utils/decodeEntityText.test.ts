import { describe, expect, it } from "vitest";
import { decodeEntityText, hasEntityText } from "@dr-events/shared";

describe("decodeEntityText", () => {
  it("decodes the entities found in imported titles and venues", () => {
    expect(decodeEntityText("UHURU - Festival für Musik &amp; Tanz")).toBe("UHURU - Festival für Musik & Tanz");
    expect(decodeEntityText("Studio de l&#039;ADC")).toBe("Studio de l'ADC");
    expect(decodeEntityText("scroll down to &#8216;Additional Info&#8217;")).toBe("scroll down to ‘Additional Info’");
    expect(decodeEntityText("Gda&#324;sk")).toBe("Gdańsk");
    expect(decodeEntityText("&#346;wieradów Zdrój")).toBe("Świeradów Zdrój");
    expect(decodeEntityText("Park&#8230;")).toBe("Park…");
    expect(decodeEntityText("Moulin d&#x27;Ozon")).toBe("Moulin d'Ozon");
  });

  it("decodes double-encoded text", () => {
    expect(decodeEntityText("Musik &amp;amp; Tanz")).toBe("Musik & Tanz");
    expect(decodeEntityText("l&amp;#039;ADC")).toBe("l'ADC");
  });

  it("turns &nbsp; into a normal space", () => {
    expect(decodeEntityText("Hall&nbsp;A")).toBe("Hall A");
  });

  it("leaves text without complete entities unchanged", () => {
    for (const s of ["Between 51 & 53 Croftdown Road", "R&D;", "&copy 2024", "Rock&Roll", "Clean venue, Berlin", ""]) {
      expect(decodeEntityText(s)).toBe(s);
    }
  });
});

describe("hasEntityText", () => {
  it("detects entities", () => {
    expect(hasEntityText("Musik &amp; Tanz")).toBe(true);
    expect(hasEntityText("l&#039;ADC")).toBe(true);
    expect(hasEntityText("Musik & Tanz")).toBe(false);
    expect(hasEntityText(null)).toBe(false);
  });
});
