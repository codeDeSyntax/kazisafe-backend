import { Prisma, type PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors.js";
import { digest, token } from "../auth/credentials.js";
import { publicProfile } from "../auth/auth.service.js";
import type { z } from "zod";
import type {
  contactInput,
  contactPermissions,
  locationInput,
  profileInput,
  visitInput,
} from "./safety.schemas.js";

type Tx = Prisma.TransactionClient;
const visitInclude = { contacts: true } as const;
const alertInclude = { deliveries: { include: { contact: { select: { name: true } } } } } as const;
export function visitDto(visit: Prisma.VisitGetPayload<{ include: typeof visitInclude }>) {
  const { ownerId: _owner, contacts, nextCheckIn, checkedInAt, ...rest } = visit;
  void _owner;
  return {
    ...rest,
    nextCheckIn: nextCheckIn?.getTime() ?? null,
    checkedInAt: checkedInAt?.getTime() ?? null,
    contactIds: contacts.map((c) => c.contactId),
  };
}
export function alertDto(alert: Prisma.AlertGetPayload<{ include: typeof alertInclude }>) {
  const deliveries = alert.deliveries.map((d) => ({
    id: d.id,
    contactId: d.contactId,
    contactName: d.contact.name,
    status: d.status,
    attempts: d.attempts,
    lastError: d.lastError,
    acknowledgedAt: d.acknowledgedAt,
  }));
  const delivery = !deliveries.length
    ? "no_recipients"
    : deliveries.every((d) => d.status === "acknowledged")
      ? "acknowledged"
      : deliveries.every((d) => ["provider_accepted", "acknowledged"].includes(d.status))
        ? "provider_accepted"
        : deliveries.every((d) => ["failed", "skipped"].includes(d.status))
          ? "failed"
          : "pending";
  return {
    id: alert.id,
    visitId: alert.visitId,
    artisan: alert.artisan,
    kind: alert.kind,
    time: +alert.time,
    location: alert.location,
    delivery,
    deliveries,
  };
}
export async function lockVisit(tx: Tx, ownerId: string, visitId: string) {
  await tx.$queryRaw`SELECT id FROM "Visit" WHERE id = ${visitId}::uuid AND "ownerId" = ${ownerId}::uuid FOR UPDATE`;
  const visit = await tx.visit.findFirst({
    where: { id: visitId, ownerId },
    include: visitInclude,
  });
  if (!visit) throw new AppError(404, "Visit not found", "NOT_FOUND");
  return visit;
}
export async function createAlert(
  tx: Tx,
  ownerId: string,
  visitId: string | null,
  kind: "sos" | "missed_checkin" | "late_return",
  key: string,
  now: Date,
) {
  const existing = await tx.alert.findUnique({
    where: { ownerId_key: { ownerId, key } },
    include: alertInclude,
  });
  if (existing) return existing;
  const owner = await tx.user.findUniqueOrThrow({ where: { id: ownerId }, select: publicProfile });
  const location = await tx.locationSample.findFirst({
    where: visitId ? { visitId } : { visit: { ownerId } },
    orderBy: { recordedAt: "desc" },
  });
  const contacts = await tx.contact.findMany({
    where: {
      ownerId,
      revokedAt: null,
      recipientId: { not: null },
      receiveAlerts: true,
      consentAlerts: true,
      ...(visitId ? { visits: { some: { visitId } } } : {}),
    },
  });
  return tx.alert.create({
    data: {
      ownerId,
      visitId,
      kind,
      key,
      artisan: owner.name,
      time: now,
      ...(location
        ? {
            location: {
              latitude: location.latitude,
              longitude: location.longitude,
              accuracy: location.accuracy,
              recordedAt: location.recordedAt.toISOString(),
              receivedAt: location.receivedAt.toISOString(),
            },
          }
        : {}),
      deliveries: {
        create: contacts.map((contact) => ({ contactId: contact.id, nextAttemptAt: now })),
      },
    },
    include: alertInclude,
  });
}

export class SafetyService {
  constructor(
    readonly db: PrismaClient,
    readonly now = () => new Date(),
  ) {}
  async state(ownerId: string) {
    const [contacts, visits, alerts, profile] = await Promise.all([
      this.contacts(ownerId),
      this.visits(ownerId),
      this.alerts(ownerId),
      this.db.user.findUniqueOrThrow({ where: { id: ownerId }, select: publicProfile }),
    ]);
    return { contacts, visits, alerts, profile: { ...profile, phone: profile.phone ?? "" } };
  }
  async profile(ownerId: string, input: z.infer<typeof profileInput>) {
    return this.db.user.update({ where: { id: ownerId }, data: input, select: publicProfile });
  }
  async contacts(ownerId: string) {
    const contacts = await this.db.contact.findMany({
      where: { ownerId, revokedAt: null },
      orderBy: { name: "asc" },
      take: 100,
    });
    return contacts.map(({ inviteHash: _hash, inviteExpires: _expiry, ...contact }) => {
      void _hash;
      void _expiry;
      return contact;
    });
  }
  async addContact(ownerId: string, input: z.infer<typeof contactInput>) {
    const invitation = token();
    const data = {
      ...input,
      inviteHash: digest(invitation),
      inviteExpires: new Date(+this.now() + 7 * 86400000),
      recipientId: null,
      acceptedAt: null,
      revokedAt: null,
      consentAlerts: false,
      consentLocation: false,
    };
    const existing = await this.db.contact.findUnique({
      where: { ownerId_phone: { ownerId, phone: input.phone } },
    });
    if (existing && !existing.revokedAt)
      throw new AppError(409, "This contact already exists", "CONTACT_EXISTS");
    const contact = existing
      ? await this.db.contact.update({ where: { id: existing.id }, data })
      : await this.db.contact.create({ data: { ownerId, ...data } });
    return { id: contact.id, invitation, expiresAt: contact.inviteExpires };
  }
  async invite(ownerId: string, id: string) {
    const invitation = token();
    const result = await this.db.contact.updateMany({
      where: { id, ownerId, revokedAt: null },
      data: {
        inviteHash: digest(invitation),
        inviteExpires: new Date(+this.now() + 7 * 86400000),
        recipientId: null,
        acceptedAt: null,
        consentAlerts: false,
        consentLocation: false,
      },
    });
    if (!result.count) throw new AppError(404, "Contact not found", "NOT_FOUND");
    return { invitation };
  }
  async contactPermissions(ownerId: string, id: string, input: z.infer<typeof contactPermissions>) {
    const result = await this.db.contact.updateMany({
      where: { id, ownerId, revokedAt: null },
      data: {
        ...(input.receiveAlerts === undefined ? {} : { receiveAlerts: input.receiveAlerts }),
        ...(input.shareLocation === undefined ? {} : { shareLocation: input.shareLocation }),
      },
    });
    if (!result.count) throw new AppError(404, "Contact not found", "NOT_FOUND");
  }
  async removeContact(ownerId: string, id: string) {
    // Soft revoke retains delivery history and immediately blocks subsequent reads/dispatches.
    const result = await this.db.contact.updateMany({
      where: { id, ownerId },
      data: {
        revokedAt: this.now(),
        receiveAlerts: false,
        shareLocation: false,
        inviteHash: null,
        consentAlerts: false,
        consentLocation: false,
      },
    });
    if (!result.count) throw new AppError(404, "Contact not found", "NOT_FOUND");
  }
  async accept(
    recipientId: string,
    invitation: string,
    consentAlerts: boolean,
    consentLocation: boolean,
  ) {
    const contact = await this.db.contact.findUnique({ where: { inviteHash: digest(invitation) } });
    if (
      !contact ||
      contact.ownerId === recipientId ||
      contact.revokedAt ||
      !contact.inviteExpires ||
      contact.inviteExpires <= this.now()
    )
      throw new AppError(400, "Invitation is invalid or expired", "INVALID_INVITATION");
    const result = await this.db.contact.updateMany({
      where: { id: contact.id, inviteHash: digest(invitation), recipientId: null, revokedAt: null },
      data: {
        recipientId,
        acceptedAt: this.now(),
        inviteHash: null,
        consentAlerts,
        consentLocation,
      },
    });
    if (!result.count)
      throw new AppError(409, "Invitation has already been used", "INVITATION_USED");
  }
  async consent(recipientId: string, id: string, consentAlerts: boolean, consentLocation: boolean) {
    const result = await this.db.contact.updateMany({
      where: { id, recipientId, revokedAt: null },
      data: { consentAlerts, consentLocation },
    });
    if (!result.count) throw new AppError(404, "Contact relationship not found", "NOT_FOUND");
  }
  async visits(ownerId: string) {
    return (
      await this.db.visit.findMany({
        where: { ownerId },
        include: visitInclude,
        orderBy: { createdAt: "desc" },
        take: 100,
      })
    ).map(visitDto);
  }
  async visit(ownerId: string, id: string) {
    const visit = await this.db.visit.findFirst({ where: { id, ownerId }, include: visitInclude });
    if (!visit) throw new AppError(404, "Visit not found", "NOT_FOUND");
    return visitDto(visit);
  }
  private async contactsForVisit(tx: Tx, ownerId: string, ids: string[]) {
    const count = await tx.contact.count({ where: { id: { in: ids }, ownerId, revokedAt: null } });
    if (count !== ids.length)
      throw new AppError(400, "Select your own current contacts", "INVALID_CONTACTS");
  }
  async addVisit(ownerId: string, input: z.infer<typeof visitInput>) {
    if (Date.parse(input.expectedReturn) <= +this.now())
      throw new AppError(400, "Expected return must be in the future", "INVALID_RETURN");
    const { contactIds, ...fields } = input;
    return this.db.$transaction(async (tx) => {
      await this.contactsForVisit(tx, ownerId, contactIds);
      return visitDto(
        await tx.visit.create({
          data: {
            ...fields,
            ownerId,
            contacts: { create: contactIds.map((contactId) => ({ contactId })) },
          },
          include: visitInclude,
        }),
      );
    });
  }
  async editVisit(ownerId: string, id: string, input: z.infer<typeof visitInput>) {
    if (Date.parse(input.expectedReturn) <= +this.now())
      throw new AppError(400, "Expected return must be in the future", "INVALID_RETURN");
    return this.db.$transaction(async (tx) => {
      const visit = await lockVisit(tx, ownerId, id);
      if (visit.status !== "planned")
        throw new AppError(409, "Only planned visits can be edited", "INVALID_VISIT_STATE");
      const { contactIds, ...fields } = input;
      await this.contactsForVisit(tx, ownerId, contactIds);
      return visitDto(
        await tx.visit.update({
          where: { id },
          data: {
            ...fields,
            contacts: { deleteMany: {}, create: contactIds.map((contactId) => ({ contactId })) },
          },
          include: visitInclude,
        }),
      );
    });
  }
  async transition(
    ownerId: string,
    id: string,
    action: "start" | "complete" | "cancel" | "check-in",
  ) {
    return this.db.$transaction(async (tx) => {
      const visit = await lockVisit(tx, ownerId, id);
      const now = this.now();
      if (action === "start") {
        if (visit.status !== "planned" || visit.expectedReturn <= now)
          throw new AppError(
            409,
            "Only a future-return planned visit can be started",
            "INVALID_VISIT_STATE",
          );
        return visitDto(
          await tx.visit.update({
            where: { id },
            data: {
              status: "active",
              startedAt: now,
              nextCheckIn: new Date(+now + visit.intervalMinutes * 60000),
            },
            include: visitInclude,
          }),
        );
      }
      if (action === "cancel") {
        if (!["planned", "active"].includes(visit.status))
          throw new AppError(409, "Visit is already finished", "INVALID_VISIT_STATE");
      } else if (visit.status !== "active")
        throw new AppError(409, "Start the visit before this action", "INVALID_VISIT_STATE");
      if (action === "check-in") {
        await tx.checkIn.create({ data: { visitId: id, recordedAt: now } });
        return visitDto(
          await tx.visit.update({
            where: { id },
            data: { checkedInAt: now, nextCheckIn: new Date(+now + visit.intervalMinutes * 60000) },
            include: visitInclude,
          }),
        );
      }
      return visitDto(
        await tx.visit.update({
          where: { id },
          data: {
            status: action === "cancel" ? "cancelled" : "completed",
            nextCheckIn: null,
            locationEnabled: false,
            finishedAt: now,
          },
          include: visitInclude,
        }),
      );
    });
  }
  async locationPermission(ownerId: string, id: string, enabled: boolean) {
    return this.db.$transaction(async (tx) => {
      const visit = await lockVisit(tx, ownerId, id);
      if (visit.status !== "active")
        throw new AppError(409, "Location requires an active visit", "INVALID_VISIT_STATE");
      await tx.visit.update({ where: { id }, data: { locationEnabled: enabled } });
    });
  }
  async location(ownerId: string, id: string, input: z.infer<typeof locationInput>) {
    const recordedAt = new Date(input.recordedAt);
    if (+recordedAt > +this.now() + 60000 || +recordedAt < +this.now() - 86400000)
      throw new AppError(
        400,
        "Location timestamp is outside the allowed window",
        "INVALID_LOCATION_TIME",
      );
    return this.db.$transaction(async (tx) => {
      const visit = await lockVisit(tx, ownerId, id);
      if (visit.status !== "active" || !visit.locationEnabled)
        throw new AppError(
          409,
          "Location sharing is not enabled for this active visit",
          "LOCATION_DISABLED",
        );
      const existing = await tx.locationSample.findUnique({
        where: { visitId_recordedAt: { visitId: id, recordedAt } },
      });
      if (existing) return { recordedAt: existing.recordedAt };
      return tx.locationSample.create({
        data: { ...input, recordedAt, receivedAt: this.now(), visitId: id },
        select: { recordedAt: true },
      });
    });
  }
  async latestLocation(userId: string, id: string) {
    const visit = await this.db.visit.findUnique({
      where: { id },
      include: { contacts: { include: { contact: true } } },
    });
    if (
      !visit ||
      (visit.ownerId !== userId &&
        !(
          visit.status === "active" &&
          visit.locationEnabled &&
          visit.contacts.some(
            ({ contact: c }) =>
              c.recipientId === userId && !c.revokedAt && c.shareLocation && c.consentLocation,
          )
        ))
    )
      throw new AppError(404, "Location not available", "NOT_FOUND");
    const location = await this.db.locationSample.findFirst({
      where: { visitId: id },
      orderBy: { recordedAt: "desc" },
    });
    return location
      ? { ...location, ageMs: Math.max(0, +this.now() - +location.recordedAt) }
      : null;
  }
  async sos(ownerId: string, key: string) {
    try {
      return await this.db.$transaction(async (tx) => {
        const active = await tx.visit.findFirst({ where: { ownerId, status: "active" } });
        if (active) await lockVisit(tx, ownerId, active.id);
        return alertDto(
          await createAlert(tx, ownerId, active?.id ?? null, "sos", "sos:" + key, this.now()),
        );
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const existing = await this.db.alert.findUnique({
          where: { ownerId_key: { ownerId, key: "sos:" + key } },
          include: alertInclude,
        });
        if (existing) return alertDto(existing);
      }
      throw error;
    }
  }
  async alerts(ownerId: string) {
    return (
      await this.db.alert.findMany({
        where: { ownerId },
        include: alertInclude,
        orderBy: { time: "desc" },
        take: 100,
      })
    ).map(alertDto);
  }
  async shared(recipientId: string) {
    const contacts = await this.db.contact.findMany({
      where: { recipientId, revokedAt: null },
      include: { owner: { select: publicProfile } },
    });
    const allowed = contacts.filter((c) => c.shareLocation && c.consentLocation);
    const visits = await this.db.visit.findMany({
      where: {
        status: "active",
        contacts: { some: { contactId: { in: allowed.map((c) => c.id) } } },
      },
      include: { owner: { select: { name: true } } },
      take: 100,
    });
    const deliveries = await this.db.delivery.findMany({
      where: {
        contactId: {
          in: contacts.filter((c) => c.receiveAlerts && c.consentAlerts).map((c) => c.id),
        },
      },
      include: { alert: true, contact: true },
      orderBy: { updatedAt: "desc" },
      take: 100,
    });
    return {
      contacts: contacts.map((c) => ({
        id: c.id,
        artisan: c.owner.name,
        consentAlerts: c.consentAlerts,
        consentLocation: c.consentLocation,
      })),
      visits: visits.map((v) => ({
        id: v.id,
        artisan: v.owner.name,
        destination: v.destination,
        work: v.work,
        expectedReturn: v.expectedReturn,
        locationEnabled: v.locationEnabled,
      })),
      alerts: deliveries.map((d) => ({
        id: d.alert.id,
        deliveryId: d.id,
        artisan: d.alert.artisan,
        kind: d.alert.kind,
        time: d.alert.time,
        status: d.status,
        location: d.contact.shareLocation && d.contact.consentLocation ? d.alert.location : null,
      })),
    };
  }
  async acknowledge(userId: string, deliveryId: string) {
    const result = await this.db.delivery.updateMany({
      where: {
        id: deliveryId,
        contact: { recipientId: userId, revokedAt: null, receiveAlerts: true, consentAlerts: true },
      },
      data: { status: "acknowledged", acknowledgedAt: this.now() },
    });
    if (!result.count) throw new AppError(404, "Alert not found", "NOT_FOUND");
  }
}
