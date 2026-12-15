import { randomUUID } from "node:crypto";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { env } from "./config/env.js";
import type { Environment } from "./config/env.js";
import { logger } from "./config/logger.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { createApiRateLimit } from "./middleware/rate-limit.js";
import { createHealthRouter } from "./modules/health/health.routes.js";
import type { HealthDependencies } from "./modules/health/health.routes.js";
import { validationRouter } from "./modules/validation/validation.routes.js";
import { createSafetyRouter } from "./modules/safety/safety.routes.js";
import type { PrismaClient } from "./generated/prisma/client.js";

// Database dependency is injected; importing the application cannot open a connection.
export function createApp(
  dependencies: HealthDependencies & {
    db?: PrismaClient;
    now?: () => Date;
  },
  config: Environment = env,
) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.TRUST_PROXY);
  app.use(
    pinoHttp({
      logger,
      genReqId: (_req, res) => {
        const id = randomUUID();
        res.setHeader("X-Request-Id", id);
        return id;
      },
      serializers: {
        req: (req: { id: string; method: string }) => ({ id: req.id, method: req.method }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      customLogLevel: (_req, res, error) =>
        error || res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info",
    }),
  );
  app.use(helmet());
  const allowedOrigins = config.CORS_ORIGINS.length
    ? config.CORS_ORIGINS
    : config.NODE_ENV === "production"
      ? ["https://weksafe.vercel.app"]
      : [];
  app.use(
    cors({
      origin: allowedOrigins.length ? allowedOrigins : false,
      methods: ["GET", "HEAD", "POST", "PATCH", "DELETE", "OPTIONS"],
      exposedHeaders: ["X-Request-Id"],
    }),
  );
  app.use(createHealthRouter(dependencies));
  app.use(express.json({ limit: config.BODY_LIMIT_BYTES }));
  app.use("/api/v1/validation", createApiRateLimit(config), validationRouter);
  if (dependencies.db)
    app.use(
      "/api/v1",
      createSafetyRouter(dependencies.db, dependencies.now, config),
    );
  app.use("/api", createApiRateLimit(config));
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
