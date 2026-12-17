/**
 * Builds the JSON body for an error response.
 *
 * 5xx messages are masked to a generic "internal_error": raw error strings can
 * leak internal/DB/driver detail (e.g. Postgres `invalid byte sequence for
 * encoding "UTF8": 0x00`). The real message is still logged server-side. Sub-500
 * messages (validation, auth) are intentionally preserved for the client.
 */
export function safeErrorBody(code: number, message: string): { error: string } {
  if (code >= 500) {
    return { error: "internal_error" };
  }
  return { error: message || "internal_error" };
}

/**
 * Database check constraints that a client can trip with a bad payload.
 * They surface as Postgres 23514 errors; without this map they became a 500.
 */
const CLIENT_CHECK_CONSTRAINTS: Record<string, { error: string; message: string }> = {
  check_external_import_consistency: {
    error: "external_id_requires_is_imported",
    message: "externalId can only be set on an imported event: send isImported: true together with externalId.",
  },
};

/** A 400 body for a known client-caused constraint violation, else null. */
export function clientConstraintError(error: unknown): { error: string; message: string } | null {
  if (!error || typeof error !== "object") return null;
  const { code, constraint } = error as { code?: unknown; constraint?: unknown };
  if (code !== "23514" || typeof constraint !== "string") return null;
  return CLIENT_CHECK_CONSTRAINTS[constraint] ?? null;
}
