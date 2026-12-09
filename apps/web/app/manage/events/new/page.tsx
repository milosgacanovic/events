"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";

import { useKeycloakAuth } from "../../../../components/auth/KeycloakAuthProvider";
import { useI18n } from "../../../../components/i18n/I18nProvider";
import { EventForm } from "../../../../components/manage/EventForm";
import {
  duplicateFormState,
  type DuplicateInfo,
  type DuplicateTemplateResponse,
  type EventFormState,
} from "../../../../components/manage/EventFormTypes";
import { authorizedGet } from "../../../../lib/manageApi";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function DuplicateEventForm({ sourceId }: { sourceId: string }) {
  const { getToken } = useKeycloakAuth();
  const { t } = useI18n();
  const [prefill, setPrefill] = useState<{ state: EventFormState; info: DuplicateInfo } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setPrefill(null);
    setError("");
    if (!UUID_RE.test(sourceId)) {
      setError(t("manage.eventForm.eventNotFound"));
      return;
    }
    // Read-only: nothing is written until the user saves the new event.
    authorizedGet<DuplicateTemplateResponse>(getToken, `/admin/events/${sourceId}/duplicate`)
      .then((template) => {
        if (!cancelled) setPrefill(duplicateFormState(template));
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : t("manage.eventForm.failedToLoad"));
      });
    return () => {
      cancelled = true;
    };
  }, [getToken, sourceId]);

  if (error) {
    return (
      <div className="manage-empty">
        <h3>{t("manage.eventForm.failedToLoad")}</h3>
        <p>{error}</p>
      </div>
    );
  }
  if (!prefill) return <div className="manage-loading">{t("manage.eventForm.loadingEvent")}</div>;

  return <EventForm key={sourceId} mode="create" initialState={prefill.state} duplicate={prefill.info} />;
}

function CreateEventContent() {
  const { t } = useI18n();
  const duplicateFrom = useSearchParams().get("duplicateFrom");
  return (
    <div className="manage-form-page">
      <h1 className="manage-page-title">
        {duplicateFrom ? t("manage.eventForm.duplicateEvent") : t("manage.eventForm.createEvent")}
      </h1>
      {duplicateFrom ? <DuplicateEventForm sourceId={duplicateFrom} /> : <EventForm key="new" mode="create" />}
    </div>
  );
}

export default function CreateEventPage() {
  return (
    <Suspense fallback={null}>
      <CreateEventContent />
    </Suspense>
  );
}
