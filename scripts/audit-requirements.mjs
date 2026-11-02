import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// This audit never loads production database credentials or sends a real notification.
process.env.NODE_ENV = "test";
process.env.LOG_LEVEL = "silent";
process.env.DATABASE_URL = "postgresql://unused:unused@127.0.0.1:1/never_connect";
const { createApp } = await import("../dist/app.js");
const { SafetyWorker } = await import("../dist/modules/notifications/safety.worker.js");
const { PushFailure } = await import("../dist/modules/notifications/push.gateway.js");
const { testDatabase } = await import("../tests/support/test-database.ts");
const mobileRoot = fileURLToPath(new URL("../../Concomp/src/", import.meta.url));
const mobileRequire = createRequire(new URL("../../Concomp/package.json", import.meta.url));
const ts = mobileRequire("typescript");
const database = await testDatabase();
let clock = new Date();
const now = () => clock;
const dependencies = {
  db: database.db,
  now,
  checkDatabase: async () => {
    await database.db.$queryRaw`SELECT 1`;
  },
  isShuttingDown: () => false,
};
const app = createApp(dependencies);
const server = app.listen(0, "127.0.0.1");
await new Promise((ready, reject) => {
  server.once("listening", ready);
  server.once("error", reject);
});
const base = "http://127.0.0.1:" + server.address().port + "/api";

