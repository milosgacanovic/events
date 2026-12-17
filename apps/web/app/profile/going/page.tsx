"use client";

import { useCallback, useEffect, useState } from "react";

import { useKeycloakAuth } from "../../../components/auth/KeycloakAuthProvider";
import { useI18n } from "../../../components/i18n/I18nProvider";
import { apiBase } from "../../../lib/api";
import { formatSiteDate } from "../../../lib/localeDates";

type RsvpItem = {
  id: string;
  eventId: string;
  occurrenceId: string | null;
  createdAt: string;
  eventTitle: string;
  eventSlug: string;
  singleStartAt: string | null;
  eventTimezone?: string | null;
  dateOnly?: boolean;
  singleEndAt?: string | null;
  nextOccurrenceStart: string | null;
  nextOccurrenceEnd?: string | null;
  rsvpOccurrenceStart: string | null;
  rsvpOccurrenceEnd?: string | null;
  coverImagePath: string | null;
};

export default function GoingTab() {
  const { getToken } = useKeycloakAuth();
  const { t, locale } = useI18n();
  const [items, setItems] = useState<RsvpItem[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const token = await getToken();
      if (!token) return;
      const res = await fetch(`${apiBase}/profile/rsvps`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (res.ok) {
        const data = (await res.json()) as { items: RsvpItem[] };
        setItems(data.items);
      }
    } finally {
      setLoading(false);
    }
  }, [getToken]);

  useEffect(() => { void load(); }, [load]);

  async function cancel(eventId: string, occurrenceId: string | null) {
    const token = await getToken();
    if (!token) return;
    const url = occurrenceId
      ? `${apiBase}/profile/rsvps/${eventId}?occurrenceId=${occurrenceId}`
      : `${apiBase}/profile/rsvps/${eventId}`;
    const res = await fetch(url, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) setItems((cur) => cur.filter((i) => !(i.eventId === eventId && i.occurrenceId === occurrenceId)));
  }

  if (loading) return <p className="muted">{t("profile.loading")}</p>;

  if (items.length === 0) {
    return (
      <div className="manage-empty">
        <p className="muted">{t("profile.rsvps.empty")}</p>
        <a href="/events" className="primary-btn" style={{ display: "inline-block", marginTop: 8 }}>
          {t("profile.savedEvents.browseEvents")}
        </a>
      </div>
    );
  }

  const now = Date.now();
  const effectiveDate = (r: RsvpItem) =>
    r.rsvpOccurrenceStart ?? r.nextOccurrenceStart ?? r.singleStartAt;
  // Upcoming until the event ends (an event in progress is still upcoming).
  const effectiveEnd = (r: RsvpItem) =>
    r.rsvpOccurrenceStart
      ? (r.rsvpOccurrenceEnd ?? r.rsvpOccurrenceStart)
      : r.nextOccurrenceStart
        ? (r.nextOccurrenceEnd ?? r.nextOccurrenceStart)
        : (r.singleEndAt ?? r.singleStartAt);
  const upcoming = items.filter((r) => {
    const d = effectiveEnd(r);
    return !d || new Date(d).getTime() >= now;
  });
  const past = items.filter((r) => {
    const d = effectiveEnd(r);
    return d && new Date(d).getTime() < now;
  });

  function renderItem(item: RsvpItem, isPast = false) {
    return (
      <li key={item.id} className="saved-events-item">
        {item.coverImagePath && (
          <a href={`/events/${item.eventSlug}`} className="saved-events-thumb">
            <img src={item.coverImagePath} alt="" loading="lazy" />
          </a>
        )}
        <div className="saved-events-info">
          <a href={`/events/${item.eventSlug}`} className="saved-events-title">
            {item.eventTitle}
          </a>
          <div className="meta">
            {(() => {
              const d = item.rsvpOccurrenceStart ?? item.nextOccurrenceStart ?? item.singleStartAt;
              return d ? formatSiteDate(d, locale, {
                weekday: true,
                year: false,
                // Date-only events: the event's own calendar day.
                timeZone: item.dateOnly && item.eventTimezone ? item.eventTimezone : null,
              }) : null;
            })()}
          </div>
          {isPast && (
            <a href={`/events/${item.eventSlug}#comments`} className="meta" style={{ fontSize: "0.8rem", marginTop: 4, display: "inline-block" }}>
              {t("profile.rsvps.shareThoughts")}
            </a>
          )}
        </div>
        <button className="primary-btn" type="button" onClick={() => void cancel(item.eventId, item.occurrenceId)}>
          {t("profile.rsvps.cancel")}
        </button>
      </li>
    );
  }

  return (
    <>
      {upcoming.length > 0 && (
        <ul className="saved-events-list">{upcoming.map((item) => renderItem(item))}</ul>
      )}
      {past.length > 0 && (
        <>
          <h3 className="title-s" style={{ marginTop: 16 }}>{t("profile.rsvps.past")}</h3>
          <ul className="saved-events-list">{past.map((item) => renderItem(item, true))}</ul>
        </>
      )}
    </>
  );
}
