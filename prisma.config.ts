import "dotenv/config";
import { defineConfig } from "prisma/config";

function migrationUrl() {
  if (process.env.DIRECT_URL) return process.env.DIRECT_URL;
  if (!process.env.DATABASE_URL) return "";
  if (!URL.canParse(process.env.DATABASE_URL))
    throw new Error("Invalid DATABASE_URL configuration");
  const url = new URL(process.env.DATABASE_URL);
  // Neon uses the same database/credentials at its direct endpoint; no secret is rewritten.
  if (url.hostname.endsWith(".neon.tech")) url.hostname = url.hostname.replace("-pooler.", ".");
  url.searchParams.delete("pgbouncer");
  return url.toString();
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  // Generation needs no credentials; migration commands fail if this is absent.
  datasource: { url: migrationUrl() },
});
