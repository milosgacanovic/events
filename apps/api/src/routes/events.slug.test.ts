import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../db/eventRepo", () => ({
  createEvent: vi.fn(),
  getEventById: vi.fn(),
  getEventByExternalRef: vi.fn().mockResolvedValue(null),
  getEventBySlug: vi.fn(),
  searchEventsFallback: vi.fn(),
  setEventOrganizers: vi.fn(),
  updateEvent: vi.fn(),
  eventHasOrganizers: vi.fn().mockResolvedValue(true),
}));
vi.mock("../db/eventSlugRepo", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../db/eventSlugRepo")>();
  return {
    ...actual,
    checkManualSlug: vi.fn().mockResolvedValue({ ok: true }),
    computeAutoSlug: vi.fn().mockResolvedValue("auto-slug"),
    getStoredSlugState: vi.fn(),
    isEventOwner: vi.fn().mockResolvedValue(true),
    refreshAutoSlug: vi.fn().mockResolvedValue(null),
    setManualSlug: vi.fn().mockResolvedValue({ ok: true }),
  };
});
vi.mock("../db/cityRepo", () => ({ getCityPagePath: vi.fn().mockResolvedValue(null) }));
vi.mock("../db/seriesHubRepo", () => ({ getCurrentHubSlug: vi.fn().mockResolvedValue(null) }));
vi.mock("../db/locationRepo", () => ({
  createLocation: vi.fn(),
  getEventDefaultLocation: vi.fn().mockResolvedValue(null),
  setEventDefaultLocation: vi.fn(),
  updateLocation: vi.fn(),
}));
vi.mock("../db/userRepo", () => ({
  findOrCreateUserBySub: vi.fn().mockResolvedValue("00000000-0000-0000-0000-000000000001"),
  isServiceAccount: vi.fn().mockResolvedValue(false),
}));
vi.mock("../services/eventLifecycleService", () => ({
  publishEvent: vi.fn(),
  unpublishEvent: vi.fn(),
  cancelEvent: vi.fn(),
  regenerateOccurrences: vi.fn(),
  syncSeriesForEvent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../middleware/ownership", () => ({
  resolveUserId: vi.fn().mockResolvedValue("00000000-0000-0000-0000-000000000001"),
  requireEventAccess: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../services/activityLogger", () => ({ recordActivity: vi.fn() }));

import { createEvent, getEventById, updateEvent } from "../db/eventRepo";
import {
  checkManualSlug,
  computeAutoSlug,
  getStoredSlugState,
  isEventOwner,
  refreshAutoSlug,
  setManualSlug,
} from "../db/eventSlugRepo";
import eventRoutes from "./events";

const EVENT_ID = "00000000-0000-0000-0000-0000000000aa";

function storedEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: EVENT_ID,
    slug: "danse-consciente-fribourg",
    title: "Danse consciente",
    status: "draft",
    published_at: null,
    visibility: "public",
    is_imported: false,
    series_id: EVENT_ID,
    schedule_kind: "single",
    date_only: false,
    ...overrides,
  };
}

async function buildApp(auth: Record<string, unknown> = { sub: "editor-1", roles: ["editor"], isAdmin: false, isEditor: true }) {
  const app = Fastify();
  app.decorate("db", { query: vi.fn().mockResolvedValue({ rows: [] }) } as never);
  app.decorate("meiliService", {} as never);
  app.decorate("authenticate", async () => {});
  app.decorate("requireEditor", async (request) => {
    request.auth = auth as never;
  });
  app.decorate("requireAdmin", async () => {});
  await app.register(eventRoutes);
  return app;
}

function createPayload(overrides: Record<string, unknown> = {}) {
  return {
    title: "Danse consciente",
    descriptionJson: {},
    attendanceMode: "in_person",
    practiceCategoryId: "11111111-1111-1111-1111-111111111111",
    scheduleKind: "single",
    eventTimezone: "Europe/Zurich",
    singleStartAt: "2027-02-04T18:30:00.000Z",
    singleEndAt: "2027-02-04T20:30:00.000Z",
    ...overrides,
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("PATCH /events/:id slug handling", () => {
  beforeEach(() => {
    vi.mocked(getEventById).mockResolvedValue(storedEvent() as never);
    vi.mocked(updateEvent).mockImplementation(async (_db, _id, input) => storedEvent({ title: (input as { title?: string }).title }) as never);
  });

  it("refreshes the slug from the title after a save, judged on the event before the save", async () => {
    vi.mocked(refreshAutoSlug).mockResolvedValueOnce("danse-libre-fribourg");
    const app = await buildApp();
    const res = await app.inject({ method: "PATCH", url: `/events/${EVENT_ID}`, payload: { title: "Danse libre" } });
    expect(res.statusCode).toBe(200);
    expect(refreshAutoSlug).toHaveBeenCalledWith(expect.anything(), EVENT_ID, expect.objectContaining({ status: "draft", published_at: null }));
    expect(res.json().slug).toBe("danse-libre-fribourg");
    expect(setManualSlug).not.toHaveBeenCalled();
    await app.close();
  });

  it("sets a hand-typed slug for the owner and skips the automatic refresh", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "PATCH", url: `/events/${EVENT_ID}`, payload: { slug: "cours-danse-4-fevrier" } });
    expect(res.statusCode).toBe(200);
    expect(setManualSlug).toHaveBeenCalledWith(expect.anything(), EVENT_ID, "cours-danse-4-fevrier", expect.objectContaining({ status: "draft" }));
    expect(refreshAutoSlug).not.toHaveBeenCalled();
    expect(res.json()).toMatchObject({ slug: "cours-danse-4-fevrier", slugIsManual: true });
    expect(res.json()).not.toHaveProperty("slug_is_manual");
    await app.close();
  });

  it("refuses a slug edit from an editor who is not the owner, before writing anything", async () => {
    vi.mocked(isEventOwner).mockResolvedValueOnce(false);
    const app = await buildApp();
    const res = await app.inject({ method: "PATCH", url: `/events/${EVENT_ID}`, payload: { slug: "cours-danse" } });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "slug_edit_forbidden" });
    expect(updateEvent).not.toHaveBeenCalled();
    await app.close();
  });

  it("lets an admin edit any event's slug", async () => {
    const app = await buildApp({ sub: "admin-1", roles: ["admin"], isAdmin: true, isEditor: true });
    const res = await app.inject({ method: "PATCH", url: `/events/${EVENT_ID}`, payload: { slug: "cours-danse" } });
    expect(res.statusCode).toBe(200);
    expect(isEventOwner).not.toHaveBeenCalled();
    expect(setManualSlug).toHaveBeenCalled();
    await app.close();
  });

  it("answers 409 for a slug another event has, without writing anything", async () => {
    vi.mocked(checkManualSlug).mockResolvedValueOnce({ ok: false, error: "taken" });
    const app = await buildApp();
    const res = await app.inject({ method: "PATCH", url: `/events/${EVENT_ID}`, payload: { slug: "someone-elses-slug", title: "X" } });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "slug_taken" });
    expect(updateEvent).not.toHaveBeenCalled();
    await app.close();
  });

  it("answers 400 for a badly formed or reserved slug", async () => {
    vi.mocked(checkManualSlug).mockResolvedValueOnce({ ok: false, error: "invalid" });
    const app = await buildApp();
    let res = await app.inject({ method: "PATCH", url: `/events/${EVENT_ID}`, payload: { slug: "Bad Slug" } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "slug_invalid" });

    vi.mocked(checkManualSlug).mockResolvedValueOnce({ ok: false, error: "reserved" });
    res = await app.inject({ method: "PATCH", url: `/events/${EVENT_ID}`, payload: { slug: "series" } });
    expect(res.json()).toEqual({ error: "slug_reserved" });
    await app.close();
  });

  it("treats the current slug sent back unchanged as no edit", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "PATCH", url: `/events/${EVENT_ID}`, payload: { slug: "danse-consciente-fribourg" } });
    expect(res.statusCode).toBe(200);
    expect(checkManualSlug).not.toHaveBeenCalled();
    expect(setManualSlug).not.toHaveBeenCalled();
    expect(refreshAutoSlug).toHaveBeenCalled();
    await app.close();
  });
});

