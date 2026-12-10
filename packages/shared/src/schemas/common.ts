import { z } from "zod";

import { decodeEntityText } from "../text/decodeEntityText";

export const uuidSchema = z.string().uuid();

export const attendanceModeSchema = z.enum(["in_person", "online", "hybrid"]);

export const scheduleKindSchema = z.enum(["single", "recurring"]);

export const eventStatusSchema = z.enum(["draft", "published", "cancelled", "archived"]);

export const organizerStatusSchema = z.enum(["published", "draft", "archived"]);

/**
 * Plain-text field that must not be stored HTML-encoded ("Musik &amp; Tanz"
 * -> "Musik & Tanz"). Entities are decoded before validation, so length
 * limits apply to the real text. Use only for plain text, never for HTML.
 */
export function plainText<T extends z.ZodTypeAny>(schema: T) {
  return z.preprocess((value) => (typeof value === "string" ? decodeEntityText(value) : value), schema);
}
