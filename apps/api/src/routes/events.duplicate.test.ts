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
vi.mock("../db/cityRepo", () => ({ getCityPagePath: vi.fn().mockResolvedValue(null) }));
vi.mock("../db/seriesHubRepo", () => ({ getCurrentHubSlug: vi.fn().mockResolvedValue(null) }));
vi.mock("../db/locationRepo", () => ({
  createLocation: vi.fn(),
  getEventDefaultLocation: vi.fn(),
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
}));
vi.mock("../middleware/ownership", () => ({
  resolveUserId: vi.fn().mockResolvedValue("00000000-0000-0000-0000-000000000001"),
  requireEventAccess: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../services/activityLogger", () => ({ recordActivity: vi.fn() }));

import { createEvent, getEventById } from "../db/eventRepo";
import { createLocation, getEventDefaultLocation, setEventDefaultLocation } from "../db/locationRepo";
import { isServiceAccount } from "../db/userRepo";
import { requireEventAccess } from "../middleware/ownership";
import { recordActivity } from "../services/activityLogger";
import eventRoutes from "./events";

const SOURCE_ID = "00000000-0000-0000-0000-0000000000aa";
const SOURCE_SERIES = "00000000-0000-0000-0000-0000000000bb";
const SOURCE_LOCATION = "00000000-0000-0000-0000-0000000000cc";
const OTHER_LOCATION = "00000000-0000-0000-0000-0000000000dd";
const CLONE_LOCATION = "00000000-0000-0000-0000-0000000000ee";

function manualSource(overrides: Record<string, unknown> = {}) {
  return {
    id: SOURCE_ID,
    slug: "sunday-dance",
    title: "Sunday Dance",
    external_source: null,
    external_id: null,
    is_imported: false,
    series_id: SOURCE_SERIES,
    ...overrides,
  };
}

function payload(overrides: Record<string, unknown> = {}) {
  return {
    title: "Sunday Dance",
    descriptionJson: { html: "<p>x</p>" },
    attendanceMode: "in_person",
    practiceCategoryId: "11111111-1111-1111-1111-111111111111",
    scheduleKind: "single",
    eventTimezone: "Europe/London",
    singleStartAt: "2027-01-10T18:00:00.000Z",
    singleEndAt: "2027-01-10T20:00:00.000Z",
    tags: [],
    languages: [],
    organizerRoles: [],
    locationId: SOURCE_LOCATION,
    duplicateOf: { sourceEventId: SOURCE_ID, joinSeries: true },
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

function createdInput() {
  return vi.mocked(createEvent).mock.calls[0]![2] as Record<string, unknown>;
}

describe("POST /events with duplicateOf", () => {
  beforeEach(() => {
    vi.mocked(createEvent).mockResolvedValue({ id: "00000000-0000-0000-0000-000000000099", slug: "sunday-dance-2", title: "Sunday Dance" } as never);
    vi.mocked(getEventById).mockResolvedValue(manualSource() as never);
    vi.mocked(getEventDefaultLocation).mockResolvedValue({
      id: SOURCE_LOCATION, label: "Studio", formatted_address: "1 Main St", country_code: "gb", city: "London", lat: 51.5, lng: -0.1,
    } as never);
    vi.mocked(createLocation).mockResolvedValue({ id: CLONE_LOCATION } as never);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("refuses users who cannot edit the source, without creating anything", async () => {
    const forbidden = Object.assign(new Error("forbidden"), { statusCode: 403 });
    vi.mocked(requireEventAccess).mockRejectedValueOnce(forbidden);
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/events", payload: payload() });
    expect(res.statusCode).toBe(403);
    expect(createEvent).not.toHaveBeenCalled();
    expect(createLocation).not.toHaveBeenCalled();
    await app.close();
  });

  it("returns 404 for a missing source", async () => {
    vi.mocked(getEventById).mockResolvedValueOnce(null);
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/events", payload: payload() });
    expect(res.statusCode).toBe(404);
    expect(createEvent).not.toHaveBeenCalled();
    await app.close();
  });

  it("rejects service accounts", async () => {
    vi.mocked(isServiceAccount).mockResolvedValueOnce(true);
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/events", payload: payload() });
    expect(res.statusCode).toBe(400);
    expect(createEvent).not.toHaveBeenCalled();
    await app.close();
  });

  it("omitting joinSeries means unticked: the copy starts its own series", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/events", payload: payload({ duplicateOf: { sourceEventId: SOURCE_ID } }) });
    expect(res.statusCode).toBe(201);
    expect(createdInput().seriesId).toBeUndefined();
    expect(recordActivity).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({
      metadata: expect.objectContaining({ joinedSeries: false }),
    }));
    await app.close();
  });

  it("joins the source series for a manual source when ticked", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/events", payload: payload() });
    expect(res.statusCode).toBe(201);
    expect(createdInput().seriesId).toBe(SOURCE_SERIES);
    expect(createdInput()).not.toHaveProperty("duplicateOf");
    await app.close();
  });

  it("starts a new series when left unticked", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/events", payload: payload({ duplicateOf: { sourceEventId: SOURCE_ID, joinSeries: false } }) });
    expect(createdInput().seriesId).toBeUndefined();
    await app.close();
  });

  it("never carries import linkage or the importer series, even if the client sends it", async () => {
    vi.mocked(getEventById).mockResolvedValue(manualSource({
      external_source: "dr-importer:feed", external_id: "42:20260301T180000Z", is_imported: true,
    }) as never);
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/events",
      payload: payload({
        seriesId: SOURCE_SERIES,
        externalSource: "dr-importer:feed",
        externalId: "42:20270110T180000Z",
        isImported: true,
        importSource: "feed",
      }),
    });
    expect(res.statusCode).toBe(201);
    const input = createdInput();
    expect(input.seriesId).toBeUndefined();
    expect(input.externalSource).toBeUndefined();
    expect(input.externalId).toBeUndefined();
    expect(input.isImported).toBeUndefined();
    expect(input.importSource).toBeUndefined();
    await app.close();
  });

  it("clones the source venue so the copy never shares the row", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/events", payload: payload() });
    expect(createLocation).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      label: "Studio", formattedAddress: "1 Main St", city: "London", lat: 51.5, lng: -0.1,
    }));
    expect(createdInput().locationId).toBe(CLONE_LOCATION);
    expect(setEventDefaultLocation).toHaveBeenCalledWith(expect.anything(), "00000000-0000-0000-0000-000000000099", CLONE_LOCATION);
    await app.close();
  });

  it("uses a newly picked venue as is", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/events", payload: payload({ locationId: OTHER_LOCATION }) });
    expect(createLocation).not.toHaveBeenCalled();
    expect(createdInput().locationId).toBe(OTHER_LOCATION);
    await app.close();
  });

  it("logs event.duplicate referencing the source", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/events", payload: payload() });
    expect(recordActivity).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({
      action: "event.duplicate",
      targetId: "00000000-0000-0000-0000-000000000099",
      metadata: { sourceEventId: SOURCE_ID, sourceSlug: "sunday-dance", sourceTitle: "Sunday Dance", joinedSeries: true },
    }));
    await app.close();
  });

  it("admins (All Events) may duplicate any event without the ownership check", async () => {
    const app = await buildApp({ sub: "admin-1", roles: ["admin"], isAdmin: true, isEditor: true });
    const res = await app.inject({ method: "POST", url: "/events", payload: payload() });
    expect(res.statusCode).toBe(201);
    expect(requireEventAccess).not.toHaveBeenCalled();
    await app.close();
  });

  it("duplicates a recurring event: pattern kept, new first date, own series when opted out", async () => {
    vi.mocked(getEventById).mockResolvedValue(manualSource({ schedule_kind: "recurring" }) as never);
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/events",
      payload: payload({
        scheduleKind: "recurring",
        singleStartAt: undefined,
        singleEndAt: undefined,
        rrule: "FREQ=WEEKLY;BYDAY=TH",
        rruleDtstartLocal: "2027-01-14T19:00",
        durationMinutes: 120,
        duplicateOf: { sourceEventId: SOURCE_ID, joinSeries: false },
      }),
    });
    expect(res.statusCode).toBe(201);
    const input = createdInput();
    expect(input).toMatchObject({
      scheduleKind: "recurring",
      rrule: "FREQ=WEEKLY;BYDAY=TH",
      rruleDtstartLocal: "2027-01-14T19:00",
      durationMinutes: 120,
    });
    expect(input.seriesId).toBeUndefined();
    expect(recordActivity).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({
      metadata: expect.objectContaining({ joinedSeries: false }),
    }));
    await app.close();
  });

  it("a recurring duplicate without a new first date is rejected", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/events",
      payload: payload({
        scheduleKind: "recurring",
        singleStartAt: undefined,
        singleEndAt: undefined,
        rrule: "FREQ=WEEKLY;BYDAY=TH",
        rruleDtstartLocal: undefined,
        durationMinutes: 120,
      }),
    });
    expect(res.statusCode).toBe(400);
    expect(createEvent).not.toHaveBeenCalled();
    await app.close();
  });

  it("a duplicate of an imported event is logged as not joining the series even when joinSeries is sent", async () => {
    vi.mocked(getEventById).mockResolvedValue(manualSource({ is_imported: true, external_source: "dr-importer:feed", external_id: "1:x" }) as never);
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/events", payload: payload() });
    expect(recordActivity).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({
      action: "event.duplicate",
      metadata: expect.objectContaining({ joinedSeries: false }),
    }));
    await app.close();
  });

  it("plain creates still log event.create", async () => {
    const app = await buildApp();
    const { duplicateOf: _d, ...plain } = payload();
    await app.inject({ method: "POST", url: "/events", payload: plain });
    expect(createLocation).not.toHaveBeenCalled();
    expect(recordActivity).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ action: "event.create" }));
    await app.close();
  });
});
