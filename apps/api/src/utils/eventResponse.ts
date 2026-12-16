/**
 * Event rows come out of Postgres as `select *` (snake_case). New fields are
 * exposed in camelCase only: `date_only` becomes `dateOnly`.
 */
export function withDateOnly<T extends object & { date_only?: boolean | null }>(
  row: T,
): Omit<T, "date_only"> & { dateOnly: boolean } {
  const { date_only: dateOnly, ...rest } = row;
  return { ...rest, dateOnly: Boolean(dateOnly) };
}
