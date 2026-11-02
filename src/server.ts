import { createServer } from "node:http";
import { createApp } from "./app.js";
import { checkDatabase, disconnectDatabase, prisma } from "./config/database.js";
import { env } from "./config/env.js";
import { logger } from "./config/logger.js";

let shuttingDown = false;
const server = createServer(
  createApp({ db: prisma, checkDatabase, isShuttingDown: () => shuttingDown }),
);
server.requestTimeout = 30000;
server.headersTimeout = 15000;
server.keepAliveTimeout = 5000;

function shutdown(reason: string, exitCode = 0): void {
  if (shuttingDown) return;
  shuttingDown = true;
  process.exitCode = exitCode;
  logger.info({ reason }, "Shutdown requested");
  const deadline = setTimeout(() => {
    logger.fatal("Shutdown deadline exceeded");
    server.closeAllConnections();
    process.exit(1);
  }, env.SHUTDOWN_TIMEOUT_MS);
  deadline.unref();
  server.close(() => {
    void disconnectDatabase()
      .catch((error: unknown) => {
        logger.error({ err: error }, "Database disconnect failed");
        process.exitCode = 1;
      })
      .finally(() => {
        clearTimeout(deadline);
      });
  });
}
server.on("error", (error) => {
  logger.fatal({ err: error }, "HTTP server failed");
  shutdown("server_error", 1);
});
process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("uncaughtException", (error) => {
  logger.fatal({ err: error }, "Uncaught exception");
  shutdown("uncaughtException", 1);
});
process.once("unhandledRejection", (error: unknown) => {
  logger.fatal({ err: error }, "Unhandled rejection");
  shutdown("unhandledRejection", 1);
});
server.listen(env.PORT, env.HOST, () => {
  logger.info({ port: env.PORT, environment: env.NODE_ENV }, "HTTP server started");
});
