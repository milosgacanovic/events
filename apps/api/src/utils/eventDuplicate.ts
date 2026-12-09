/**
 * Helpers for the Manage "Duplicate event" flow.
 *
 * Duplicating never writes anything by itself: the web form is prefilled from
 * a sanitized template (GET /admin/events/:id/duplicate) and the new event is
 * created through the normal POST /events with a `duplicateOf` marker.
 */

/**
 * Remove the bounds of a previous run from a recurrence rule: UNTIL and COUNT
 * on the RRULE line, and every EXDATE line. Returns a bare `FREQ=...` string
 * (the shape the form and occurrence service accept), or null when no rule.
 */
export function stripRruleBounds(rrule: string | null | undefined): string | null {
  if (!rrule || !rrule.trim()) return null;

  const lines = rrule
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const ruleLine =
    lines.find((line) => /^RRULE:/i.test(line)) ??
    lines.find((line) => /^FREQ=/i.test(line));
  if (!ruleLine) return null;

  const body = ruleLine.replace(/^RRULE:/i, "");
  const parts = body
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .filter((part) => {
      const key = part.split("=")[0]?.toUpperCase();
      return key !== "UNTIL" && key !== "COUNT";
    });

  return parts.length ? parts.join(";") : null;
}

type SourceEvent = {
  id: string;
  slug: string;
  title: string;
  description_json?: Record<string, unknown> | null;
  external_source: string | null;
  external_id: string | null;
  is_imported: boolean;
  schedule_kind: "single" | "recurring";
  rrule: string | null;
  [key: string]: unknown;
};

export type DuplicateMeta = {
  sourceEventId: string;
  sourceSlug: string;
  sourceTitle: string;
  /** Copies of manual events may join the source's series; imported ones never. */
  canJoinSeries: boolean;
};

/** True when the event came from (or is still tied to) the importer. */
export function isImportedSource(source: {
  external_source: string | null;
  external_id?: string | null;
  is_imported: boolean;
}): boolean {
  return Boolean(source.is_imported || source.external_source || source.external_id);
}

function stripImportMeta(description: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!description || typeof description !== "object") return {};
  const { importMeta: _importMeta, ...rest } = description;
  return rest;
}

/**
 * Build the prefill payload for a duplicate. Same shape as
 * GET /admin/events/:id (so the web can reuse its mapper) with everything that
 * is not organizer-authored cleared: identity, slug, status, import linkage and
 * series. Single-event start/end are kept only as a time-of-day source; the
 * form blanks the date.
 */
export function buildDuplicateTemplate<T extends SourceEvent>(source: T) {
  const imported = isImportedSource(source);
  const overrides = {
    id: "",
    slug: "",
    status: "draft" as const,
    description_json: stripImportMeta(source.description_json),
    external_source: null,
    external_id: null,
    externalSource: null,
    externalId: null,
    is_imported: false,
    isImported: false,
    import_source: null,
    importSource: null,
    detached_from_import: false,
    detached_at: null,
    detached_by_user_id: null,
    seriesId: "",
    created_by_user_id: null,
    created_at: null,
    updated_at: null,
    published_at: null,
    rrule: source.schedule_kind === "recurring" ? stripRruleBounds(source.rrule) : source.rrule,
  };
  // Omit first so overridden fields take the override's type (a plain spread
  // would intersect e.g. `string & null` and collapse the type to never).
  const template: Omit<T, keyof typeof overrides> & typeof overrides = { ...source, ...overrides };

  const duplicate: DuplicateMeta = {
    sourceEventId: source.id,
    sourceSlug: source.slug,
    sourceTitle: source.title,
    canJoinSeries: !imported,
  };

  return { ...template, duplicate };
}
