import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.js";
import { env } from "./env.js";

// One bounded TCP pool per long-running Express process.
const adapter = new PrismaPg({
  connectionString: env.DATABASE_URL,
  max: env.DB_POOL_MAX,
  connectionTimeoutMillis: env.DB_TIMEOUT_MS,
  query_timeout: env.DB_TIMEOUT_MS,
  statement_timeout: env.DB_TIMEOUT_MS,
  idleTimeoutMillis: 30000,
});
export const prisma = new PrismaClient({ adapter, log: [] });
export async function checkDatabase(): Promise<void> {
  await prisma.$queryRaw`SELECT 1`;
}
export async function disconnectDatabase(): Promise<void> {
  await prisma.$disconnect();
}
