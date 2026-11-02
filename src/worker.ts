import { setTimeout as delay } from "node:timers/promises";
import { disconnectDatabase, prisma } from "./config/database.js";
import { env } from "./config/env.js";
import { logger } from "./config/logger.js";
import { ExpoPushGateway } from "./modules/notifications/push.gateway.js";
import { SafetyWorker } from "./modules/notifications/safety.worker.js";

let stopping = false;
const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    stopping = true;
    stop.abort();
  });
const worker = new SafetyWorker(
  prisma,
  env.NOTIFICATIONS_ENABLED ? new ExpoPushGateway(env.EXPO_ACCESS_TOKEN) : null,
  undefined,
  env.CHECKIN_GRACE_MS,
);
logger.info({ notificationsEnabled: env.NOTIFICATIONS_ENABLED }, "Safety worker started");
try {
  let retentionAt = 0;
  while (!stopping) {
    try {
      await worker.tick();
      if (Date.now() >= retentionAt) {
        await worker.retention();
        retentionAt = Date.now() + 3600000;
      }
    } catch (error) {
      logger.error({ err: error }, "Safety worker tick failed; persisted work will retry");
    }
    await delay(env.WORKER_POLL_MS, undefined, { signal: stop.signal }).catch(() => undefined);
  }
} finally {
  await disconnectDatabase();
}
