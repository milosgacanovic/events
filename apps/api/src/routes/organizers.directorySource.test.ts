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
  deleteOrganizer: vi.fn(),
  getOrganizerById: vi.fn().mockResolvedValue(null),
  getOrganizerBySlug: vi.fn(),
  getOrganizerByExternalRef: vi.fn(),
  getOrganizerIdentityBySlug: vi.fn(),
  isOrganizerIndexable: vi.fn(),
  listIndexableHostsForSitemap: vi.fn(),
  listOrganizerPastOccurrences: vi.fn(),
  markOrganizerDetached: vi.fn(),
  searchOrganizers: vi.fn(),
  updateOrganizer: vi.fn(),
}));
vi.mock("../db/seriesHubRepo", () => ({ listHubsForOrganizer: vi.fn() }));
vi.mock("../db/eventRepo", () => ({ getEventById: vi.fn(), setEventOrganizersByRoleKey: vi.fn() }));
vi.mock("../db/manageRepo", () => ({
  canUserEditOrganizer: vi.fn(),
  listManagedEvents: vi.fn(),
  listManagedOrganizers: vi.fn(),
}));
vi.mock("../db/userRepo", () => ({ isServiceAccount: vi.fn().mockResolvedValue(false) }));
vi.mock("../middleware/ownership", () => ({
  resolveUserId: vi.fn().mockResolvedValue("00000000-0000-0000-0000-000000000001"),
  requireEventAccess: vi.fn(),
  requireOrganizerAccess: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../services/activityLogger", () => ({ recordActivity: vi.fn() }));
vi.mock("../services/searchCache", () => ({
  clearSearchCache: vi.fn(),
  debouncedClearSearchCache: vi.fn(),
  getSearchCache: vi.fn(),
  setSearchCache: vi.fn(),
}));
vi.mock("../services/eventLifecycleService", () => ({ syncSeriesForEvent: vi.fn() }));

import { getOrganizerByExternalRef, updateOrganizer } from "../db/organizerRepo";
import adminContentRoutes from "./adminContent";
import organizerRoutes from "./organizers";

const HOST_ID = "5bb8e298-e7ed-4e96-b788-058babb3f1a8";

async function buildApp(role: "admin" | "editor") {
  const app = Fastify();
  app.decorate("db", { query: vi.fn().mockResolvedValue({ rows: [] }) } as never);
  app.decorate("authenticate", async () => {});
  app.decorate("requireEditor", async (request) => {
    request.auth = { sub: role, roles: [role], isAdmin: role === "admin", isEditor: true };
  });
  app.decorate("requireAdmin", async () => {});
  await app.register(organizerRoutes);
  await app.register(adminContentRoutes);
  return app;
}

describe("isDirectorySource is admin-only and importer-proof", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("importer upsert of the flagged host never passes the flag, even if sent", async () => {
    vi.mocked(getOrganizerByExternalRef).mockResolvedValue({
      id: HOST_ID,
      slug: "ecstatic-dance",
      name: "Ecstatic Dance",
      detached_from_import: false,
      is_directory_source: true,
    } as never);
    vi.mocked(updateOrganizer).mockResolvedValue({ id: HOST_ID, slug: "ecstatic-dance" } as never);
    const app = await buildApp("editor");

    const res = await app.inject({
      method: "POST",
      url: "/admin/organizers/upsert-external",
      payload: {
        externalSource: "dr-importer:ecstaticdance",
        externalId: "8963a662957c07c03a93d04bc8aff5d2cc4a8283",
        name: "Ecstatic Dance",
        isDirectorySource: false,
      },
    });

    expect(res.statusCode).toBe(200);
    expect(updateOrganizer).toHaveBeenCalledTimes(1);
    const input = vi.mocked(updateOrganizer).mock.calls[0][2] as Record<string, unknown>;
    expect(input).not.toHaveProperty("isDirectorySource");
    await app.close();
  });

  it("an editor cannot set the flag (403, nothing written)", async () => {
    const app = await buildApp("editor");
    const res = await app.inject({
      method: "PATCH",
      url: `/organizers/${HOST_ID}`,
      payload: { isDirectorySource: false },
    });
    expect(res.statusCode).toBe(403);
    expect(updateOrganizer).not.toHaveBeenCalled();

    const create = await app.inject({
      method: "POST",
      url: "/organizers",
      payload: { name: "Some directory", isDirectorySource: true },
    });
    expect(create.statusCode).toBe(403);
    await app.close();
  });

  it("an editor saving without the flag is unaffected", async () => {
    vi.mocked(updateOrganizer).mockResolvedValue({ id: HOST_ID, slug: "x", name: "X" } as never);
    const app = await buildApp("editor");
    const res = await app.inject({ method: "PATCH", url: `/organizers/${HOST_ID}`, payload: { name: "X" } });
    expect(res.statusCode).toBe(200);
    expect(vi.mocked(updateOrganizer).mock.calls[0][2]).not.toHaveProperty("isDirectorySource");
    await app.close();
  });

  it("an admin can set and clear the flag", async () => {
    vi.mocked(updateOrganizer).mockResolvedValue({ id: HOST_ID, slug: "ecstatic-dance", name: "Ecstatic Dance" } as never);
    const app = await buildApp("admin");
    for (const value of [true, false]) {
      const res = await app.inject({
        method: "PATCH",
        url: `/organizers/${HOST_ID}`,
        payload: { isDirectorySource: value },
      });
      expect(res.statusCode).toBe(200);
      expect(vi.mocked(updateOrganizer).mock.lastCall?.[2]).toMatchObject({ isDirectorySource: value });
    }
    await app.close();
  });
});
