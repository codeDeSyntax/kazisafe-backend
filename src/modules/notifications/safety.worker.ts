import type { PrismaClient } from "../../generated/prisma/client.js";
import { createAlert } from "../safety/safety.service.js";
import { PushFailure, type PushGateway } from "./push.gateway.js";

export class SafetyWorker {
  constructor(
    readonly db: PrismaClient,
    readonly gateway: PushGateway | null,
    readonly now = () => new Date(),
    readonly graceMs = 60000,
  ) {}
  async deadlines() {
    const now = this.now(),
      due = new Date(+now - this.graceMs);
    return this.db.$transaction(async (tx) => {
      const visits = await tx.$queryRaw<{ id: string; ownerId: string }[]>`
        SELECT id, "ownerId" FROM "Visit" WHERE status = 'active' AND
        (("nextCheckIn" <= ${due} AND ("checkInAlertedFor" IS NULL OR "checkInAlertedFor" <> "nextCheckIn"))
        OR ("expectedReturn" <= ${due} AND NOT "returnAlerted"))
        ORDER BY "nextCheckIn" LIMIT 100 FOR UPDATE SKIP LOCKED`;
      for (const row of visits) {
        const visit = await tx.visit.findUniqueOrThrow({ where: { id: row.id } });
        if (
          visit.nextCheckIn &&
          visit.nextCheckIn <= due &&
          +visit.checkInAlertedFor! !== +visit.nextCheckIn
        ) {
          await createAlert(
            tx,
            visit.ownerId,
            visit.id,
            "missed_checkin",
            "missed:" + visit.id + ":" + visit.nextCheckIn.toISOString(),
            now,
          );
          await tx.visit.update({
            where: { id: visit.id },
            data: { checkInAlertedFor: visit.nextCheckIn },
          });
        }
        if (visit.expectedReturn <= due && !visit.returnAlerted) {
          await createAlert(tx, visit.ownerId, visit.id, "late_return", "return:" + visit.id, now);
          await tx.visit.update({ where: { id: visit.id }, data: { returnAlerted: true } });
        }
      }
      return visits.length;
    });
  }
  async deliveries() {
    if (!this.gateway) return; // A disabled provider never produces a fake sent status.
    const now = this.now();
    const candidates = await this.db.delivery.findMany({
      where: {
        OR: [
          { status: { in: ["pending", "ticketed"] }, nextAttemptAt: { lte: now } },
          { status: "sending", leaseUntil: { lte: now } },
        ],
      },
      take: 50,
      orderBy: { nextAttemptAt: "asc" },
    });
    for (const candidate of candidates) {
      const lease = new Date(+this.now() + 60000);
      const claimed = await this.db.delivery.updateMany({
        where: { id: candidate.id, status: candidate.status, leaseUntil: candidate.leaseUntil },
        data: { status: "sending", leaseUntil: lease },
      });
      if (!claimed.count) continue;
      const delivery = await this.db.delivery.findUniqueOrThrow({
        where: { id: candidate.id },
        include: { contact: true, alert: { include: { visit: true } } },
      });
      const update = (data: Parameters<PrismaClient["delivery"]["updateMany"]>[0]["data"]) =>
        this.db.delivery.updateMany({
          where: { id: delivery.id, status: "sending", leaseUntil: lease },
          data: { ...data, leaseUntil: null },
        });
      const c = delivery.contact,
        a = delivery.alert;
      const stale =
        a.kind !== "sos" &&
        (!a.visit ||
          a.visit.status !== "active" ||
          (a.kind === "missed_checkin" &&
            a.key !== "missed:" + a.visit.id + ":" + a.visit.nextCheckIn?.toISOString()));
      if (c.revokedAt || !c.recipientId || !c.receiveAlerts || !c.consentAlerts || stale) {
        await update({ status: "skipped", lastError: "PERMISSION_OR_DEADLINE_REVOKED" });
        continue;
      }
      if (+this.now() - +a.time > 86400000) {
        await update({ status: "failed", lastError: "DELIVERY_EXPIRED" });
        continue;
      }
      let attemptedToken = delivery.deviceToken;
      try {
        if (delivery.ticket) {
          const result = await this.gateway.receipt(delivery.ticket);
          await update({
            status: result === "pending" ? "ticketed" : "provider_accepted",
            nextAttemptAt: new Date(+this.now() + 15 * 60000),
            lastError: null,
          });
        } else {
          const device = await this.db.device.findFirst({
            where: { session: { userId: c.recipientId, refreshExpires: { gt: this.now() } } },
            orderBy: { updatedAt: "desc" },
          });
          if (!device) {
            await update({
              status: "pending",
              nextAttemptAt: new Date(+this.now() + 60000),
              lastError: "NO_REGISTERED_DEVICE",
            });
            continue;
          }
          attemptedToken = device.token;
          const ticket = await this.gateway.send(device.token, a.id);
          await update({
            status: "ticketed",
            ticket,
            deviceToken: device.token,
            attempts: { increment: 1 },
            nextAttemptAt: new Date(+this.now() + 15 * 60000),
            lastError: null,
          });
        }
      } catch (error) {
        const failure =
          error instanceof PushFailure ? error : new PushFailure("PROVIDER_UNAVAILABLE");
        if (failure.code === "DEVICE_NOT_REGISTERED" && attemptedToken)
          await this.db.device.deleteMany({ where: { token: attemptedToken } });
        const terminal = failure.permanent || delivery.attempts >= 7;
        await update({
          status: terminal ? "failed" : delivery.ticket ? "ticketed" : "pending",
          attempts: { increment: 1 },
          lastError: failure.code,
          nextAttemptAt: new Date(+this.now() + Math.min(3600000, 10000 * 2 ** delivery.attempts)),
        });
      }
    }
  }
  async tick() {
    await this.deadlines();
    await this.deliveries();
  }
  async retention() {
    // Documented privacy defaults: raw locations 7 days, events 90 days, expired sessions removed.
    const now = this.now();
    await this.db.locationSample.deleteMany({
      where: { recordedAt: { lt: new Date(+now - 7 * 86400000) } },
    });
    await this.db.alert.deleteMany({ where: { time: { lt: new Date(+now - 90 * 86400000) } } });
    await this.db.session.deleteMany({ where: { refreshExpires: { lt: now } } });
  }
}