function mobileClient() {
  const cache = new Map();
  let stored = null;
  function load(filename) {
    const path = resolve(filename);
    if (cache.has(path)) return cache.get(path).exports;
    const module = { exports: {} };
    cache.set(path, module);
    const require = (name) => {
      if (name === "@/config/env") return { env: { apiUrl: base, requestTimeoutMs: 10000 } };
      if (name === "@/shared/storage/token-storage")
        return {
          tokenStorage: {
            read: async () => stored,
            write: async (value) => {
              stored = value;
            },
            clear: async () => {
              stored = null;
            },
          },
        };
      if (name.startsWith("@/")) return load(resolve(mobileRoot, name.slice(2) + ".ts"));
      if (name.startsWith(".")) return load(resolve(dirname(path), name + ".ts"));
      return mobileRequire(name);
    };
    const code = ts.transpileModule(readFileSync(path, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    vm.runInNewContext(
      code,
      {
        module,
        exports: module.exports,
        require,
        fetch,
        AbortController,
        setTimeout,
        clearTimeout,
        Date,
        console,
      },
      { filename: path },
    );
    return module.exports;
  }
  return {
    auth: load(resolve(mobileRoot, "features/auth/api/auth-api.ts")),
    safety: load(resolve(mobileRoot, "features/safety/api/safety-api.ts")).safetyApi,
    session: load(resolve(mobileRoot, "features/auth/api/session.ts")),
    http: load(resolve(mobileRoot, "shared/api/http.ts")),
    stored: () => JSON.parse(stored),
  };
}
const results = [];
async function check(name, action) {
  await action();
  results.push(name);
  console.log("PASS " + name);
}
const artisan = mobileClient(),
  contact = mobileClient(),
  stranger = mobileClient();
const password = "Audit disposable password 123!";
let invitation, contactId, visitId, alertId;
const visit = () => ({
  clientName: "Disposable client",
  clientPhone: "",
  destination: "12 Example Road",
  work: "Electrical repair",
  appointment: new Date(+clock + 60000).toISOString(),
  expectedReturn: new Date(+clock + 3 * 3600000).toISOString(),
  intervalMinutes: 5,
  contactIds: [contactId],
});
const raw = async (client, path, method = "GET", body) =>
  client.session.authenticatedRequest("/v1" + path, {
    method,
    ...(body === undefined ? {} : { body }),
  });
try {
  await check("Actual mobile registration, token parsing, profile and sign-in", async () => {
    for (const [index, client] of [artisan, contact, stranger].entries()) {
      await client.auth.register({
        name: "Audit user " + index,
        email: "audit" + index + "@example.invalid",
        phone: "+23350123456" + index,
        trade: "Electrician",
        password,
      });
    }
    assert.equal((await artisan.auth.getProfile()).name, "Audit user 0");
    await artisan.auth.signIn("audit0@example.invalid", password);
    await artisan.safety.saveProfile({
      name: "Audit artisan",
      phone: "+233501234560",
      trade: "Technician",
    });
    const state = await artisan.safety.state();
    assert.equal(state.profile.name, "Audit artisan");
    assert.equal(state.notificationsEnabled, false);
  });
  await check("Invitation acceptance, separate consent and private relationship", async () => {
    const created = await artisan.safety.addContact({
      name: "Trusted contact",
      phone: "+233 501234561",
      relationship: "Colleague",
      receiveAlerts: true,
      shareLocation: true,
    });
    contactId = created.id;
    invitation = created.invitation;
    await contact.safety.accept(invitation, true, false);
    await assert.rejects(
      () => stranger.safety.accept(invitation, true, true),
      (error) => error.status === 400,
    );
    assert.equal((await artisan.safety.state()).contacts[0].acceptedAt !== null, true);
  });
  await check(
    "Persisted visit lifecycle, owner checks and one-active-visit constraint",
    async () => {
      visitId = (await artisan.safety.addVisit(visit())).id;
      await assert.rejects(
        () => stranger.safety.transition(visitId, "start"),
        (error) => error.status === 404,
      );
      await artisan.safety.transition(visitId, "start");
      const second = await artisan.safety.addVisit(visit());
      await assert.rejects(
        () => artisan.safety.transition(second.id, "start"),
        (error) => error.status === 409,
      );
      await artisan.safety.transition(second.id, "cancel");
    },
  );
  await check(
    "Explicit GPS enablement, timestamp/accuracy and recipient authorization",
    async () => {
      const point = {
        latitude: 5.6037,
        longitude: -0.187,
        accuracy: 9,
        recordedAt: clock.toISOString(),
      };
      await assert.rejects(
        () => raw(artisan, "/visits/" + visitId + "/locations", "POST", point),
        (error) => error.status === 409,
      );
      await raw(artisan, "/visits/" + visitId + "/location-sharing", "PATCH", { enabled: true });
      await raw(artisan, "/visits/" + visitId + "/locations", "POST", point);
      assert.equal((await contact.safety.shared()).visits.length, 0);
      await assert.rejects(
        () => contact.safety.location(visitId),
        (error) => error.status === 404,
      );
      await contact.safety.consent(contactId, true, true);
      const latest = await contact.safety.location(visitId);
      assert.equal(latest.accuracy, 9);
      assert.equal(latest.ageMs, 0);
      assert.equal((await contact.safety.shared()).visits[0].id, visitId);
      await assert.rejects(
        () => stranger.safety.location(visitId),
        (error) => error.status === 404,
      );
    },
  );
  await check("GPS traffic has a separate quota and cannot consume the SOS budget", async () => {
    for (let index = 0; index < 120; index++)
      await raw(artisan, "/visits/" + visitId + "/locations", "POST", {
        latitude: 5.6037,
        longitude: -0.187,
        accuracy: 9,
        recordedAt: new Date(+clock - index).toISOString(),
      });
    const alert = await artisan.safety.sos("audit-idempotent-sos-0001");
    alertId = alert.id;
    assert.equal(alert.delivery, "pending");
    assert.equal(alert.artisan, "Audit artisan");
    assert.equal(alert.location.latitude, 5.6037);
    assert.equal((await artisan.safety.sos("audit-idempotent-sos-0001")).id, alertId);
    assert.equal(await database.db.alert.count({ where: { id: alertId } }), 1);
  });
  await check("Disabled push stays pending; worker retries survive reconstruction", async () => {
    await raw(contact, "/devices", "POST", { token: "ExpoPushToken[audit_device]" });
    await new SafetyWorker(database.db, null, now).deliveries();
    assert.equal((await artisan.safety.state()).alerts[0].delivery, "pending");
    let fail = true;
    const gateway = {
      send: async () => {
        if (fail) throw new PushFailure("PROVIDER_UNAVAILABLE");
        return "audit-ticket";
      },
      receipt: async () => "provider_accepted",
    };
    await new SafetyWorker(database.db, gateway, now).deliveries();
    assert.equal((await database.db.delivery.findFirstOrThrow({ where: { alertId } })).attempts, 1);
    fail = false;
    clock = new Date(+clock + 11000);
    await new SafetyWorker(database.db, gateway, now).deliveries();
    assert.equal(
      (await database.db.delivery.findFirstOrThrow({ where: { alertId } })).status,
      "ticketed",
    );
    clock = new Date(+clock + 15 * 60000);
    await new SafetyWorker(database.db, gateway, now).deliveries();
    assert.equal((await artisan.safety.state()).alerts[0].delivery, "provider_accepted");
    const delivery = (await contact.safety.shared()).alerts.find((a) => a.id === alertId);
    await assert.rejects(
      () => stranger.safety.acknowledge(delivery.deliveryId),
      (error) => error.status === 404,
    );
    await contact.safety.acknowledge(delivery.deliveryId);
    assert.equal((await artisan.safety.state()).alerts[0].delivery, "acknowledged");
  });
  await check(
    "Server deadlines persist, deduplicate and suppress stale check-in alerts",
    async () => {
      await new SafetyWorker(database.db, null, now).deadlines();
      await new SafetyWorker(database.db, null, now).deadlines();
      assert.equal(
        await database.db.alert.count({ where: { kind: "missed_checkin", visitId } }),
        1,
      );
      await artisan.safety.transition(visitId, "check-in");
      let calls = 0;
      await new SafetyWorker(
        database.db,
        {
          send: async () => {
            calls++;
            return "unexpected";
          },
          receipt: async () => "provider_accepted",
        },
        now,
      ).deliveries();
      assert.equal(calls, 0);
      assert.equal(
        (
          await database.db.delivery.findFirstOrThrow({
            where: { alert: { kind: "missed_checkin" } },
          })
        ).status,
        "skipped",
      );
    },
  );
  await check("Recipient revocation and visit completion immediately stop sharing", async () => {
    await artisan.safety.permission(contactId, "shareLocation", false);
    await assert.rejects(
      () => contact.safety.location(visitId),
      (error) => error.status === 404,
    );
    await artisan.safety.transition(visitId, "complete");
    await assert.rejects(
      () =>
        raw(artisan, "/visits/" + visitId + "/locations", "POST", {
          latitude: 5,
          longitude: 0,
          accuracy: 1,
          recordedAt: clock.toISOString(),
        }),
      (error) => error.status === 409,
    );
    assert.equal(
      (await artisan.safety.state()).visits.find((v) => v.id === visitId).status,
      "completed",
    );
  });
  await check(
    "Fresh application instance reads persisted state; refresh is single-use and logout revokes devices",
    async () => {
      const fresh = createApp(dependencies).listen(0, "127.0.0.1");
      await new Promise((ready) => fresh.once("listening", ready));
      try {
        const response = await fetch("http://127.0.0.1:" + fresh.address().port + "/api/v1/state", {
          headers: { Authorization: "Bearer " + (await artisan.session.accessToken()) },
        });
        assert.equal(response.status, 200);
        assert.equal((await response.json()).visits.length, 2);
      } finally {
        await new Promise((ready) => fresh.close(ready));
      }
      const old = contact.stored();
      const refreshed = await contact.http.request("/v1/auth/token/refresh", {
        method: "POST",
        body: { refresh_token: old.refresh_token },
      });
      await contact.session.saveSession(refreshed.data);
      await assert.rejects(
        () =>
          contact.http.request("/v1/auth/token/refresh", {
            method: "POST",
            body: { refresh_token: old.refresh_token },
          }),
        (error) => error.status === 401,
      );
      const token = await contact.session.accessToken();
      await raw(contact, "/auth/logout", "POST");
      await assert.rejects(
        () => contact.http.request("/v1/me", { token }),
        (error) => error.status === 401,
      );
      assert.equal(await database.db.device.count(), 0);
    },
  );
  console.log(
    JSON.stringify(
      {
        passed: results.length,
        checks: results,
        database: "ephemeral PGlite PostgreSQL",
        notifications: "fake gateway; no external alerts sent",
        deviceEvaluation: "not performed",
      },
      null,
      2,
    ),
  );
} finally {
  await new Promise((ready) => server.close(ready));
  await database.close();
}
