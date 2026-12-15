import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { SafetyWorker } from "../src/modules/notifications/safety.worker.js";
import { PushFailure, type PushGateway } from "../src/modules/notifications/push.gateway.js";
import { testDatabase } from "./support/test-database.js";

describe("persisted artisan safety API", () => {
  let database: Awaited<ReturnType<typeof testDatabase>>;
  let app: ReturnType<typeof createApp>;
  let clock = new Date("2030-01-01T10:00:00Z");
  const now = () => clock;
  let artisan = "",
    recipient = "",
    stranger = "",
    refresh = "",
    recipientRefresh = "";
  let contactId = "",
    visitId = "",
    alertId = "";
  const password = "A long test password 123!";
  const visit = () => ({
    clientName: "Synthetic client",
    clientPhone: "",
    destination: "12 Example Road",
    work: "Electrical repair",
    appointment: "2030-01-01T10:30:00.000Z",
    expectedReturn: "2030-01-01T14:00:00.000Z",
    intervalMinutes: 15,
    contactIds: [contactId],
  });
  beforeAll(async () => {
    database = await testDatabase();
    app = createApp({
      db: database.db,
      checkDatabase: async () => {
        await database.db.$queryRaw`SELECT 1`;
      },
      isShuttingDown: () => false,
      now,
    });
  }, 120000);
  afterAll(async () => {
    if (database) await database.close();
  });
  const api = (method: "get" | "post" | "patch" | "delete", path: string, bearer: string) => {
    const agent = request(app);
    return agent[method]("/api/v1" + path).set("Authorization", "Bearer " + bearer);
  };

  it("registers accounts, returns the mobile token contract and stores only hashed credentials", async () => {
    const register = async (index: number) => {
      const response = await request(app)
        .post("/api/v1/auth/register")
        .send({
          name: index === 1 ? "Artisan" : "Contact " + index,
          email: "user" + index + "@example.invalid",
          phone: "+23320123456" + index,
          trade: "Electrician",
          password,
        });
      expect(response.status).toBe(200);
      expect(response.body.access_token).toBeTypeOf("string");
      return response.body as { access_token: string; refresh_token: string };
    };
    const a = await register(1);
    artisan = a.access_token;
    refresh = a.refresh_token;
    const r = await register(2);
    recipient = r.access_token;
    recipientRefresh = r.refresh_token;
    stranger = (await register(3)).access_token;
    const user = await database.db.user.findUniqueOrThrow({
      where: { email: "user1@example.invalid" },
    });
    expect(user.passwordHash).not.toContain(password);
    expect(await database.db.session.findFirst({ where: { accessHash: artisan } })).toBeNull();
  });
  it("denies unauthenticated access, verifies login and updates a persistent profile", async () => {
    expect((await request(app).get("/api/v1/visits")).status).toBe(401);
    const bad = await request(app)
      .post("/api/v1/auth/login")
      .send({ identifier: "user1@example.invalid", password: "wrong" });
    expect(bad.status).toBe(401);
    expect(
      (
        await request(app)
          .post("/api/v1/auth/login")
          .send({ identifier: "user1@example.invalid", password })
      ).status,
    ).toBe(200);
    const updated = await api("patch", "/me", artisan).send({
      name: "Artisan Updated",
      phone: "+233201234561",
      trade: "Technician",
    });
    expect(updated.status).toBe(200);
    expect((await api("get", "/me", artisan)).body.name).toBe("Artisan Updated");
  });
  it("rotates refresh tokens once and invalidates the previous access token", async () => {
    const response = await request(app)
      .post("/api/v1/auth/token/refresh")
      .send({ refresh_token: refresh });
    expect(response.status).toBe(200);
    expect((await api("get", "/me", artisan)).status).toBe(401);
    expect(
      (await request(app).post("/api/v1/auth/token/refresh").send({ refresh_token: refresh }))
        .status,
    ).toBe(401);
    artisan = response.body.access_token;
    refresh = response.body.refresh_token;
  });
  it("requires secret invitation acceptance and enforces separate recipient consent", async () => {
    const contact = await api("post", "/contacts", artisan).send({
      name: "Trusted contact",
      phone: "+233201234562",
      relationship: "Colleague",
      receiveAlerts: true,
      shareLocation: true,
    });
    expect(contact.status).toBe(200);
    contactId = contact.body.id;
    expect(
      (
        await api("post", "/invitations/accept", recipient).send({
          invitation: "x".repeat(43),
          consentAlerts: true,
          consentLocation: true,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await api("post", "/invitations/accept", recipient).send({
          invitation: contact.body.invitation,
          consentAlerts: true,
          consentLocation: false,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await api("post", "/invitations/accept", stranger).send({
          invitation: contact.body.invitation,
          consentAlerts: true,
          consentLocation: true,
        })
      ).status,
    ).toBe(400);
  });
  it("persists visit details and rejects another artisan’s contact or visit", async () => {
    expect((await api("post", "/visits", stranger).send(visit())).status).toBe(400);
    const created = await api("post", "/visits", artisan).send(visit());
    expect(created.status).toBe(200);
    visitId = created.body.id;
    expect((await api("get", "/visits/" + visitId, stranger)).status).toBe(404);
    expect(
      (await api("patch", "/visits/" + visitId, artisan).send({ ...visit(), work: "Updated work" }))
        .status,
    ).toBe(200);
    expect((await api("get", "/visits/" + visitId, artisan)).body.work).toBe("Updated work");
  });
  it("enforces one active visit in PostgreSQL and accepts locations only after explicit sharing enablement", async () => {
    expect((await api("post", "/visits/" + visitId + "/start", artisan)).status).toBe(200);
    const second = await api("post", "/visits", artisan).send(visit());
    expect((await api("post", "/visits/" + second.body.id + "/start", artisan)).status).toBe(409);
    const point = { latitude: 5.6, longitude: -0.2, accuracy: 8, recordedAt: clock.toISOString() };
    expect(
      (await api("post", "/visits/" + visitId + "/locations", artisan).send(point)).status,
    ).toBe(409);
    await api("patch", "/visits/" + visitId + "/location-sharing", artisan).send({ enabled: true });
    expect(
      (
        await api("post", "/visits/" + visitId + "/locations", artisan).send({
          ...point,
          latitude: 91,
        })
      ).status,
    ).toBe(400);
    expect(
      (await api("post", "/visits/" + visitId + "/locations", artisan).send(point)).status,
    ).toBe(200);
    expect((await api("get", "/visits/" + visitId + "/location", recipient)).status).toBe(404);
    expect((await api("get", "/shared", recipient)).body.visits).toHaveLength(0);
    await api("patch", "/shared/contacts/" + contactId + "/consent", recipient).send({
      consentAlerts: true,
      consentLocation: true,
    });
    const location = await api("get", "/visits/" + visitId + "/location", recipient);
    expect(location.status).toBe(200);
    expect(location.body.latitude).toBe(5.6);
    expect((await api("get", "/visits/" + visitId + "/location", stranger)).status).toBe(404);
  });
  it("records an SOS with real identity, event time and latest location, and deduplicates retries", async () => {
    const send = () =>
      api("post", "/alerts/sos", artisan).set("Idempotency-Key", "audit-sos-unique-0001").send({});
    const first = await send(),
      second = await send();
    expect(first.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
    alertId = first.body.id;
    expect(first.body.artisan).toBe("Artisan Updated");
    expect(first.body.time).toBe(+clock);
    expect(first.body.location.latitude).toBe(5.6);
    expect(first.body.delivery).toBe("pending");
    expect(first.body.deliveries).toHaveLength(1);
  });
  it("persists failed provider attempts, retries with a fresh worker, polls receipts and permits only recipient acknowledgement", async () => {
    await api("post", "/devices", recipient).send({ token: "ExponentPushToken[audit_device]" });
    let fail = true,
      calls = 0;
    const gateway: PushGateway = {
      send: async () => {
        calls++;
        if (fail) throw new PushFailure("PROVIDER_UNAVAILABLE");
        return "ticket-1";
      },
      receipt: async () => "provider_accepted",
    };
    await new SafetyWorker(database.db, gateway, now).deliveries();
    let stored = await database.db.delivery.findFirstOrThrow({ where: { alertId } });
    expect(stored.status).toBe("pending");
    expect(stored.attempts).toBe(1);
    fail = false;
    clock = new Date(+clock + 11000);
    await new SafetyWorker(database.db, gateway, now).deliveries();
    stored = await database.db.delivery.findFirstOrThrow({ where: { alertId } });
    expect(stored.status).toBe("ticketed");
    expect(calls).toBe(2);
    clock = new Date(+clock + 15 * 60000);
    await new SafetyWorker(database.db, gateway, now).deliveries();
    stored = await database.db.delivery.findFirstOrThrow({ where: { alertId } });
    expect(stored.status).toBe("provider_accepted");
    expect(
      (await api("post", "/shared/deliveries/" + stored.id + "/acknowledge", stranger)).status,
    ).toBe(404);
    expect(
      (await api("post", "/shared/deliveries/" + stored.id + "/acknowledge", recipient)).status,
    ).toBe(200);
    expect((await api("get", "/alerts", artisan)).body[0].delivery).toBe("acknowledged");
  });
  it("recovers overdue deadlines without app timers and suppresses duplicate/stale notifications after a check-in", async () => {
    clock = new Date("2030-01-01T11:00:00Z");
    artisan = (
      await request(app)
        .post("/api/v1/auth/login")
        .send({ identifier: "user1@example.invalid", password })
    ).body.access_token;
    recipient = (
      await request(app)
        .post("/api/v1/auth/login")
        .send({ identifier: "user2@example.invalid", password })
    ).body.access_token;
    stranger = (
      await request(app)
        .post("/api/v1/auth/login")
        .send({ identifier: "user3@example.invalid", password })
    ).body.access_token;
    // Re-issue tokens: the 30-min access window expired while the clock advanced.
    // Refresh tokens are valid for 30 days so this correctly exercises token rotation.
    const ra = await request(app)
      .post("/api/v1/auth/token/refresh")
      .send({ refresh_token: refresh });
    expect(ra.status).toBe(200);
    artisan = ra.body.access_token;
    refresh = ra.body.refresh_token;
    const rr = await request(app)
      .post("/api/v1/auth/token/refresh")
      .send({ refresh_token: recipientRefresh });
    expect(rr.status).toBe(200);
    recipient = rr.body.access_token;
    recipientRefresh = rr.body.refresh_token;
    const worker = new SafetyWorker(database.db, null, now);
    await worker.deadlines();
    await new SafetyWorker(database.db, null, now).deadlines();
    expect(await database.db.alert.count({ where: { visitId, kind: "missed_checkin" } })).toBe(1);
    expect((await api("post", "/visits/" + visitId + "/check-in", artisan)).status).toBe(200);
    let calls = 0;
    await new SafetyWorker(
      database.db,
      {
        send: async () => {
          calls++;
          return "unused";
        },
        receipt: async () => "provider_accepted",
      },
      now,
    ).deliveries();
    expect(calls).toBe(0);
    expect(
      (await database.db.delivery.findMany({ where: { alert: { kind: "missed_checkin" } } })).every(
        (d) => d.status === "skipped",
      ),
    ).toBe(true);
  });
  it("revokes access immediately and stops location collection on completion/cancellation", async () => {
    await api("patch", "/contacts/" + contactId, artisan).send({
      shareLocation: false,
      receiveAlerts: false,
    });
    expect((await api("get", "/visits/" + visitId + "/location", recipient)).status).toBe(404);
    expect((await api("get", "/shared", recipient)).body.alerts).toHaveLength(0);
    expect((await api("post", "/visits/" + visitId + "/complete", artisan)).status).toBe(200);
    expect(
      (
        await api("post", "/visits/" + visitId + "/locations", artisan).send({
          latitude: 5,
          longitude: 0,
          accuracy: 1,
          recordedAt: clock.toISOString(),
        })
      ).status,
    ).toBe(409);
    const planned = await api("post", "/visits", artisan).send(visit());
    expect((await api("post", "/visits/" + planned.body.id + "/cancel", artisan)).body.status).toBe(
      "cancelled",
    );
    expect((await api("post", "/visits/" + planned.body.id + "/start", artisan)).status).toBe(409);
  });
  it("supports artisan job handoff listings with private contact reveal on claim", async () => {
    const created = await api("post", "/jobs", artisan).send({
      title: "Emergency panel rewiring",
      trade: "Electrician",
      location: "East Legon, Accra",
      clientName: "Mr. Osei",
      clientPhone: "+233249998877",
      description: "Double-booked this morning; needs DB board inspection and breaker swap.",
      budget: "GHS 450",
      scheduledFor: "2030-01-02T09:00:00.000Z",
    });
    expect(created.status).toBe(200);
    expect(created.body.status).toBe("open");
    expect(created.body.clientPhone).toBe("+233249998877");
    const jobId = created.body.id as string;

    // Self-claim is blocked
    expect((await api("post", "/jobs/" + jobId + "/claim", artisan)).status).toBe(400);

    // Other artisans see the open listing, but private client contact stays redacted
    const board = await api("get", "/jobs", recipient);
    expect(board.status).toBe(200);
    const openView = (board.body as Array<Record<string, unknown>>).find((j) => j.id === jobId);
    expect(openView).toBeTruthy();
    expect(openView?.clientPhone).toBe("");
    expect(openView?.clientName).toBe("");

    // Instant claim reveals client details and blocks competing claimers
    const claimed = await api("post", "/jobs/" + jobId + "/claim", recipient);
    expect(claimed.status).toBe(200);
    expect(claimed.body.status).toBe("claimed");
    expect(claimed.body.clientName).toBe("Mr. Osei");
    expect(claimed.body.clientPhone).toBe("+233249998877");
    expect(claimed.body.viewerRole).toBe("claimer");

    expect((await api("post", "/jobs/" + jobId + "/claim", stranger)).status).toBe(409);

    // Reopen returns job to open board for someone else, then complete and cancel checks
    const reopened = await api("post", "/jobs/" + jobId + "/reopen", recipient);
    expect(reopened.status).toBe(200);
    expect(reopened.body.status).toBe("open");
    expect(reopened.body.claimedBy).toBeNull();

    const reclaimed = await api("post", "/jobs/" + jobId + "/claim", stranger);
    expect(reclaimed.status).toBe(200);
    const done = await api("post", "/jobs/" + jobId + "/complete", stranger);
    expect(done.status).toBe(200);
    expect(done.body.status).toBe("completed");
    expect((await api("post", "/jobs/" + jobId + "/cancel", artisan)).status).toBe(409);
  });
  it("serves data from a fresh application instance and revokes sessions and devices on logout", async () => {
    const restarted = createApp({
      db: database.db,
      checkDatabase: async () => {},
      isShuttingDown: () => false,
      now,
    });
    expect(
      (
        await request(restarted)
          .get("/api/v1/state")
          .set("Authorization", "Bearer " + artisan)
      ).body.visits.length,
    ).toBeGreaterThan(0);
    expect((await api("post", "/auth/logout", recipient)).status).toBe(200);
    expect((await api("get", "/me", recipient)).status).toBe(401);
    expect(await database.db.device.count()).toBe(0);
  });
});
