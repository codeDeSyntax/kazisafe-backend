import { type Request, type RequestHandler, type Response, Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors.js";
import { AuthService, publicProfile } from "../auth/auth.service.js";
import { JobsService } from "../jobs/jobs.service.js";
import { jobInput } from "../jobs/jobs.schemas.js";
import { SafetyService } from "./safety.service.js";
import {
  contactInput,
  contactPermissions,
  idSchema,
  locationInput,
  loginInput,
  profileInput,
  registerInput,
  visitInput,
} from "./safety.schemas.js";
import { type Environment, env } from "../../config/env.js";

type Session = Awaited<ReturnType<AuthService["authenticate"]>>;
const session = (res: Response) => res.locals.session as Session;
const uid = (res: Response) => session(res).userId;
const id = (req: Request) => idSchema.parse(req.params.id);
const route =
  (handler: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  async (req, res) => {
    res.json((await handler(req, res)) ?? { ok: true });
  };
const limited = (limit: number, windowMs: number, authenticated = false) =>
  rateLimit({
    limit,
    windowMs,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    ...(authenticated ? { keyGenerator: (_req: Request, res: Response) => uid(res) } : {}),
    handler: (_req, _res, next) =>
      next(new AppError(429, "Too many requests; try again shortly", "RATE_LIMITED")),
  });

export function createSafetyRouter(
  db: PrismaClient,
  now = () => new Date(),
  config: Environment = env,
) {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  const auth = new AuthService(db, now),
    safety = new SafetyService(db, now),
    jobs = new JobsService(db, now);
  const isProd = config.NODE_ENV === "production";
  const accountLimit = isProd ? limited(30, 900000) : limited(100, 5000);
  const registerLimit = isProd ? limited(5, 3600000) : limited(100, 5000);
  router.post(
    "/auth/register",
    registerLimit,
    route((req) => auth.register(registerInput.parse(req.body))),
  );
  router.post(
    "/auth/login",
    accountLimit,
    route((req) => {
      const input = loginInput.parse(req.body);
      return auth.login(input.identifier, input.password);
    }),
  );
  router.post(
    "/auth/token/refresh",
    accountLimit,
    route((req) =>
      auth.refresh(
        z.strictObject({ refresh_token: z.string().min(32).max(200) }).parse(req.body)
          .refresh_token,
      ),
    ),
  );
  router.post("/auth/mfa/challenge", (_req, _res, next) =>
    next(new AppError(400, "This service does not require MFA challenges", "MFA_NOT_ENABLED")),
  );
  router.use(async (req, res, next) => {
    res.locals.session = await auth.authenticate(req.headers.authorization);
    next();
  });

  // Independent budgets: GPS traffic cannot consume the SOS or account quotas.
  router.post(
    "/alerts/sos",
    limited(100, 3600000, true),
    route((req, res) => {
      const key = z
        .string()
        .min(16)
        .max(100)
        .regex(/^[a-zA-Z0-9_-]+$/)
        .parse(req.get("Idempotency-Key"));
      return safety.sos(uid(res), key);
    }),
  );
  router.post(
    "/visits/:id/locations",
    limited(6000, 900000, true),
    route((req, res) => safety.location(uid(res), id(req), locationInput.parse(req.body))),
  );
  router.use(limited(600, 900000, true));
  router.post(
    "/auth/logout",
    route((_req, res) => auth.logout(session(res).id)),
  );
  router.get(
    "/me",
    route(async (_req, res) => session(res).user),
  );

  router.patch(
    "/me",
    route((req, res) => safety.profile(uid(res), profileInput.parse(req.body))),
  );
  router.delete(
    "/me",
    route(async (req, res) => {
      const input = z
        .strictObject({
          password: z.string().min(1).max(128),
        })
        .parse(req.body);
      await auth.deleteAccount(uid(res), input.password);
    }),
  );
  router.get(
    "/state",
    route(async (_req, res) => ({
      ...(await safety.state(uid(res))),
      notificationsEnabled: config.NOTIFICATIONS_ENABLED,
    })),
  );
  router.get(
    "/contacts",
    route((_req, res) => safety.contacts(uid(res))),
  );
  router.post(
    "/contacts",
    route((req, res) => safety.addContact(uid(res), contactInput.parse(req.body))),
  );
  router.patch(
    "/contacts/:id",
    route((req, res) =>
      safety.contactPermissions(uid(res), id(req), contactPermissions.parse(req.body)),
    ),
  );
  router.post(
    "/contacts/:id/invite",
    route((req, res) => safety.invite(uid(res), id(req))),
  );
  router.delete(
    "/contacts/:id",
    route((req, res) => safety.removeContact(uid(res), id(req))),
  );
  router.post(
    "/invitations/accept",
    route((req, res) => {
      const input = z
        .strictObject({
          invitation: z.string().min(32).max(100),
          consentAlerts: z.boolean(),
          consentLocation: z.boolean(),
        })
        .parse(req.body);
      return safety.accept(uid(res), input.invitation, input.consentAlerts, input.consentLocation);
    }),
  );
  router.get(
    "/shared",
    route((_req, res) => safety.shared(uid(res))),
  );
  router.patch(
    "/shared/contacts/:id/consent",
    route((req, res) => {
      const input = z
        .strictObject({ consentAlerts: z.boolean(), consentLocation: z.boolean() })
        .parse(req.body);
      return safety.consent(uid(res), id(req), input.consentAlerts, input.consentLocation);
    }),
  );
  router.post(
    "/shared/deliveries/:id/acknowledge",
    route((req, res) => safety.acknowledge(uid(res), id(req))),
  );
  router.get(
    "/visits",
    route((_req, res) => safety.visits(uid(res))),
  );
  router.post(
    "/visits",
    route((req, res) => safety.addVisit(uid(res), visitInput.parse(req.body))),
  );
  router.get(
    "/visits/:id",
    route((req, res) => safety.visit(uid(res), id(req))),
  );
  router.patch(
    "/visits/:id",
    route((req, res) => safety.editVisit(uid(res), id(req), visitInput.parse(req.body))),
  );
  for (const action of ["start", "complete", "cancel", "check-in"] as const)
    router.post(
      "/visits/:id/" + action,
      route((req, res) => safety.transition(uid(res), id(req), action)),
    );
  router.patch(
    "/visits/:id/location-sharing",
    route((req, res) =>
      safety.locationPermission(
        uid(res),
        id(req),
        z.strictObject({ enabled: z.boolean() }).parse(req.body).enabled,
      ),
    ),
  );
  router.get(
    "/visits/:id/location",
    route((req, res) => safety.latestLocation(uid(res), id(req))),
  );
  router.get(
    "/alerts",
    route((_req, res) => safety.alerts(uid(res))),
  );
  router.get(
    "/jobs",
    route((_req, res) => jobs.list(uid(res))),
  );
  router.post(
    "/jobs",
    route((req, res) => jobs.create(uid(res), jobInput.parse(req.body))),
  );
  router.get(
    "/jobs/:id",
    route((req, res) => jobs.get(uid(res), id(req))),
  );
  router.patch(
    "/jobs/:id",
    route((req, res) => jobs.edit(uid(res), id(req), jobInput.parse(req.body))),
  );
  router.post(
    "/jobs/:id/claim",
    route((req, res) => jobs.claim(uid(res), id(req))),
  );
  router.post(
    "/jobs/:id/reopen",
    route((req, res) => jobs.reopen(uid(res), id(req))),
  );
  router.post(
    "/jobs/:id/complete",
    route((req, res) => jobs.complete(uid(res), id(req))),
  );
  router.post(
    "/jobs/:id/cancel",
    route((req, res) => jobs.cancel(uid(res), id(req))),
  );
  router.post(
    "/devices",
    route(async (req, res) => {
      const input = z
        .strictObject({
          token: z
            .string()
            .max(256)
            .regex(/^(Expo|Exponent)PushToken\[[a-zA-Z0-9_-]+\]$/),
        })
        .parse(req.body);
      await db.device.upsert({
        where: { token: input.token },
        create: { ...input, sessionId: session(res).id },
        update: { sessionId: session(res).id },
      });
      return { registered: true };
    }),
  );
  router.delete(
    "/devices",
    route(async (_req, res) => {
      await db.device.deleteMany({ where: { sessionId: session(res).id } });
    }),
  );
  // Explicit account endpoint, useful for contract checks without accepting private fields.
  router.get(
    "/profile",
    route((_req, res) =>
      db.user.findUniqueOrThrow({ where: { id: uid(res) }, select: publicProfile }),
    ),
  );
  return router;
}
