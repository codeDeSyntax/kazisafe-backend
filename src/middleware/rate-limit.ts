import rateLimit from "express-rate-limit";
import type { Environment } from "../config/env.js";
import { AppError } from "../shared/errors.js";

export function createApiRateLimit(config: Environment) {
  return rateLimit({
    windowMs: config.RATE_LIMIT_WINDOW_MS,
    limit: config.RATE_LIMIT_MAX,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, _res, next) => next(new AppError(429, "Too many requests", "RATE_LIMITED")),
  });
}
