import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../db/adminRepo", () => ({
  listAdminEvents: vi.fn(),
  listAdminOrganizers: vi.fn(),
  getAdminEventById: vi.fn(),
  getAdminOrganizerById: vi.fn(),
}));
vi.mock("../db/locationRepo", () => ({ createLocation: vi.fn().mockResolvedValue({ id: "loc" }) }));
vi.mock("../db/organizerRepo", () => ({
  createOrganizer: vi.fn(),
  getOrganizerByExternalRef: vi.fn(),
  updateOrganizer: vi.fn(),
}));
vi.mock("../db/eventRepo", () => ({ getEventById: vi.fn(), setEventOrganizersByRoleKey: vi.fn() }));
vi.mock("../db/manageRepo", () => ({ listManagedEvents: vi.fn(), listManagedOrganizers: vi.fn() }));
vi.mock("../middleware/ownership", () => ({
  resolveUserId: vi.fn(),
  requireEventAccess: vi.fn(),
  requireOrganizerAccess: vi.fn(),
}));

import { createLocation } from "../db/locationRepo";
import adminContentRoutes from "./adminContent";

describe("POST /admin/locations stores plain text decoded", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("decodes the entity-encoded UHURU venue the importer once sent", async () => {
    const app = Fastify();
    app.decorate("db", {} as never);
    app.decorate("authenticate", async () => {});
    app.decorate("requireEditor", async (request) => {
      request.auth = { sub: "importer", roles: ["editor"], isAdmin: false, isEditor: true };
    });
    app.decorate("requireAdmin", async () => {});
    await app.register(adminContentRoutes);

    const res = await app.inject({
      method: "POST",
      url: "/admin/locations",
      payload: {
        label: "UHURU - Festival f&uuml;r Musik &amp; Tanz",
        formattedAddress: "UHURU - Festival für Musik &amp;amp; Tanz, Weissenstein / Solothurn, Switzerland",
        city: "Solothurn",
        countryCode: "CH",
        lat: 47.25,
        lng: 7.5,
      },
    });

    expect(res.statusCode).toBe(201);
    expect(createLocation).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      label: "UHURU - Festival für Musik & Tanz",
      formattedAddress: "UHURU - Festival für Musik & Tanz, Weissenstein / Solothurn, Switzerland",
      city: "Solothurn",
    }));
    await app.close();
  });
});
