import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

vi.mock("../db/hostMergeRepo", () => ({ getHostSlugRedirect: vi.fn() }));

import { getHostSlugRedirect } from "../db/hostMergeRepo";
import organizerRoutes from "./organizers";

async function buildApp() {
  const app = Fastify();
  app.decorate("db", { query: vi.fn().mockResolvedValue({ rows: [] }) } as never);
  app.decorate("authenticate", async () => {});
  app.decorate("requireEditor", async () => {});
  app.decorate("requireAdmin", async () => {});
  app.decorate("meiliService", {} as never);
  await app.register(organizerRoutes);
  return app;
}

describe("GET /organizers/:slug/redirect", () => {
  it("returns the surviving host's slug for a merged host", async () => {
    vi.mocked(getHostSlugRedirect).mockResolvedValueOnce("alex-svoboda");
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/organizers/alex-svoboda-in-petrovac/redirect" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ slug: "alex-svoboda" });
    expect(getHostSlugRedirect).toHaveBeenCalledWith(expect.anything(), "alex-svoboda-in-petrovac");
  });

  it("404s for a removed host or any slug without a redirect", async () => {
    vi.mocked(getHostSlugRedirect).mockResolvedValueOnce(null);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/organizers/montenegro/redirect" });
    expect(res.statusCode).toBe(404);
  });
});
