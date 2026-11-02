import { Router } from "express";
import { AppError } from "../../shared/errors.js";

export interface HealthDependencies {
  checkDatabase: () => Promise<void>;
  isShuttingDown: () => boolean;
}
export function createHealthRouter(dependencies: HealthDependencies) {
  const router = Router();
  router.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "kazisafe-backend" });
  });
  router.get("/ready", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (dependencies.isShuttingDown()) {
      res.status(503).json({ status: "not_ready" });
      return;
    }
    try {
      await dependencies.checkDatabase();
      res.json({ status: "ready", dependencies: { database: "up" } });
    } catch (error) {
      req.log.error({ err: error }, "Database readiness check failed");
      res.status(503).json({ status: "not_ready", dependencies: { database: "down" } });
    }
  });
  router.all(["/health", "/ready"], (_req, res, next) => {
    res.setHeader("Allow", "GET, HEAD");
    next(new AppError(405, "Method not allowed", "METHOD_NOT_ALLOWED"));
  });
  return router;
}
