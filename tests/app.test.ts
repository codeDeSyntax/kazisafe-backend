import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { logger } from "../src/config/logger.js";
import { errorHandler } from "../src/middleware/error-handler.js";
import { validate } from "../src/middleware/validate.js";
import { AppError } from "../src/shared/errors.js";

const healthy = { checkDatabase: vi.fn(async () => {}), isShuttingDown: () => false };
const app = createApp(healthy);

describe("application foundation", () => {
  it("reports liveness without querying a database", async () => {
    healthy.checkDatabase.mockClear();
    const response = await request(app).get("/health");
    expect(response.status).toBe(200);
    expect(response.body.status).toBe("ok");
    expect(healthy.checkDatabase).not.toHaveBeenCalled();
  });
  it("reports readiness with no caching", async () => {
    const response = await request(app).get("/ready");
    expect(response.status).toBe(200);
    expect(response.body.dependencies.database).toBe("up");
    expect(response.headers["cache-control"]).toBe("no-store");
  });
  it("returns 503 without exposing database errors", async () => {
    const failing = createApp({
      checkDatabase: async () => {
        throw new Error("postgresql://secret:password@private");
      },
      isShuttingDown: () => false,
    });
    const response = await request(failing).get("/ready");
    expect(response.status).toBe(503);
    expect(response.body.dependencies.database).toBe("down");
    expect(response.text).not.toContain("password");
  });
  it("reports not ready while draining", async () => {
    const probe = vi.fn(async () => {});
    const response = await request(
      createApp({ checkDatabase: probe, isShuttingDown: () => true }),
    ).get("/ready");
    expect(response.status).toBe(503);
    expect(probe).not.toHaveBeenCalled();
  });
  it("returns a safe 404 with request ID", async () => {
    const response = await request(app).get("/missing?token=secret");
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("NOT_FOUND");
    expect(response.body.error.requestId).toBe(response.headers["x-request-id"]);
    expect(response.text).not.toContain("secret");
  });
  it("rejects invalid and extra body fields", async () => {
    for (const body of [{ message: "" }, { message: "ok", password: "secret" }]) {
      const response = await request(app).post("/api/v1/validation/echo").send(body);
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
      expect(response.text).not.toContain("secret");
    }
  });
  it("trims body and validates/coerces query input", async () => {
    const response = await request(app)
      .post("/api/v1/validation/echo?repeat=2")
      .send({ message: " safe " });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ message: "safe safe" });
    const invalid = await request(app)
      .post("/api/v1/validation/echo?repeat=20")
      .send({ message: "ok" });
    expect(invalid.status).toBe(400);
  });
  it("rejects malformed JSON and preserves request ID", async () => {
    const response = await request(app)
      .post("/api/v1/validation/echo")
      .set("content-type", "application/json")
      .send('{"message":');
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("INVALID_JSON");
    expect(response.headers["x-request-id"]).toBeTruthy();
  });
  it("rejects oversized bodies", async () => {
    const response = await request(app)
      .post("/api/v1/validation/echo")
      .send({ message: "x".repeat(103000) });
    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe("PAYLOAD_TOO_LARGE");
  });
  it("rejects unsupported media and methods", async () => {
    const plain = await request(app)
      .post("/api/v1/validation/echo")
      .set("content-type", "text/plain")
      .send("hello");
    expect(plain.status).toBe(415);
    const method = await request(app).get("/api/v1/validation/echo");
    expect(method.status).toBe(405);
    expect(method.headers.allow).toBe("POST");
  });
  it("sets security headers and generates trusted request IDs", async () => {
    const response = await request(app).get("/health").set("x-request-id", "untrusted");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["x-powered-by"]).toBeUndefined();
    expect(response.headers["x-request-id"]).toMatch(/^[a-f0-9-]{36}$/);
  });
  it("only enables CORS for configured origins", async () => {
    const corsApp = createApp(healthy, { ...env, CORS_ORIGINS: ["https://app.example.com"] });
    const allowed = await request(corsApp).get("/health").set("Origin", "https://app.example.com");
    expect(allowed.headers["access-control-allow-origin"]).toBe("https://app.example.com");
    const denied = await request(corsApp)
      .get("/health")
      .set("Origin", "https://untrusted.example.com");
    expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
  });
  it("limits API traffic and leaves probes available", async () => {
    const limited = createApp(healthy, { ...env, RATE_LIMIT_MAX: 1 });
    expect(
      (await request(limited).post("/api/v1/validation/echo").send({ message: "ok" })).status,
    ).toBe(200);
    const second = await request(limited).post("/api/v1/validation/echo").send({ message: "ok" });
    expect(second.status).toBe(429);
    expect(second.body.error.code).toBe("RATE_LIMITED");
    expect(second.headers["retry-after"]).toBeTruthy();
    expect((await request(limited).get("/health")).status).toBe(200);
  });
  it("forwards asynchronous failures and hides internal messages", async () => {
    const probe = express();
    probe.use((req, _res, next) => {
      req.log = logger;
      next();
    });
    probe.get("/fail", async () => {
      throw new Error("private database credentials");
    });
    probe.use(errorHandler);
    const response = await request(probe).get("/fail");
    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe("INTERNAL_ERROR");
    expect(response.text).not.toContain("private");
  });
  it("preserves explicit safe application errors", async () => {
    const probe = express();
    probe.get("/", () => {
      throw new AppError(409, "Conflict", "CONFLICT");
    });
    probe.use(errorHandler);
    const response = await request(probe).get("/");
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("CONFLICT");
  });
  it("validates route parameters", async () => {
    const probe = express();
    probe.get("/:id", validate(z.object({ params: z.object({ id: z.uuid() }) })), (_req, res) => {
      res.json(res.locals.validated);
    });
    probe.use(errorHandler);
    expect((await request(probe).get("/invalid")).status).toBe(400);
    expect((await request(probe).get("/123e4567-e89b-42d3-a456-426614174000")).status).toBe(200);
  });
});
