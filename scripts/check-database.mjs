import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { createApp } from "../dist/app.js";
import { disconnectDatabase, prisma } from "../dist/config/database.js";

// Read-only checks against the configured runtime (pooled) database connection.
let server;
try {
  await prisma.$queryRaw`SELECT 1`;
  const tables =
    await prisma.$queryRaw`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`;
  const expected = [
    "User",
    "Session",
    "Contact",
    "Visit",
    "VisitContact",
    "LocationSample",
    "CheckIn",
    "Alert",
    "Device",
    "Delivery",
  ];
  assert.ok(
    expected.every((name) => tables.some((table) => table.table_name === name)),
    "Application tables are missing",
  );
  const migrations =
    await prisma.$queryRaw`SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
  const committed = readdirSync(new URL("../prisma/migrations/", import.meta.url)).filter((name) =>
    /^\d/.test(name),
  );
  assert.ok(
    committed.every((name) => migrations.some((row) => row.migration_name === name)),
    "Committed migrations are missing",
  );
  server = createApp({
    db: prisma,
    checkDatabase: async () => {
      await prisma.$queryRaw`SELECT 1`;
    },
    isShuttingDown: () => false,
  }).listen(0, "127.0.0.1");
  await new Promise((ready, reject) => {
    server.once("listening", ready);
    server.once("error", reject);
  });
  const response = await fetch("http://127.0.0.1:" + server.address().port + "/ready");
  assert.equal(response.status, 200, "Runtime readiness failed");
  console.log(
    JSON.stringify({
      connected: true,
      applicationTables: expected.length,
      migrations: migrations.length,
      readiness: response.status,
    }),
  );
} catch (err) {
  console.error(
    "Database verification failed:",
    err.message,
  );
  process.exitCode = 1;
} finally {
  if (server) await new Promise((ready) => server.close(ready));
  await disconnectDatabase();
}
