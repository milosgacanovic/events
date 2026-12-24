"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ROLE_ADMIN } from "@dr-events/shared";
import { useKeycloakAuth } from "../auth/KeycloakAuthProvider";
import { useI18n } from "../i18n/I18nProvider";
import { RichTextEditor } from "../admin/RichTextEditor";
import { ConfirmDialog } from "./ConfirmDialog";
import { HostLinker } from "./HostLinker";
import { ImportWarningBanner } from "./ImportWarningBanner";
import { LocationSearchField } from "./LocationSearchField";
import { RruleBuilder } from "./RruleBuilder";
import type { DuplicateInfo, EventFormState } from "./EventFormTypes";
import { applyDuplicateDate, DEFAULT_JOIN_SERIES, duplicateOfPayload, newEventFormState } from "./EventFormTypes";
import { csvToArray, datetimeLocalToIso } from "../../lib/formUtils";
import { isZonedLocalInPast, zonedLocalToUtc } from "../../lib/zonedTime";
import { authorizedGet, authorizedPatch, authorizedPost, authorizedUpload } from "../../lib/manageApi";
import { apiBase } from "../../lib/api";
import { getFormatLabel, getRoleLabel } from "../../lib/filterHelpers";
import { toDisplayNamesLocale } from "../../lib/i18n/languageLabels";
import { formatSiteDate } from "../../lib/localeDates";

const AdminLocationPreviewMap = dynamic(
  () => import("../admin/AdminLocationPreviewMap").then((m) => m.AdminLocationPreviewMap),
  { ssr: false },
);

type SlugPreview = {
  slug: string | null;
  mode: "auto" | "manual" | "frozen";
  canEdit: boolean;
  everPublished: boolean;
  error?: "invalid" | "reserved" | "taken";
};

type TaxonomyResponse = {
  uiLabels: { categorySingular?: string; categoryPlural?: string };
  practices: {
    categories: Array<{
      id: string;
      key: string;
      label: string;
      subcategories: Array<{ id: string; key: string; label: string }>;
    }>;
  };
  organizerRoles: Array<{ id: string; key: string; label: string }>;
  eventFormats?: Array<{ id: string; key: string; label: string }>;
};


const COMMON_LANGUAGE_CODES = [
  "en","es","fr","de","it","pt","nl","pl","ru","tr","sr","sr-Latn","hr","ar",
  "zh","ja","ko","uk","sv","da","fi","nb","el","he","hi","id","vi","th",
  "cs","hu","ro","sk","sl","bg","ca","et","ga","is","ka","lt","lv","mk",
  "ms","mt","no","sq","sw","ta","te","ur","cy","zu",
];

const regionNames = typeof Intl !== "undefined" && Intl.DisplayNames
  ? new Intl.DisplayNames(["en"], { type: "region" })
  : null;

const ISO_COUNTRY_CODES = [
  "AD","AE","AF","AG","AI","AL","AM","AO","AR","AS","AT","AU","AW","AX","AZ",
  "BA","BB","BD","BE","BF","BG","BH","BI","BJ","BL","BM","BN","BO","BQ","BR",
  "BS","BT","BW","BY","BZ","CA","CC","CD","CF","CG","CH","CI","CK","CL","CM",
  "CN","CO","CR","CU","CV","CW","CX","CY","CZ","DE","DJ","DK","DM","DO","DZ",
  "EC","EE","EG","EH","ER","ES","ET","FI","FJ","FK","FM","FO","FR","GA","GB",
  "GD","GE","GF","GG","GH","GI","GL","GM","GN","GP","GQ","GR","GT","GU","GW",
  "GY","HK","HN","HR","HT","HU","ID","IE","IL","IM","IN","IO","IQ","IR","IS",
  "IT","JE","JM","JO","JP","KE","KG","KH","KI","KM","KN","KP","KR","KW","KY",
  "KZ","LA","LB","LC","LI","LK","LR","LS","LT","LU","LV","LY","MA","MC","MD",
  "ME","MF","MG","MH","MK","ML","MM","MN","MO","MP","MQ","MR","MS","MT","MU",
  "MV","MW","MX","MY","MZ","NA","NC","NE","NF","NG","NI","NL","NO","NP","NR",
  "NU","NZ","OM","PA","PE","PF","PG","PH","PK","PL","PM","PN","PR","PS","PT",
  "PW","PY","QA","RE","RO","RS","RU","RW","SA","SB","SC","SD","SE","SG","SH",
  "SI","SJ","SK","SL","SM","SN","SO","SR","SS","ST","SV","SX","SY","SZ","TC",
  "TD","TF","TG","TH","TJ","TK","TL","TM","TN","TO","TR","TT","TV","TW","TZ",
  "UA","UG","US","UY","UZ","VA","VC","VE","VG","VI","VN","VU","WF","WS","YE",
  "YT","ZA","ZM","ZW",
];

const countryOptions = ISO_COUNTRY_CODES.map((code) => ({
  code,
  label: regionNames?.of(code) ?? code,
})).sort((a, b) => a.label.localeCompare(b.label));

