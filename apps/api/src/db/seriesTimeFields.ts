/**
 * Time-derived fields of an `event_series` row: what search, the map and the
 * date chips use to decide whether a series is upcoming and which dates it is
 * listed under. One SQL definition, used both by refreshEventSeries (one
 * series) and by the 15-minute refresh job (all series), so the two can
 * never disagree.
 *
 * Rules (per occurrence of a published sibling, in that sibling's
 * `event_timezone`):
 *   - An occurrence is upcoming until it ends (`ends_at_utc > now`).
 *   - It covers every local calendar date from its start date to its end
 *     date. An end at exactly local midnight does not cover the next day.
 *   - An occurrence longer than LONG_EVENT_MAX_LISTED_DAYS covers its start
 *     date only (multi-month "events" would otherwise sit in every chip).
 *   - Default listing (no chip, no date filter): not ended, and its local
 *     start date is today or later at the event's location. Expressed as
 *     `listed_until` = least(end, local midnight after the start date), so a
 *     query-time `listed_until_ts > now` is exact without any refresh.
 *   - Date chips (today, tomorrow, this weekend, ...) are windows of local
 *     dates at the event's location; an occurrence is in a chip when its
 *     covered dates overlap the window and it has not ended.
 *
 * Output columns per series_id (series with no upcoming occurrence produce no
 * row; callers coalesce): upcoming_dates, event_date_buckets,
 * earliest_upcoming_ts, earliest_upcoming_end_ts, last_upcoming_end_ts,
 * listed_until_ts, upcoming_count.
 *
 * `earliest_upcoming_*` describe the occurrence shown on cards and used for
 * "soonest first": the first not-ended occurrence that starts today or later
 * (local), else the first not-ended one (an in-progress retreat shown under
 * a chip).
 */

/** Occurrences longer than this many local days are listed under their start date only. */
export const LONG_EVENT_MAX_LISTED_DAYS = 14;

/** Chip order, matching EVENT_DATE_PRESETS. Keeps stored arrays stable for change detection. */
const BUCKET_ORDER = [
  "today",
  "tomorrow",
  "this_weekend",
  "this_week",
  "next_weekend",
  "next_week",
  "this_month",
  "next_month",
] as const;

/**
 * CTEs `tf_occ`, `tf_dates`, `tf_buckets`, `tf_pick` and `time_fields`
 * (without a leading `with`). `eventScope` is a predicate over `e` (the
 * sibling event), e.g. `e.series_id = $1`; `nowExpr` lets tests pin the clock.
 */
export function seriesTimeFieldsCtes(eventScope: string, nowExpr = "now()"): string {
  const rank = BUCKET_ORDER.map((b, i) => `('${b}', ${i})`).join(", ");
  return `
    tf_occ as (
      select
        o.*,
        case
          when o.d_end_raw - o.d_start + 1 > ${LONG_EVENT_MAX_LISTED_DAYS} then o.d_start
          else o.d_end_raw
        end as d_end,
        o.d_today + case extract(isodow from o.d_today)::int
                      when 6 then 0 when 7 then -1
                      else 6 - extract(isodow from o.d_today)::int
                    end as d_weekend,
        date_trunc('week', o.d_today)::date as d_week,
        date_trunc('month', o.d_today)::date as d_month
      from (
        select
          eo.series_id,
          eo.starts_at_utc,
          eo.ends_at_utc,
          (eo.starts_at_utc at time zone e.event_timezone)::date as d_start,
          greatest(
            (eo.starts_at_utc at time zone e.event_timezone)::date,
            ((eo.ends_at_utc - interval '1 microsecond') at time zone e.event_timezone)::date
          ) as d_end_raw,
          ((${nowExpr}) at time zone e.event_timezone)::date as d_today,
          (((eo.starts_at_utc at time zone e.event_timezone)::date + 1)::timestamp
            at time zone e.event_timezone) as start_day_end
        from event_occurrences eo
        join events e on e.id = eo.event_id
        where e.status = 'published'
          and eo.series_id = e.series_id
          and eo.ends_at_utc > (${nowExpr})
          and (${eventScope})
      ) o
    ),
    tf_dates as (
      select series_id, array_agg(distinct d::date order by d::date) as upcoming_dates
      from tf_occ, generate_series(d_start, d_end, interval '1 day') as d
      group by series_id
    ),
    tf_buckets as (
      select series_id, array_agg(bucket order by rnk) as event_date_buckets
      from (
        select distinct o.series_id, w.bucket, r.rnk
        from tf_occ o
        cross join lateral (values
          ('today',        o.d_today,          o.d_today + 1),
          ('tomorrow',     o.d_today + 1,      o.d_today + 2),
          ('this_weekend', o.d_weekend,        o.d_weekend + 2),
          ('this_week',    o.d_week,           o.d_week + 7),
          ('next_weekend', o.d_weekend + 7,    o.d_weekend + 9),
          ('next_week',    o.d_week + 7,       o.d_week + 14),
          ('this_month',   o.d_month,          (o.d_month + interval '1 month')::date),
          ('next_month',   (o.d_month + interval '1 month')::date, (o.d_month + interval '2 months')::date)
        ) as w(bucket, from_d, to_d)
        join (values ${rank}) as r(bucket, rnk) on r.bucket = w.bucket
        where o.d_start < w.to_d and o.d_end >= w.from_d
      ) b
      group by series_id
    ),
    tf_pick as (
      select distinct on (series_id) series_id, starts_at_utc, ends_at_utc
      from tf_occ
      order by series_id, (d_start >= d_today) desc, starts_at_utc asc, ends_at_utc asc
    ),
    time_fields as (
      select
        o.series_id,
        coalesce(d.upcoming_dates, '{}') as upcoming_dates,
        coalesce(b.event_date_buckets, '{}') as event_date_buckets,
        p.starts_at_utc as earliest_upcoming_ts,
        p.ends_at_utc as earliest_upcoming_end_ts,
        max(o.ends_at_utc) as last_upcoming_end_ts,
        max(least(o.ends_at_utc, o.start_day_end)) as listed_until_ts,
        count(*)::int as upcoming_count
      from tf_occ o
      join tf_pick p on p.series_id = o.series_id
      left join tf_dates d on d.series_id = o.series_id
      left join tf_buckets b on b.series_id = o.series_id
      group by o.series_id, d.upcoming_dates, b.event_date_buckets, p.starts_at_utc, p.ends_at_utc
    )
  `;
}
