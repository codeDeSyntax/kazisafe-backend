import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

// Exercise either entry point without any external database access.
const sourceMode = process.argv.includes("--source");
const reservation = createServer();
reservation.listen(0, "127.0.0.1");
await once(reservation, "listening");
const { port } = reservation.address();
await new Promise((resolve, reject) =>
  reservation.close((error) => (error ? reject(error) : resolve())),
);

const child = spawn(
  process.execPath,
  sourceMode ? ["--import", "tsx", "src/server.ts"] : ["dist/server.js"],
  {
    env: {
      ...process.env,
      NODE_ENV: sourceMode ? "development" : "production",
      HOST: "127.0.0.1",
      PORT: String(port),
      LOG_LEVEL: "silent",
      CORS_ORIGINS: "",
      TRUST_PROXY: "0",
      DATABASE_URL: "postgresql://unused:unused@127.0.0.1:1/never_connect",
      DB_TIMEOUT_MS: "200",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  },
);
let output = "";
child.stdout.on("data", (data) => {
  output += data.toString();
});
child.stderr.on("data", (data) => {
  output += data.toString();
});
const exited = once(child, "exit");

try {
  const base = "http://127.0.0.1:" + port;
  let started = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error("Production process exited: " + output);
    try {
      const response = await fetch(base + "/health", { signal: AbortSignal.timeout(500) });
      assert.equal(response.status, 200);
      started = true;
      break;
    } catch {
      await delay(100);
    }
  }
  assert.ok(started, "Production server failed to start: " + output);
  const ready = await fetch(base + "/ready", { signal: AbortSignal.timeout(3000) });
  assert.equal(ready.status, 503);
  const echo = await fetch(base + "/api/v1/validation/echo", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: " production " }),
    signal: AbortSignal.timeout(3000),
  });
  assert.equal(echo.status, 200);
  assert.deepEqual(await echo.json(), { message: "production" });
  console.log(
    (sourceMode ? "Development" : "Production") +
      " smoke passed: boot, liveness, unavailable readiness, validated API.",
  );
} finally {
  if (child.exitCode === null) child.kill("SIGTERM");
  await exited;
}