export function EventForm({
  mode,
  initialState,
  extraActions,
  onDelete,
  onStatusChange,
  initialStatusMessage,
  duplicate,
  duplicateHref,
}: {
  mode: "create" | "edit";
  initialState?: EventFormState;
  extraActions?: React.ReactNode;
  onDelete?: () => void;
  onStatusChange?: (status: string) => void;
  initialStatusMessage?: string;
  /** Create mode only: the form is prefilled from this source event. */
  duplicate?: DuplicateInfo;
  /** Edit mode: link to the Duplicate form for this event. */
  duplicateHref?: string;
}) {
  const { getToken, roles: authRoles } = useKeycloakAuth();
  const isAdmin = authRoles.includes(ROLE_ADMIN);
  const { t, locale } = useI18n();
  const router = useRouter();

  const [form, setForm] = useState<EventFormState>(initialState ?? newEventFormState());
  const [taxonomy, setTaxonomy] = useState<TaxonomyResponse | null>(null);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState(initialStatusMessage ?? "");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [detachConfirmed, setDetachConfirmed] = useState(form.detachedFromImport);
  const [tzSearch, setTzSearch] = useState("");
  const [tzOpen, setTzOpen] = useState(false);
  const tzBlurTimer = useRef<ReturnType<typeof setTimeout>>();
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestTag, setSuggestTag] = useState("");
  const [suggestReason, setSuggestReason] = useState("");
  const [suggestSubmitting, setSuggestSubmitting] = useState(false);
  const [suggestDone, setSuggestDone] = useState(false);
  const [publishHostDialog, setPublishHostDialog] = useState(false);
  const [pendingSubmit, setPendingSubmit] = useState(false);
  const [noHostDontShow, setNoHostDontShow] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [alertMsg, setAlertMsg] = useState("");
  const [navConfirmHref, setNavConfirmHref] = useState<string | null>(null);
  const [duplicateDate, setDuplicateDate] = useState("");
  const [joinSeries, setJoinSeries] = useState(DEFAULT_JOIN_SERIES);
  const backHref = typeof window !== "undefined" ? (sessionStorage.getItem("manageEventsUrl") || "/manage/events") : "/manage/events";

  const savedStatusRef = useRef<string>(initialState?.status ?? "draft");
  const savedFormRef = useRef<string>(JSON.stringify(initialState ?? newEventFormState()));
  // Link (slug): `slugDraft` is the hand-typed slug while the field is open
  // (null = closed). `slugPreview` is what the server says the event's link
  // will be — the same computation as the save, never a client-side guess.
  const [slugDraft, setSlugDraft] = useState<string | null>(null);
  const [slugDraftBase, setSlugDraftBase] = useState("");
  const [slugPreview, setSlugPreview] = useState<SlugPreview | null>(null);
  // Bumped after each edit save so the preview is asked again: a save that
  // publishes changes no field, but freezes the link.
  const [slugPreviewNonce, setSlugPreviewNonce] = useState(0);
  // Only a slug actually typed counts as hand-set: opening the field and
  // saving without a change keeps the automatic link.
  const slugDraftChanged = slugDraft !== null && slugDraft.trim() !== slugDraftBase;
  const isDirty = JSON.stringify(form) !== savedFormRef.current || coverFile !== null || slugDraftChanged;


  const firstOrganizerId = useMemo(
    () => [...form.organizerRoles].sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0))[0]?.organizerId ?? null,
    [form.organizerRoles],
  );
  useEffect(() => {
    const body: Record<string, unknown> = {
      title: form.title,
      attendanceMode: form.attendanceMode,
      locationId: form.locationId ?? null,
      scheduleKind: form.scheduleKind,
      eventTimezone: form.eventTimezone || "UTC",
      organizerIds: firstOrganizerId ? [firstOrganizerId] : [],
    };
    if (mode === "edit" && form.id) {
      body.eventId = form.id;
      body.locationLat = form.locationLat ?? null;
      body.locationLng = form.locationLng ?? null;
      body.locationCity = form.locationCity || null;
    }
    if (form.scheduleKind === "single") {
      body.singleStartAt = form.singleStartAt ? datetimeLocalToIso(form.singleStartAt, form.eventTimezone || "UTC") : null;
    } else {
      body.rruleDtstartLocal = form.rruleDtstartLocal || null;
    }
    if (slugDraftChanged && slugDraft !== null) body.slug = slugDraft.trim();
    let cancelled = false;
    const timer = setTimeout(() => {
      authorizedPost<SlugPreview>(getToken, "/events/slug-preview", body)
        .then((result) => { if (!cancelled) setSlugPreview(result); })
        .catch(() => { /* preview is advisory; the save reports real errors */ });
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [
    getToken, mode, form.id, form.title, form.attendanceMode, form.locationId, form.locationLat, form.locationLng,
    form.locationCity, form.scheduleKind, form.singleStartAt, form.rruleDtstartLocal, form.eventTimezone,
    firstOrganizerId, slugDraft, slugDraftChanged, slugPreviewNonce,
  ]);

  function saveMessage(newStatus: string): string {
    const prev = savedStatusRef.current;
    savedStatusRef.current = newStatus;
    if (prev !== newStatus) {
      if (newStatus === "draft") return t("manage.form.savedAsDraft");
      if (newStatus === "published") return t("manage.form.savedAndPublished");
      if (newStatus === "cancelled") return t("manage.form.savedAndCancelled");
      if (newStatus === "archived") return t("manage.form.savedAndArchived");
    }
    return t("manage.form.saved");
  }

  const savedMessages = [t("manage.form.saved"), t("manage.form.savedAsDraft"), t("manage.form.savedAndPublished"), t("manage.form.savedAndCancelled"), t("manage.form.savedAndArchived")];
  const isStatusError = status.startsWith(t("manage.form.errorPrefix", { message: "" }).split("{")[0] || "⚠");
  const isStatusSuccess = !!status && !isStatusError && status !== t("manage.form.saving") && status !== t("manage.form.edited");

  // Auto-dismiss success toasts after 3s with fade-out
  const [toastLeaving, setToastLeaving] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    clearTimeout(toastTimer.current);
    setToastLeaving(false);
    if (isStatusSuccess) {
      toastTimer.current = setTimeout(() => {
        setToastLeaving(true);
        setTimeout(() => { setStatus(""); setToastLeaving(false); }, 500);
      }, 3000);
    }
    return () => clearTimeout(toastTimer.current);
  }, [status, isStatusSuccess]);

  // Warn on browser close/refresh with unsaved changes
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (isDirty) { e.preventDefault(); }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isDirty]);

  const update = useCallback(<K extends keyof EventFormState>(key: K, value: EventFormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setStatus((prev) => savedMessages.includes(prev) ? "" : prev);
  }, [t]);

  // No client-side slug in create mode: the server generates it on save
  // (title + city, then host, then a number) and ignores any slug we'd send.

  // Load taxonomy metadata
  useEffect(() => {
    async function load() {
      try {
        const tax = await fetch(`${apiBase}/meta/taxonomies`, { cache: "no-store" }).then((r) => r.json()) as TaxonomyResponse;
        setTaxonomy(tax);
        // No auto-select defaults (UX-2/3)
      } catch (err) {
        console.error("Failed to load form metadata:", err);
      }
    }
    void load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const timezones = useMemo(() => {
    try {
      return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("timeZone");
    } catch {
      return ["UTC", "America/New_York", "America/Chicago", "America/Los_Angeles", "America/Sao_Paulo",
        "Europe/London", "Europe/Paris", "Europe/Berlin", "Europe/Belgrade", "Europe/Istanbul",
        "Asia/Dubai", "Asia/Tokyo", "Asia/Seoul", "Asia/Kolkata", "Australia/Sydney"];
    }
  }, []);

  const filteredTimezones = useMemo(() => {
    if (!tzSearch) return timezones;
    return timezones.filter((tz) => tz.toLowerCase().includes(tzSearch.toLowerCase()));
  }, [timezones, tzSearch]);

  function getTzOffset(tz: string, at: Date = new Date()): string {
    try {
      const parts = Intl.DateTimeFormat(undefined, { timeZone: tz, timeZoneName: "short" }).formatToParts(at);
      return parts.find((p) => p.type === "timeZoneName")?.value ?? "";
    } catch {
      return "";
    }
  }

  const organizerNamesById = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of form.organizerRoles) {
      if (r.organizerName) {
        map.set(r.organizerId, r.organizerName);
      }
    }
    return map;
  }, [form.organizerRoles]);
  const organizerAvatarsById = useMemo(() => {
    const map = new Map<string, string | null>();
    for (const r of form.organizerRoles) {
      map.set(r.organizerId, r.organizerImageUrl ?? r.organizerAvatarPath ?? null);
    }
    return map;
  }, [form.organizerRoles]);
  const organizerStatusesById = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of form.organizerRoles) {
      if (r.organizerStatus) map.set(r.organizerId, r.organizerStatus);
    }
    return map;
  }, [form.organizerRoles]);
  const roleLabelsById = useMemo(
    () => new Map((taxonomy?.organizerRoles ?? []).map((r) => [r.id, r.label])),
    [taxonomy],
  );
  const translatedRoleOptions = useMemo(
    () => (taxonomy?.organizerRoles ?? []).map((r) => ({ ...r, label: getRoleLabel(r.key, t) })),
    [taxonomy, t],
  );
  const selectedCategory = useMemo(
    () => taxonomy?.practices.categories.find((c) => c.id === form.practiceCategoryId),
    [taxonomy, form.practiceCategoryId],
  );

  const tagList = useMemo(() => csvToArray(form.tags).filter(Boolean), [form.tags]);
  const languageList = useMemo(() => csvToArray(form.languages).filter(Boolean), [form.languages]);

  const commonLanguages = useMemo(() => {
    try {
      const names = new Intl.DisplayNames([toDisplayNamesLocale(locale)], { type: "language" });
      return COMMON_LANGUAGE_CODES.map((code) => {
        let label: string;
        try { label = names.of(code) ?? code; } catch { label = code; }
        return { code, label };
      }).sort((a, b) => a.label.localeCompare(b.label));
    } catch {
      return COMMON_LANGUAGE_CODES.map((code) => ({ code, label: code }));
    }
  }, [locale]);

  const [availableTags, setAvailableTags] = useState<Array<{ tag: string; display: string }>>([]);

  useEffect(() => {
    fetch(`${apiBase}/meta/tags?q=&limit=30`)
      .then((r) => r.json())
      .then((data: { items: Array<{ tag: string; display: string }> }) => setAvailableTags(data.items))
      .catch(() => {});
  }, []);

  function toggleTag(tag: string) {
    if (tagList.includes(tag)) {
      update("tags", tagList.filter((t) => t !== tag).join(", "));
    } else {
      if (tagList.length >= 5) {
        setAlertMsg(t("manage.eventForm.maxTagsAllowed"));
        return;
      }
      update("tags", [...tagList, tag].join(", "));
    }
  }

  function toggleLanguage(code: string) {
    if (languageList.includes(code)) {
      update("languages", languageList.filter((l) => l !== code).join(", "));
    } else {
      update("languages", [...languageList, code].join(", "));
    }
  }

  function validateForm(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!form.title.trim()) errors.title = t("manage.form.required");
    if (slugDraftChanged && slugPreview?.mode === "manual" && slugPreview.slug === slugDraft.trim() && slugPreview.error) {
      errors.slug = slugErrorText(slugPreview.error);
    }
    if (!form.practiceCategoryId) errors.practiceCategoryId = t("manage.form.required");
    // Form times are wall clock in the event's timezone; compare as instants.
    const eventZone = form.eventTimezone || "UTC";
    if (form.scheduleKind === "single") {
      if (!form.singleStartAt) errors.singleStartAt = t("manage.form.required");
      if (!form.singleEndAt) errors.singleEndAt = t("manage.form.required");
      if (form.singleStartAt && form.singleEndAt && form.singleEndAt < form.singleStartAt) {
        errors.singleEndAt = t("manage.form.endBeforeStart");
      }
      // A date-only event's first day is in the past only once that day is over.
      const startCheck = form.dateOnly && form.singleStartAt
        ? `${form.singleStartAt.slice(0, 10)}T23:59`
        : form.singleStartAt;
      if (startCheck && isZonedLocalInPast(startCheck, eventZone)) {
        errors.singleStartAt = t("manage.form.dateInPast");
      }
    } else {
      if (!form.rruleDtstartLocal) errors.rruleDtstartLocal = t("manage.form.required");
      if (form.rruleDtstartLocal && isZonedLocalInPast(form.rruleDtstartLocal, eventZone)) {
        errors.rruleDtstartLocal = t("manage.form.dateInPast");
      }
      // Weekly with no BYDAY is ambiguous — backend would silently fall back to dtstart's weekday.
      // Require at least one day to be picked for weekly.
      if (form.rrule && /FREQ=WEEKLY/i.test(form.rrule) && !/BYDAY=/i.test(form.rrule)) {
        errors.rruleDtstartLocal = t("manage.eventForm.rrule.preview.pickDays") || "Pick at least one day of the week.";
      }
    }
    return errors;
  }

  function slugErrorText(error: string): string {
    if (error === "taken" || error === "slug_taken") return t("manage.form.slug.taken");
    if (error === "reserved" || error === "slug_reserved") return t("manage.form.slug.reserved");
    if (error === "slug_edit_forbidden") return t("manage.form.slug.forbidden");
    return t("manage.form.slug.invalid");
  }

  /** Shows a slug error from a save next to the link field. True when it was one. */
  function showSlugSaveError(err: unknown): boolean {
    const message = err instanceof Error ? err.message : "";
    if (!["slug_taken", "slug_invalid", "slug_reserved", "slug_edit_forbidden"].includes(message)) return false;
    setFieldErrors((p) => ({ ...p, slug: slugErrorText(message) }));
    requestAnimationFrame(() => document.getElementById("field-slug")?.scrollIntoView({ behavior: "smooth", block: "center" }));
    return true;
  }

  function buildEventPayload(f: EventFormState, m: "create" | "edit", cover: File | null, detached: boolean): Record<string, unknown> {
    const tags = csvToArray(f.tags);
    const languages = csvToArray(f.languages);
    const payload: Record<string, unknown> = {
      title: f.title || (m === "create" ? undefined : f.title),
      descriptionJson: { html: f.descriptionHtml },
      attendanceMode: f.attendanceMode,
      onlineUrl: f.onlineUrl || null,
      externalUrl: f.externalUrl || null,
      practiceCategoryId: f.practiceCategoryId || null,
      practiceSubcategoryId: f.practiceSubcategoryId || null,
      eventFormatId: f.eventFormatId || null,
      tags,
      languages,
      scheduleKind: f.scheduleKind,
      eventTimezone: f.eventTimezone,
      visibility: f.visibility,
      organizerRoles: f.organizerRoles,
      locationId: f.locationId,
      locationLat: f.locationLat ?? null,
      locationLng: f.locationLng ?? null,
      locationCity: f.locationCity || null,
      locationCountry: f.locationCountry || null,
      locationAddress: f.locationAddress || null,
      locationLabel: f.locationLabel || null,
    };
    if (m === "edit") payload.status = f.status;
    if (slugDraftChanged && slugDraft !== null) payload.slug = slugDraft.trim();
    if (detached && !f.detachedFromImport) payload.detachedFromImport = true;
    if (duplicate && m === "create") {
      // The server decides series and venue for a copy; import linkage never travels.
      Object.assign(payload, duplicateOfPayload(duplicate, joinSeries));
    } else {
      if (f.seriesId) payload.seriesId = f.seriesId;
      if (f.externalSource || f.externalId) {
        payload.externalSource = f.externalSource || null;
        payload.externalId = f.externalId || null;
      }
    }
    if (f.coverImageUrl && !cover) payload.coverImagePath = f.coverImageUrl;
    if (f.scheduleKind === "single") {
      // Start/End are wall-clock times in the event's timezone. Changing the
      // timezone keeps the typed clock time and reads it in the new zone.
      payload.singleStartAt = datetimeLocalToIso(f.singleStartAt, f.eventTimezone || "UTC");
      payload.singleEndAt = datetimeLocalToIso(f.singleEndAt, f.eventTimezone || "UTC");
    } else {
      payload.rrule = f.rrule;
      payload.rruleDtstartLocal = f.rruleDtstartLocal;
      payload.durationMinutes = Number.parseInt(f.durationMinutes, 10) || 90;
    }
    // Keep the flag on date-only events; others omit it (PATCH leaves it as is).
    if (f.dateOnly) payload.dateOnly = true;
    return payload;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    // If saving with status "published" and no hosts, show warning first
    if (form.status === "published" && form.organizerRoles.length === 0) {
      setPendingSubmit(true);
      setPublishHostDialog(true);
      return;
    }

    await doSubmit(false);
  }

  async function doSubmit(forceNoHost = false) {
    setSaving(true);
    setStatus(t("manage.form.saving"));

    const errors = validateForm();
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      setSaving(false);
      setStatus("");
      requestAnimationFrame(() => {
        const firstKey = Object.keys(errors)[0];
        document.getElementById(`field-${firstKey}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
      return;
    }
    setFieldErrors({});

    try {
      const payload = buildEventPayload(form, mode, coverFile, detachConfirmed);
      if (forceNoHost) payload.force = true;

      let resultId: string;
      let resultSlug: string;

      if (mode === "create") {
        const result = await authorizedPost<{ id: string; slug: string }>(getToken, "/events", payload);
        resultId = result.id;
        resultSlug = result.slug;
      } else {
        const result = await authorizedPatch<{ id: string; slug: string }>(getToken, `/events/${form.id}`, payload);
        resultId = result.id;
        resultSlug = result.slug;
      }

      if (coverFile) {
        try {
          const uploadResult = await authorizedUpload(getToken, "eventCover", resultId, coverFile);
          await authorizedPatch(getToken, `/events/${resultId}`, { coverImagePath: uploadResult.stored_path });
        } catch (uploadErr) {
          // Event was already created — redirect to edit page so re-saving won't create duplicates
          if (mode === "create") {
            router.replace(`/manage/events/${resultId}?saved=draft&uploadError=1`);
            return;
          }
          throw uploadErr;
        }
      }

      const savedForm = { ...form, slug: resultSlug || form.slug };
      savedFormRef.current = JSON.stringify(savedForm);
      if (mode === "create") {
        router.replace(`/manage/events/${resultId}?saved=draft`);
      } else {
        setForm(savedForm);
        setSlugDraft(null);
        setSlugPreviewNonce((n) => n + 1);
        setCoverFile(null);
        setStatus(saveMessage(form.status));
        onStatusChange?.(form.status);
      }
    } catch (err) {
      if (showSlugSaveError(err)) {
        setStatus("");
      } else if (err instanceof Error && err.message === "publish_requires_host") {
        setStatus("");
        setPublishHostDialog(true);
      } else {
        setStatus(t("manage.form.errorPrefix", { message: err instanceof Error ? err.message : t("manage.form.unknownError") }));
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveAndPublish(forceNoHost = false) {
    if (form.organizerRoles.length === 0 && !forceNoHost) {
      // Check if user has dismissed the warning permanently
      if (typeof window !== "undefined" && localStorage.getItem("hideNoHostWarning") === "true") {
        // Skip warning, proceed with publish
      } else {
        setPublishHostDialog(true);
        return;
      }
    }
    setSaving(true);
    setStatus("");
    const errors = validateForm();
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      setSaving(false);
      requestAnimationFrame(() => {
        const firstKey = Object.keys(errors)[0];
        document.getElementById(`field-${firstKey}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
      return;
    }
    setFieldErrors({});
    try {
      const payload = buildEventPayload(form, mode, coverFile, detachConfirmed);
      let resultId: string;
      let resultSlug: string;
      if (mode === "create") {
        const result = await authorizedPost<{ id: string; slug: string }>(getToken, "/events", payload);
        resultId = result.id;
        resultSlug = result.slug;
      } else {
        const result = await authorizedPatch<{ id: string; slug: string }>(getToken, `/events/${form.id}`, payload);
        resultId = result.id;
        resultSlug = result.slug;
      }
      if (coverFile) {
        try {
          const uploadResult = await authorizedUpload(getToken, "eventCover", resultId, coverFile);
          await authorizedPatch(getToken, `/events/${resultId}`, { coverImagePath: uploadResult.stored_path });
        } catch (uploadErr) {
          if (mode === "create") {
            router.replace(`/manage/events/${resultId}?saved=draft&uploadError=1`);
            return;
          }
          throw uploadErr;
        }
      }
      // Now publish (force if no host and user chose to proceed)
      const publishBody = form.organizerRoles.length === 0 ? { force: true } : {};
      await authorizedPost(getToken, `/events/${resultId}/publish`, publishBody);
      savedStatusRef.current = "published";
      setStatus(t("manage.form.savedAndPublished"));
      router.push(`/events/${resultSlug}`);
    } catch (err) {
      if (showSlugSaveError(err)) {
        setStatus("");
      } else if (err instanceof Error && err.message === "publish_requires_host") {
        setPublishHostDialog(true);
      } else {
        setStatus(t("manage.form.errorPrefix", { message: err instanceof Error ? err.message : t("manage.form.unknownError") }));
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveThenCreateHost() {
    // Trigger a form save (same as handleSubmit but redirect to create host)
    setSaving(true);
    setStatus("");
    setFieldErrors({});
    try {
      const payload = buildEventPayload(form, mode, coverFile, detachConfirmed);
      if (!payload.title) payload.title = "(Untitled)";

      if (mode === "create") {
        await authorizedPost<{ id: string; slug: string }>(getToken, "/events", payload);
      } else {
        await authorizedPatch<{ id: string; slug: string }>(getToken, `/events/${form.id}`, payload);
      }
      if (coverFile && form.id) {
        const uploadResult = await authorizedUpload(getToken, "eventCover", form.id, coverFile);
        await authorizedPatch(getToken, `/events/${form.id}`, { coverImagePath: uploadResult.stored_path });
      }
      router.push("/manage/hosts/new");
    } catch (err) {
      setStatus(t("manage.form.errorPrefix", { message: err instanceof Error ? err.message : t("manage.form.unknownError") }));
    } finally {
      setSaving(false);
    }
  }

  const showImportWarning = mode === "edit" && form.isImported && !detachConfirmed;

  return (
    <form className="manage-form" onSubmit={(e) => void handleSubmit(e)}>
      {duplicate && mode === "create" && (
        <div className="manage-duplicate-banner" role="status">
          <p>{t("manage.eventForm.duplicateNotice", { title: duplicate.sourceTitle })}</p>
          {duplicate.canJoinSeries && (
            <label className="manage-duplicate-series">
              <input
                type="checkbox"
                id="duplicate-join-series"
                checked={joinSeries}
                onChange={(e) => setJoinSeries(e.target.checked)}
              />
              <span>{t("manage.eventForm.duplicateJoinSeries")}</span>
            </label>
          )}
          {duplicate.canJoinSeries && (
            <span className="meta manage-duplicate-series-hint" style={{ fontSize: "0.75rem" }}>
              {t("manage.eventForm.duplicateJoinSeriesHint")}
            </span>
          )}
        </div>
      )}
      {showImportWarning && (
        <ImportWarningBanner
          isDetached={form.detachedFromImport}
          importSource={form.importSource}
          onDetach={form.detachedFromImport ? undefined : () => setDetachConfirmed(true)}
        />
      )}

      {/* Basic Details */}
      <div className="manage-form-section">
        <h3>{t("manage.form.basicDetails")}</h3>
        <div id="field-title">
          <label>{t("manage.form.title")} <span className="field-required-mark">*</span></label>
          <input
            value={form.title}
            onChange={(e) => { update("title", e.target.value); if (fieldErrors.title) setFieldErrors((p) => ({ ...p, title: "" })); }}
            className={fieldErrors.title ? "field-invalid" : undefined}
          />
          {fieldErrors.title && <span className="field-error">{fieldErrors.title}</span>}
        </div>

        {/* Link (slug): computed by the server; owner or admin can set it by hand. */}
        <div id="field-slug" className="slug-field">
          <label htmlFor="event-slug-input">{t("manage.form.urlSlug")}</label>
          {slugDraft === null ? (
            <div className="slug-field-row">
              <code className="slug-field-value">/events/{slugPreview?.slug ?? (form.slug || "…")}</code>
              {slugPreview?.canEdit && (
                <button
                  type="button"
                  className="secondary-btn slug-field-btn"
                  onClick={() => {
                    const current = slugPreview.slug ?? form.slug ?? "";
                    setSlugDraftBase(current);
                    setSlugDraft(current);
                  }}
                >
                  {t("manage.form.slug.edit")}
                </button>
              )}
            </div>
          ) : (
            <div className="slug-field-row">
              <span className="slug-field-prefix">/events/</span>
              <input
                id="event-slug-input"
                value={slugDraft}
                autoFocus
                spellCheck={false}
                autoCapitalize="none"
                maxLength={90}
                onChange={(e) => {
                  setSlugDraft(e.target.value);
                  if (fieldErrors.slug) setFieldErrors((p) => ({ ...p, slug: "" }));
                }}
                className={fieldErrors.slug ? "field-invalid" : undefined}
              />
              <button
                type="button"
                className="secondary-btn slug-field-btn"
                onClick={() => { setSlugDraft(null); setFieldErrors((p) => ({ ...p, slug: "" })); }}
              >
                {t("manage.form.slug.cancel")}
              </button>
            </div>
          )}
          {fieldErrors.slug ? (
            <span className="field-error">{fieldErrors.slug}</span>
          ) : slugDraftChanged && slugPreview?.mode === "manual" && slugPreview.slug === slugDraft.trim() && slugPreview.error ? (
            <span className="field-error">{slugErrorText(slugPreview.error)}</span>
          ) : (
            <span className="field-hint">
              {slugDraftChanged
                ? (slugPreview?.everPublished ? t("manage.form.slug.redirectHint") : t("manage.form.slug.manualHint"))
                : slugPreview?.mode === "frozen"
                  ? t("manage.form.slug.frozenHint")
                  : slugPreview?.mode === "manual"
                    ? t("manage.form.slug.manualHint")
                    : t("manage.form.slug.autoHint")}
            </span>
          )}
        </div>

        <div>
          <label>{t("manage.eventForm.attendanceMode")}</label>
          <select value={form.attendanceMode} onChange={(e) => update("attendanceMode", e.target.value as EventFormState["attendanceMode"])}>
            <option value="in_person">{t("manage.eventForm.attendanceInPerson")}</option>
            <option value="online">{t("manage.eventForm.attendanceOnline")}</option>
            <option value="hybrid">{t("manage.eventForm.attendanceHybrid")}</option>
          </select>
        </div>

        {(form.attendanceMode === "online" || form.attendanceMode === "hybrid") && (
          <div>
            <label>{t("manage.eventForm.onlineUrl")}</label>
            <input value={form.onlineUrl} onChange={(e) => update("onlineUrl", e.target.value)} placeholder="https://..." />
          </div>
        )}

        {taxonomy && (
          <>
            <div id="field-practiceCategoryId">
              <label>{t("admin.placeholder.categorySingular") || taxonomy.uiLabels.categorySingular} <span className="field-required-mark">*</span></label>
              <select
                value={form.practiceCategoryId}
                onChange={(e) => { update("practiceCategoryId", e.target.value); update("practiceSubcategoryId", ""); if (fieldErrors.practiceCategoryId) setFieldErrors((p) => ({ ...p, practiceCategoryId: "" })); }}
                className={fieldErrors.practiceCategoryId ? "field-invalid" : undefined}
              >
                <option value="">{t("manage.eventForm.selectCategory")}</option>
                {taxonomy.practices.categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.label}</option>
                ))}
              </select>
              {fieldErrors.practiceCategoryId && <span className="field-error">{fieldErrors.practiceCategoryId}</span>}
            </div>

            {selectedCategory && selectedCategory.subcategories.length > 0 && (
              <div>
                <label>{t("manage.eventForm.subcategory")}</label>
                <select value={form.practiceSubcategoryId} onChange={(e) => update("practiceSubcategoryId", e.target.value)}>
                  <option value="">{t("manage.eventForm.none")}</option>
                  {selectedCategory.subcategories.map((s) => (
                    <option key={s.id} value={s.id}>{s.label}</option>
                  ))}
                </select>
              </div>
            )}

            {taxonomy.eventFormats && taxonomy.eventFormats.length > 0 && (
              <div>
                <label>{t("manage.eventForm.format")}</label>
                <select value={form.eventFormatId} onChange={(e) => update("eventFormatId", e.target.value)}>
                  <option value="">{t("manage.eventForm.none")}</option>
                  {taxonomy.eventFormats.map((f) => (
                    <option key={f.id} value={f.id}>{getFormatLabel(f.key, f.label, t)}</option>
                  ))}
                </select>
              </div>
            )}
          </>
        )}

        {/* Import Info (edit mode, imported events only) */}
        {mode === "edit" && form.isImported && (
          <div
            style={{
              padding: "12px 16px",
              borderRadius: 6,
              backgroundColor: "var(--surface, #f8f8f8)",
              border: "1px solid var(--border)",
              marginBottom: 8,
            }}
          >
            <strong style={{ fontSize: "0.85rem" }}>{t("manage.eventForm.importInformation")}</strong>
            <div className="meta" style={{ marginTop: 4 }}>
              {t("manage.eventForm.importSource", { source: form.importSource ?? t("common.unknown") })}
              {form.externalId && <span> &middot; {t("manage.eventForm.externalId", { id: form.externalId })}</span>}
            </div>
            {form.detachedAt && (
              <div className="meta">{t("manage.eventForm.detachedOn", { date: formatSiteDate(form.detachedAt, locale) })}</div>
            )}
          </div>
        )}

        {/* Admin-only: series & external identifiers */}
        {mode === "edit" && isAdmin && (
          <div
            style={{
              padding: "12px 16px",
              borderRadius: 6,
              backgroundColor: "var(--surface, #f8f8f8)",
              border: "1px solid var(--border)",
              marginBottom: 8,
            }}
          >
            <strong style={{ fontSize: "0.85rem" }}>Admin fields</strong>
            <div style={{ marginTop: 8 }}>
              <label>Series ID</label>
              <input
                value={form.seriesId}
                onChange={(e) => update("seriesId", e.target.value)}
                placeholder="UUID — defaults to event ID"
              />
            </div>
            <div style={{ marginTop: 8 }}>
              <label>External source</label>
              <input
                value={form.externalSource}
                onChange={(e) => update("externalSource", e.target.value)}
              />
            </div>
            <div style={{ marginTop: 8 }}>
              <label>External ID</label>
              <input
                value={form.externalId}
                onChange={(e) => update("externalId", e.target.value)}
              />
            </div>
          </div>
        )}
      </div>

      {/* Schedule */}
      <div className="manage-form-section">
        <h3>{t("manage.form.schedule")}</h3>
        <div>
          <label>{t("manage.eventForm.scheduleType")}</label>
          <select value={form.scheduleKind} onChange={(e) => update("scheduleKind", e.target.value as "single" | "recurring")}>
            <option value="single">{t("manage.eventForm.scheduleSingle")}</option>
            <option value="recurring">{t("manage.eventForm.scheduleRecurring")}</option>
          </select>
        </div>

        <div style={{ marginTop: 12, position: "relative" }}>
          <label>{t("manage.eventForm.timezone")}</label>
          <input
            placeholder={t("manage.eventForm.searchTimezone")}
            value={tzOpen ? tzSearch : (form.eventTimezone ? `${form.eventTimezone} (${getTzOffset(form.eventTimezone)})` : "")}
            onChange={(e) => { setTzSearch(e.target.value); setTzOpen(true); }}
            onFocus={() => { setTzSearch(""); setTzOpen(true); }}
            onBlur={() => { tzBlurTimer.current = setTimeout(() => setTzOpen(false), 200); }}
            autoComplete="off"
          />
          {tzOpen && (
            <div className="tz-dropdown">
              {filteredTimezones.length === 0 ? (
                <div className="tz-dropdown-empty">{t("manage.eventForm.noMatchingTimezones")}</div>
              ) : (
                <>
                  {!tzSearch && filteredTimezones.length > 50 && (
                    <div className="tz-dropdown-hint">{t("manage.eventForm.timezoneHint", { count: String(filteredTimezones.length) })}</div>
                  )}
                  {filteredTimezones.map((tz) => (
                    <button
                      key={tz}
                      type="button"
                      className={`tz-dropdown-item${tz === form.eventTimezone ? " tz-dropdown-item-active" : ""}`}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        clearTimeout(tzBlurTimer.current);
                        update("eventTimezone", tz);
                        setTzSearch("");
                        setTzOpen(false);
                      }}
                    >
                      {tz} <span className="tz-dropdown-offset">({getTzOffset(tz)})</span>
                    </button>
                  ))}
                </>
              )}
            </div>
          )}
        </div>

        {form.scheduleKind === "single" && duplicate && mode === "create" && (
          <div className="manage-duplicate-date" style={{ marginTop: 12 }}>
            <label htmlFor="duplicate-new-date">
              {t("manage.eventForm.duplicateNewDate")} <span className="field-required-mark">*</span>
            </label>
            <input
              id="duplicate-new-date"
              type="date"
              required
              autoFocus
              value={duplicateDate}
              onChange={(e) => {
                const date = e.target.value;
                setDuplicateDate(date);
                const { start, end } = applyDuplicateDate(date, duplicate);
                update("singleStartAt", start);
                update("singleEndAt", end);
                if (fieldErrors.singleStartAt || fieldErrors.singleEndAt) {
                  setFieldErrors((p) => ({ ...p, singleStartAt: "", singleEndAt: "" }));
                }
              }}
              className={fieldErrors.singleStartAt ? "field-invalid" : undefined}
            />
          </div>
        )}

        {form.scheduleKind === "single" ? (
          <div className="event-form-datetime-row">
            <div id="field-singleStartAt">
              <label>{t("manage.eventForm.start")} <span className="field-required-mark">*</span></label>
              <input
                type={form.dateOnly ? "date" : "datetime-local"}
                value={form.dateOnly ? form.singleStartAt.slice(0, 10) : form.singleStartAt}
                onChange={(e) => {
                  // Date-only: first day 00:00 in the event timezone.
                  const val = form.dateOnly && e.target.value ? `${e.target.value}T00:00` : e.target.value;
                  update("singleStartAt", val);
                  if (!form.singleEndAt && val) {
                    update("singleEndAt", form.dateOnly ? `${val.slice(0, 10)}T23:59` : val);
                  }
                  if (fieldErrors.singleStartAt) setFieldErrors((p) => ({ ...p, singleStartAt: "" }));
                }}
                className={fieldErrors.singleStartAt ? "field-invalid" : undefined}
              />
              {fieldErrors.singleStartAt && <span className="field-error">{fieldErrors.singleStartAt}</span>}
            </div>
            <div id="field-singleEndAt">
              <label>{t("manage.eventForm.end")} <span className="field-required-mark">*</span></label>
              <input
                type={form.dateOnly ? "date" : "datetime-local"}
                value={form.dateOnly ? form.singleEndAt.slice(0, 10) : form.singleEndAt}
                onChange={(e) => {
                  // Date-only: last day 23:59 in the event timezone (inclusive).
                  const val = form.dateOnly && e.target.value ? `${e.target.value}T23:59` : e.target.value;
                  update("singleEndAt", val);
                  if (fieldErrors.singleEndAt) setFieldErrors((p) => ({ ...p, singleEndAt: "" }));
                }}
                className={fieldErrors.singleEndAt ? "field-invalid" : undefined}
              />
              {fieldErrors.singleEndAt && <span className="field-error">{fieldErrors.singleEndAt}</span>}
            </div>
            {!form.dateOnly && (
            <span className="meta event-form-tz-hint" style={{ fontSize: "0.75rem", gridColumn: "1 / -1" }}>
              {t("manage.eventForm.timesInTimezone", {
                // Offset on the event's own date, so a summer event shows summer time.
                timezone: `${form.eventTimezone || "UTC"} (${getTzOffset(
                  form.eventTimezone || "UTC",
                  form.singleStartAt ? zonedLocalToUtc(form.singleStartAt, form.eventTimezone || "UTC") : undefined,
                )})`,
              })}
            </span>
            )}
          </div>
        ) : (
          <div id="field-rruleDtstartLocal" style={{ marginTop: 12 }}>
            <RruleBuilder
              rrule={form.rrule}
              dtstartLocal={form.rruleDtstartLocal}
              durationMinutes={form.durationMinutes}
              eventTimezone={form.eventTimezone}
              initialStartTime={duplicate?.startTime || undefined}
              requireStartDate={Boolean(duplicate && mode === "create")}
              dateOnly={form.dateOnly}
              onChange={(newRrule, newDtstart, newDuration) => {
                update("rrule", newRrule);
                update("rruleDtstartLocal", newDtstart);
                update("durationMinutes", newDuration);
                if (newDtstart && fieldErrors.rruleDtstartLocal) setFieldErrors((p) => ({ ...p, rruleDtstartLocal: "" }));
              }}
            />
            {fieldErrors.rruleDtstartLocal && <span className="field-error">{fieldErrors.rruleDtstartLocal}</span>}
          </div>
        )}
      </div>

      {/* Location */}
      <div className="manage-form-section">
        <h3>{t("manage.form.location")}</h3>
        {!form.locationId && (
          <LocationSearchField
            getToken={getToken}
            selectedLabel=""
            onSelect={(loc) => {
              update("locationId", loc.id);
              update("locationLabel", loc.formatted_address);
              update("locationCity", loc.city ?? "");
              update("locationCountry", (loc.country_code ?? "").toUpperCase());
              update("locationLat", loc.lat);
              update("locationLng", loc.lng);
              update("locationAddress", loc.formatted_address);
            }}
            onClear={() => {}}
          />
        )}
        {form.locationId && (
          <div style={{ marginTop: 12, border: "1px solid var(--border, #e0e0e0)", borderRadius: 8, padding: 12, background: "var(--surface, #f8f8f8)", position: "relative" }}>
            <button
              type="button"
              onClick={() => {
                update("locationId", null);
                update("locationLabel", "");
                update("locationCity", "");
                update("locationCountry", "");
                update("locationLat", null);
                update("locationLng", null);
                update("locationAddress", "");
              }}
              style={{ position: "absolute", top: 8, right: 8, background: "none", border: "none", cursor: "pointer", fontSize: "1.1rem", color: "var(--muted, #888)", lineHeight: 1, padding: "2px 6px" }}
              aria-label={t("manage.hostForm.removeLocation")}
            >
              &times;
            </button>
            <div className="event-form-location-grid">
              <div className="kv" style={{ gridColumn: "1 / -1" }}>
                <label>{t("manage.eventForm.address")}</label>
                <input value={form.locationAddress} onChange={(e) => update("locationAddress", e.target.value)} />
              </div>
              <div className="kv">
                <label>{t("manage.eventForm.city")}</label>
                <input value={form.locationCity} onChange={(e) => update("locationCity", e.target.value)} />
              </div>
              <div className="kv">
                <label>{t("manage.eventForm.country")}</label>
                <select value={form.locationCountry} onChange={(e) => update("locationCountry", e.target.value)}>
                  <option value="">{t("manage.eventForm.selectCountry")}</option>
                  {countryOptions.map((c) => (
                    <option key={c.code} value={c.code}>{c.label}</option>
                  ))}
                </select>
              </div>
              <div className="kv">
                <label>{t("manage.eventForm.latitude")}</label>
                <input type="number" step="any" value={form.locationLat ?? ""} onChange={(e) => update("locationLat", e.target.value ? parseFloat(e.target.value) : null)} />
              </div>
              <div className="kv">
                <label>{t("manage.eventForm.longitude")}</label>
                <input type="number" step="any" value={form.locationLng ?? ""} onChange={(e) => update("locationLng", e.target.value ? parseFloat(e.target.value) : null)} />
              </div>
            </div>
            {form.locationLat != null && form.locationLng != null && (
              <div style={{ marginTop: 8, height: 220 }}>
                <AdminLocationPreviewMap
                  lat={form.locationLat}
                  lng={form.locationLng}
                  onMarkerChange={(lat, lng) => { update("locationLat", lat); update("locationLng", lng); }}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Description */}
      <div className="manage-form-section">
        <h3>{t("manage.form.description")}</h3>
        <RichTextEditor value={form.descriptionHtml} onChange={(html) => update("descriptionHtml", html)} />
      </div>

      {/* Cover Image */}
      <div className="manage-form-section">
        <h3>{t("manage.form.coverImage")}</h3>
        {form.coverImageUrl && !coverFile && (
          <div style={{ marginBottom: 8 }}>
            <img
              src={form.coverImageUrl.startsWith("http") ? form.coverImageUrl : `${apiBase.replace("/api", "")}${form.coverImageUrl}`}
              alt="Cover"
              style={{ maxWidth: 300, maxHeight: 180, objectFit: "cover", borderRadius: 6 }}
            />
          </div>
        )}
        <input type="file" accept="image/*" onChange={(e) => setCoverFile(e.target.files?.[0] ?? null)} />
        <div style={{ marginTop: 8 }}>
          <label>{t("manage.form.orPasteImageUrl")}</label>
          <input
            type="text"
            inputMode="url"
            value={coverFile ? "" : form.coverImageUrl}
            onChange={(e) => { setCoverFile(null); update("coverImageUrl", e.target.value); }}
            placeholder="https://..."
            disabled={!!coverFile}
          />
        </div>
      </div>

      {/* Details */}
      <div className="manage-form-section">
        <h3>{t("manage.form.languages")}</h3>
        <div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
            {commonLanguages.map((lang) => {
              const selected = languageList.includes(lang.code);
              return (
                <button
                  key={lang.code}
                  type="button"
                  onClick={() => toggleLanguage(lang.code)}
                  style={{
                    padding: "6px 14px",
                    borderRadius: 999,
                    border: `1.5px solid ${selected ? "var(--accent)" : "var(--border)"}`,
                    background: selected ? "var(--accent-bg, #e8f0fe)" : "transparent",
                    color: selected ? "var(--accent)" : "var(--ink)",
                    fontWeight: 400,
                    fontSize: "0.85rem",
                    cursor: "pointer",
                  }}
                >
                  {lang.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="manage-form-section">
        <h3>{t("manage.form.tags")}</h3>
        <div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
            {availableTags.map((tag) => {
              const selected = tagList.includes(tag.tag);
              return (
                <button
                  key={tag.tag}
                  type="button"
                  onClick={() => toggleTag(tag.tag)}
                  style={{
                    padding: "6px 14px",
                    borderRadius: 999,
                    border: `1.5px solid ${selected ? "var(--accent)" : "var(--border)"}`,
                    background: selected ? "var(--accent-bg, #e8f0fe)" : "transparent",
                    color: selected ? "var(--accent)" : "var(--ink)",
                    fontWeight: 400,
                    fontSize: "0.85rem",
                    cursor: "pointer",
                  }}
                >
                  {(() => { const k = `tag.${tag.tag.replace(/ /g, "-")}`; const v = t(k); return v !== k ? v : tag.display; })()}
                </button>
              );
            })}
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", marginTop: 6 }}>
            <span className="meta" style={{ fontSize: "0.75rem" }}>{t("manage.eventForm.selectUpTo5Tags")}</span>
            <button type="button" onClick={() => setSuggestOpen(true)}
              style={{ background: "none", border: "none", cursor: "pointer", color: "var(--muted)", fontSize: "0.75rem", textDecoration: "underline", padding: 0 }}>
              {t("manage.eventForm.suggestTag")}
            </button>
          </div>
        </div>
      </div>

      <div className="manage-form-section">
        <h3>{t("manage.eventForm.externalLink")}</h3>
        <div>
          <input
            value={form.externalUrl}
            onChange={(e) => update("externalUrl", e.target.value)}
            placeholder="https://..."
          />
          <span className="meta" style={{ fontSize: "0.75rem" }}>{t("manage.eventForm.externalLinkHint")}</span>
        </div>
      </div>

      <div className="manage-form-section">
        <h3>{t("manage.form.visibility")}</h3>
        <div>
          <select value={form.visibility} onChange={(e) => update("visibility", e.target.value as "public" | "unlisted")}>
            <option value="public">{t("manage.eventForm.visibilityPublic")}</option>
            <option value="unlisted">{t("manage.eventForm.visibilityUnlisted")}</option>
          </select>
          <span className="meta" style={{ fontSize: "0.75rem" }}>
            {form.visibility === "public" && t("manage.form.visibilityHint.public")}
            {form.visibility === "unlisted" && t("manage.form.visibilityHint.unlisted")}
          </span>
        </div>
      </div>

      {/* Hosts */}
      {taxonomy && (
        <div className="manage-form-section" id="hosts">
          <h3>{t("manage.form.hosts")}</h3>
          <HostLinker
            getToken={getToken}
            roleOptions={translatedRoleOptions}
            roles={form.organizerRoles}
            onChange={(roles) => update("organizerRoles", roles)}
            organizerNamesById={organizerNamesById}
            organizerAvatarsById={organizerAvatarsById}
            organizerStatusesById={organizerStatusesById}
            roleLabelsById={roleLabelsById}
            isAdmin={isAdmin}
            onSaveThenCreateHost={() => void handleSaveThenCreateHost()}
          />
        </div>
      )}

      {/* Status (edit only) */}
      {mode === "edit" && (
        <div className="manage-form-section">
          <h3>{t("manage.form.status")}</h3>
          <select value={form.status} onChange={(e) => update("status", e.target.value as EventFormState["status"])}>
            <option value="draft">{t("common.status.draft")}</option>
            <option value="published">{t("common.status.published")}</option>
            <option value="cancelled">{t("common.status.cancelled")}</option>
            <option value="archived">{t("common.status.archived")}</option>
          </select>
          <span className="meta" style={{ fontSize: "0.75rem" }}>
            {form.status === "draft" && t("manage.form.statusHint.draft")}
            {form.status === "published" && t("manage.form.statusHint.published")}
            {form.status === "cancelled" && t("manage.form.statusHint.cancelled")}
            {form.status === "archived" && t("manage.form.statusHint.archived")}
          </span>
        </div>
      )}

      {/* Actions */}
      <div className="manage-form-actions-wrap">
        {status && (
          <div className={`manage-save-toast ${isStatusError ? "manage-save-toast--error" : "manage-save-toast--success"} ${toastLeaving ? "manage-save-toast--leaving" : ""}`}>
            {status}
          </div>
        )}
        <div className="manage-form-actions">
          <div className="manage-form-actions-left">
            <button type="submit" className="primary-btn" disabled={saving}>
              {mode === "create" ? t("manage.form.saveDraft") : t("manage.form.save")}
            </button>
            {mode === "create" && (
              <button
                type="button"
                className="secondary-btn"
                disabled={saving}
                onClick={() => void handleSaveAndPublish()}
              >
                {t("manage.eventForm.saveAndPublish")}
              </button>
            )}
            {extraActions}
            {mode === "edit" && duplicateHref && (
              <button
                type="button"
                className="secondary-btn"
                disabled={saving}
                onClick={() => (isDirty ? setNavConfirmHref(duplicateHref) : router.push(duplicateHref))}
              >
                {t("manage.eventCard.duplicate")}
              </button>
            )}
            {onDelete && (
              <button type="button" className="manage-btn-delete" style={{ padding: "8px 18px", borderRadius: 4, cursor: "pointer", fontWeight: 500, fontSize: "0.9rem" }} onClick={() => setDeleteConfirmOpen(true)} disabled={saving}>
                {t("manage.eventForm.delete")}
              </button>
            )}
          </div>
          <div className="manage-form-actions-right">
            <button
              type="button"
              className="ghost-btn manage-back-btn"
              onClick={() => isDirty ? setNavConfirmHref(backHref) : router.push(backHref)}
            >
              ← {t("manage.sidebar.myEvents")}
            </button>
            {mode === "edit" && form.slug && (
              <a href={`/events/${form.slug}`} target="_blank" rel="noopener noreferrer" className="manage-view-entity-btn">
                {t("manage.form.viewEvent")} ↗
              </a>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={publishHostDialog}
        title={t("manage.eventForm.noHostWarningTitle")}
        message={t("manage.eventForm.noHostWarningMessage")}
        confirmLabel={t("manage.eventForm.noHostIgnore")}
        cancelLabel={t("manage.eventForm.noHostAddHost")}
        variant="warning"
        showDontShowAgain
        dontShowAgainChecked={noHostDontShow}
        onDontShowAgainChange={setNoHostDontShow}
        onConfirm={() => {
          setPublishHostDialog(false);
          setPendingSubmit(false);
          if (noHostDontShow) localStorage.setItem("hideNoHostWarning", "true");
          void doSubmit(true);
        }}
        onCancel={() => {
          setPublishHostDialog(false);
          setPendingSubmit(false);
          setStatus("");
          document.getElementById("hosts")?.scrollIntoView({ behavior: "smooth" });
        }}
      />

      <ConfirmDialog
        open={deleteConfirmOpen}
        title={t("manage.confirm.title")}
        message={t("manage.eventCard.confirmDelete")}
        confirmLabel={t("common.action.ok")}
        cancelLabel={t("manage.common.cancel")}
        variant="danger"
        onConfirm={() => { setDeleteConfirmOpen(false); onDelete?.(); }}
        onCancel={() => setDeleteConfirmOpen(false)}
      />

      <ConfirmDialog
        open={!!alertMsg}
        title={t("manage.confirm.title")}
        message={alertMsg}
        confirmLabel={t("common.action.ok")}
        onConfirm={() => setAlertMsg("")}
        onCancel={() => setAlertMsg("")}
      />

      <ConfirmDialog
        open={!!navConfirmHref}
        title={t("manage.form.unsavedTitle")}
        message={t("manage.form.unsavedMessage")}
        confirmLabel={t("manage.form.unsavedLeave")}
        cancelLabel={t("manage.form.unsavedStay")}
        variant="warning"
        onConfirm={() => { const href = navConfirmHref; setNavConfirmHref(null); if (href) router.push(href); }}
        onCancel={() => setNavConfirmHref(null)}
      />

      {suggestOpen && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000 }}
          onClick={() => { if (!suggestSubmitting) { setSuggestOpen(false); setSuggestDone(false); } }}>
          <div style={{ background: "var(--surface, #fff)", borderRadius: 12, padding: 24, maxWidth: 420, width: "90%", boxShadow: "0 8px 32px rgba(0,0,0,0.2)" }}
            onClick={(e) => e.stopPropagation()}>
            {suggestDone ? (
              <div style={{ textAlign: "center", padding: "16px 0" }}>
                <p style={{ fontSize: "1rem", fontWeight: 500, color: "var(--ink)" }}>{t("manage.eventForm.suggestSuccess")}</p>
                <button type="button" className="secondary-btn" style={{ marginTop: 16 }}
                  onClick={() => { setSuggestOpen(false); setSuggestDone(false); }}>
                  {t("manage.eventForm.close")}
                </button>
              </div>
            ) : (
              <>
                <h3 style={{ margin: "0 0 8px", fontSize: "1.1rem" }}>{t("manage.eventForm.suggestNewTag")}</h3>
                <p className="meta" style={{ margin: "0 0 16px", fontSize: "0.85rem" }}>
                  {t("manage.eventForm.suggestTagDescription")}
                </p>
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div>
                    <label style={{ fontSize: "0.85rem", fontWeight: 500 }}>{t("manage.eventForm.tagName")}</label>
                    <input value={suggestTag} onChange={(e) => setSuggestTag(e.target.value)}
                      placeholder={t("manage.eventForm.tagNamePlaceholder")} maxLength={60} style={{ marginTop: 4 }} />
                  </div>
                  <div>
                    <label style={{ fontSize: "0.85rem", fontWeight: 500 }}>{t("manage.eventForm.whyTagNeeded")} <span className="meta">({t("manage.eventForm.optional")})</span></label>
                    <textarea value={suggestReason} onChange={(e) => setSuggestReason(e.target.value)}
                      placeholder={t("manage.eventForm.tagReasonPlaceholder")} maxLength={500} rows={3} style={{ marginTop: 4, width: "100%", resize: "vertical" }} />
                  </div>
                  <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 4 }}>
                    <button type="button" className="secondary-btn" onClick={() => { setSuggestOpen(false); setSuggestTag(""); setSuggestReason(""); }}
                      disabled={suggestSubmitting}>
                      {t("manage.form.cancel")}
                    </button>
                    <button type="button" className="primary-btn" disabled={!suggestTag.trim() || suggestSubmitting}
                      onClick={async () => {
                        setSuggestSubmitting(true);
                        try {
                          const { authorizedPost } = await import("../../lib/manageApi");
                          await authorizedPost(getToken, "/admin/tag-suggestions", {
                            tag: suggestTag.trim(),
                            reason: suggestReason.trim() || undefined,
                          });
                          setSuggestTag("");
                          setSuggestReason("");
                          setSuggestDone(true);
                        } catch {
                          setAlertMsg(t("manage.eventForm.suggestFailed"));
                        } finally {
                          setSuggestSubmitting(false);
                        }
                      }}>
                      {suggestSubmitting ? t("manage.eventForm.submitting") : t("manage.eventForm.submit")}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </form>
  );
}