describe("POST /events with a hand-set slug", () => {
  beforeEach(() => {
    vi.mocked(createEvent).mockResolvedValue(storedEvent({ slug: "my-link", slug_is_manual: true }) as never);
  });

  it("checks the slug before creating", async () => {
    vi.mocked(checkManualSlug).mockResolvedValueOnce({ ok: false, error: "taken" });
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/events", payload: createPayload({ slug: "taken-link" }) });
    expect(res.statusCode).toBe(409);
    expect(createEvent).not.toHaveBeenCalled();
    await app.close();
  });

  it("passes a free slug through to createEvent", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/events", payload: createPayload({ slug: "my-link" }) });
    expect(res.statusCode).toBe(201);
    expect(vi.mocked(createEvent).mock.calls[0]![2]).toMatchObject({ slug: "my-link" });
    expect(res.json()).toMatchObject({ slug: "my-link", slugIsManual: true });
    await app.close();
  });
});

describe("POST /events/slug-preview", () => {
  it("computes the automatic slug for a new event from the form's fields", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/events/slug-preview",
      payload: { title: "Danse libre", scheduleKind: "single", singleStartAt: "2027-02-04T23:30:00.000Z", eventTimezone: "Europe/Zurich" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ slug: "auto-slug", mode: "auto", canEdit: true, everPublished: false });
    // The start date is the event's local date (23:30 UTC is already the 5th in Zurich).
    expect(computeAutoSlug).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ startDate: "2027-02-05" }), null);
    await app.close();
  });

  it("shows a published event's slug as frozen", async () => {
    vi.mocked(getStoredSlugState).mockResolvedValueOnce({
      ...storedEvent({ status: "published", published_at: new Date() }),
      slug_is_manual: false,
      attendance_mode: "in_person",
      event_timezone: "Europe/Zurich",
      start_at: null,
      city: null,
      organizer_id: null,
      created_by_user_id: null,
    } as never);
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/events/slug-preview", payload: { eventId: EVENT_ID, title: "New name" } });
    expect(res.json()).toEqual({ slug: "danse-consciente-fribourg", mode: "frozen", canEdit: true, everPublished: true });
    expect(computeAutoSlug).not.toHaveBeenCalled();
    await app.close();
  });

  it("reports a typed slug that is taken", async () => {
    vi.mocked(checkManualSlug).mockResolvedValueOnce({ ok: false, error: "taken" });
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/events/slug-preview", payload: { title: "x", slug: "taken-link" } });
    expect(res.json()).toMatchObject({ slug: "taken-link", mode: "manual", error: "taken" });
    await app.close();
  });
});
