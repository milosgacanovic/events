/**
 * Event rows come out of Postgres as `select *` (snake_case). New fields are
 * exposed in camelCase only: `date_only` becomes `dateOnly`, and
 * `slug_is_manual` (when the row has it) becomes `slugIsManual`.
 */
export function withDateOnly<T extends object & { date_only?: boolean | null; slug_is_manual?: boolean | null }>(
  row: T,
): Omit<T, "date_only" | "slug_is_manual"> & { dateOnly: boolean; slugIsManual?: boolean } {
  const { date_only: dateOnly, slug_is_manual: slugIsManual, ...rest } = row;
  return {
    ...rest,
    dateOnly: Boolean(dateOnly),
    ...(slugIsManual === undefined || slugIsManual === null ? {} : { slugIsManual: Boolean(slugIsManual) }),
  };
}
