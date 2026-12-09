import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../db/adminRepo", () => ({
  listAdminEvents: vi.fn(),
  listAdminOrganizers: vi.fn(),
  getAdminEventById: vi.fn(),
  getAdminOrganizerById: vi.fn(),
}));
vi.mock("../db/locationRepo", () => ({ createLocation: vi.fn() }));
vi.mock("../db/organizerRepo", () => ({
  createOrganizer: vi.fn(),
  getOrganizerByExternalRef: vi.fn(),
  updateOrganizer: vi.fn(),
}));
vi.mock("../db/eventRepo", () => ({ getEventById: vi.fn(), setEventOrganizersByRoleKey: vi.fn() }));
vi.mock("../db/manageRepo", () => ({ listManagedEvents: vi.fn(), listManagedOrganizers: vi.fn() }));
vi.mock("../middleware/ownership", () => ({
  resolveUserId: vi.fn().mockResolvedValue("00000000-0000-0000-0000-000000000001"),
  requireEventAccess: vi.fn().mockResolvedValue(undefined),
  requireOrganizerAccess: vi.fn().mockResolvedValue(undefined),
}));

import { getAdminEventById } from "../db/adminRepo";
import { requireEventAccess } from "../middleware/ownership";
import adminContentRoutes from "./adminContent";

const ID = "00000000-0000-0000-0000-0000000000aa";

async function buildApp(isAdmin = false) {
  const app = Fastify();
  app.decorate("db", {} as never);
  app.decorate("authenticate", async () => {});
  app.decorate("requireEditor", async (request) => {
    request.auth = { sub: "u", roles: [isAdmin ? "admin" : "editor"], isAdmin, isEditor: true };
  });
  app.decorate("requireAdmin", async () => {});
  await app.register(adminContentRoutes);
  return app;
}

describe("GET /admin/events/:id/duplicate", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("403s when the user cannot edit the source", async () => {
    vi.mocked(requireEventAccess).mockRejectedValueOnce(Object.assign(new Error("forbidden"), { statusCode: 403 }));
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/admin/events/${ID}/duplicate` });
    expect(res.statusCode).toBe(403);
    expect(getAdminEventById).not.toHaveBeenCalled();
    await app.close();
  });

  it("404s for a missing source", async () => {
    vi.mocked(getAdminEventById).mockResolvedValueOnce(null);
    const app = await buildApp(true);
    const res = await app.inject({ method: "GET", url: `/admin/events/${ID}/duplicate` });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("returns a sanitized template of an imported event", async () => {
    vi.mocked(getAdminEventById).mockResolvedValueOnce({
      id: ID,
      slug: "imported-class",
      title: "Imported Class",
      description_json: { html: "<p>x</p>", importMeta: { upstream_url: "https://x" } },
      external_source: "dr-importer:feed",
      external_id: "1:20260101T000000Z",
      externalSource: "dr-importer:feed",
      externalId: "1:20260101T000000Z",
      is_imported: true,
      import_source: "feed",
      seriesId: "00000000-0000-0000-0000-0000000000bb",
      status: "published",
      schedule_kind: "single",
      rrule: null,
    } as never);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/admin/events/${ID}/duplicate` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      id: "",
      slug: "",
      title: "Imported Class",
      status: "draft",
      external_source: null,
      external_id: null,
      is_imported: false,
      seriesId: "",
      description_json: { html: "<p>x</p>" },
      duplicate: { sourceEventId: ID, canJoinSeries: false },
    });
    expect(body.description_json.importMeta).toBeUndefined();
    await app.close();
  });
});
