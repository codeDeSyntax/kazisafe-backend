import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors.js";
import type { JobInputData } from "./jobs.schemas.js";

type Tx = Prisma.TransactionClient;

const jobInclude = {
  poster: { select: { id: true, name: true, trade: true, phone: true } },
  claimedBy: { select: { id: true, name: true, trade: true, phone: true } },
} as const;

type JobRecord = Prisma.JobListingGetPayload<{ include: typeof jobInclude }>;

function normalizeDate(value?: string | null): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError(400, "Invalid scheduled date", "INVALID_DATE");
  }
  return parsed;
}

export function jobDto(job: JobRecord, viewerId: string) {
  const isPoster = job.posterId === viewerId;
  const isClaimer = job.claimedById === viewerId;
  const canSeePrivateDetails = isPoster || isClaimer;

  return {
    id: job.id,
    title: job.title,
    trade: job.trade,
    location: job.location,
    description: job.description,
    budget: job.budget,
    scheduledFor: job.scheduledFor ? job.scheduledFor.toISOString() : null,
    status: job.status,
    claimedAt: job.claimedAt ? job.claimedAt.toISOString() : null,
    completedAt: job.completedAt ? job.completedAt.toISOString() : null,
    createdAt: job.createdAt.toISOString(),
    clientName: canSeePrivateDetails ? job.clientName : "",
    clientPhone: canSeePrivateDetails ? job.clientPhone : "",
    poster: {
      id: job.poster.id,
      name: job.poster.name,
      trade: job.poster.trade,
      phone: canSeePrivateDetails ? job.poster.phone : null,
    },
    claimedBy: job.claimedBy
      ? {
          id: job.claimedBy.id,
          name: job.claimedBy.name,
          trade: job.claimedBy.trade,
          phone: canSeePrivateDetails ? job.claimedBy.phone : null,
        }
      : null,
    viewerRole: isPoster ? ("poster" as const) : isClaimer ? ("claimer" as const) : ("viewer" as const),
  };
}

async function lockJob(tx: Tx, jobId: string) {
  await tx.$queryRaw`SELECT id FROM "JobListing" WHERE id = ${jobId}::uuid FOR UPDATE`;
  const job = await tx.jobListing.findUnique({ where: { id: jobId }, include: jobInclude });
  if (!job) throw new AppError(404, "Job listing not found", "NOT_FOUND");
  return job;
}

export class JobsService {
  constructor(
    private readonly db: PrismaClient,
    private readonly now = () => new Date(),
  ) {}

  async list(viewerId: string) {
    const jobs = await this.db.jobListing.findMany({
      where: {
        OR: [{ status: "open" }, { posterId: viewerId }, { claimedById: viewerId }],
      },
      include: jobInclude,
      orderBy: [{ createdAt: "desc" }],
      take: 100,
    });
    return jobs.map((job) => jobDto(job, viewerId));
  }

  async get(viewerId: string, jobId: string) {
    const job = await this.db.jobListing.findUnique({
      where: { id: jobId },
      include: jobInclude,
    });
    if (!job) throw new AppError(404, "Job listing not found", "NOT_FOUND");
    return jobDto(job, viewerId);
  }

  async create(posterId: string, input: JobInputData) {
    const created = await this.db.jobListing.create({
      data: {
        posterId,
        title: input.title,
        trade: input.trade,
        location: input.location,
        clientName: input.clientName,
        clientPhone: input.clientPhone,
        description: input.description,
        budget: input.budget,
        scheduledFor: normalizeDate(input.scheduledFor),
      },
      include: jobInclude,
    });
    return jobDto(created, posterId);
  }

  async edit(posterId: string, jobId: string, input: JobInputData) {
    return this.db.$transaction(async (tx) => {
      const current = await lockJob(tx, jobId);
      if (current.posterId !== posterId) {
        throw new AppError(403, "Only the artisan who posted this job can edit it", "FORBIDDEN");
      }
      if (current.status !== "open") {
        throw new AppError(409, "Only open job listings can be edited", "INVALID_STATE");
      }
      const updated = await tx.jobListing.update({
        where: { id: jobId },
        data: {
          title: input.title,
          trade: input.trade,
          location: input.location,
          clientName: input.clientName,
          clientPhone: input.clientPhone,
          description: input.description,
          budget: input.budget,
          scheduledFor: normalizeDate(input.scheduledFor),
        },
        include: jobInclude,
      });
      return jobDto(updated, posterId);
    });
  }

  async claim(claimerId: string, jobId: string) {
    return this.db.$transaction(async (tx) => {
      const current = await lockJob(tx, jobId);
      if (current.posterId === claimerId) {
        throw new AppError(400, "You cannot claim your own job listing", "SELF_CLAIM_NOT_ALLOWED");
      }
      if (current.status !== "open") {
        throw new AppError(409, "This job has already been claimed or closed", "JOB_UNAVAILABLE");
      }
      const updated = await tx.jobListing.update({
        where: { id: jobId },
        data: {
          status: "claimed",
          claimedById: claimerId,
          claimedAt: this.now(),
        },
        include: jobInclude,
      });
      return jobDto(updated, claimerId);
    });
  }

  async reopen(userId: string, jobId: string) {
    return this.db.$transaction(async (tx) => {
      const current = await lockJob(tx, jobId);
      const isPoster = current.posterId === userId;
      const isClaimer = current.claimedById === userId;
      if (!isPoster && !isClaimer) {
        throw new AppError(403, "You are not authorized to reopen this job", "FORBIDDEN");
      }
      if (current.status !== "claimed" && !(isPoster && current.status === "cancelled")) {
        throw new AppError(409, "This job cannot be reopened from its current status", "INVALID_STATE");
      }
      const updated = await tx.jobListing.update({
        where: { id: jobId },
        data: {
          status: "open",
          claimedById: null,
          claimedAt: null,
          completedAt: null,
        },
        include: jobInclude,
      });
      return jobDto(updated, userId);
    });
  }

  async complete(userId: string, jobId: string) {
    return this.db.$transaction(async (tx) => {
      const current = await lockJob(tx, jobId);
      if (current.posterId !== userId && current.claimedById !== userId) {
        throw new AppError(403, "Only the poster or assigned artisan can complete this job", "FORBIDDEN");
      }
      if (current.status !== "claimed") {
        throw new AppError(409, "Only claimed jobs can be marked completed", "INVALID_STATE");
      }
      const updated = await tx.jobListing.update({
        where: { id: jobId },
        data: {
          status: "completed",
          completedAt: this.now(),
        },
        include: jobInclude,
      });
      return jobDto(updated, userId);
    });
  }

  async cancel(posterId: string, jobId: string) {
    return this.db.$transaction(async (tx) => {
      const current = await lockJob(tx, jobId);
      if (current.posterId !== posterId) {
        throw new AppError(403, "Only the artisan who posted this job can cancel it", "FORBIDDEN");
      }
      if (current.status !== "open" && current.status !== "claimed") {
        throw new AppError(409, "This job is already closed", "INVALID_STATE");
      }
      const updated = await tx.jobListing.update({
        where: { id: jobId },
        data: { status: "cancelled" },
        include: jobInclude,
      });
      return jobDto(updated, posterId);
    });
  }
}
