import { decodeHTMLStrict } from "entities";

const ENTITY = /&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i;

/** True when the text contains something that looks like an HTML entity. */
export function hasEntityText(value: string | null | undefined): boolean {
  return !!value && ENTITY.test(value);
}

/**
 * Plain text that was stored still HTML-encoded ("Musik &amp; Tanz",
 * "Studio de l&#039;ADC", "Gda&#324;sk") → the text itself.
 *
 * - strict decoding: only complete entities with a ";" ("&copy 2024" and
 *   "R&D;" stay as they are);
 * - repeats (at most 3 rounds) for double-encoded input ("&amp;#039;");
 * - &nbsp; becomes a normal space.
 *
 * Text without entities is returned unchanged.
 */
export function decodeEntityText(value: string): string {
  if (!ENTITY.test(value)) return value;
  let s = value;
  for (let i = 0; i < 3 && ENTITY.test(s); i++) {
    const next = decodeHTMLStrict(s);
    if (next === s) break;
    s = next;
  }
  return s.replace(/ /g, " ");
}
