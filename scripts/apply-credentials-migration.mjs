import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { disconnectDatabase, prisma } from "../dist/config/database.js";

const name = "202610310003_credentials_only";
const sql = await readFile(new URL("../prisma/migrations/" + name + "/migration.sql", import.meta.url));
const checksum = createHash("sha256").update(sql).digest("hex");

try {
  const applied = await prisma.$queryRawUnsafe(
      'SELECT 1 FROM "_prisma_migrations" WHERE migration_name = $1 AND finished_at IS NOT NULL',
      name,
    );
  if (applied.length) {
    console.log(JSON.stringify({ migration: name, result: "already-applied" }));
  } else {
    const missingPasswords = await prisma.$queryRawUnsafe(
      'SELECT COUNT(*)::int AS count FROM "User" WHERE "passwordHash" IS NULL',
    );
    if (missingPasswords[0].count > 0)
      throw new Error("Credential migration refused: an account has no password");
    await prisma.$executeRawUnsafe('ALTER TABLE "User" ALTER COLUMN "passwordHash" SET NOT NULL');
    await prisma.$executeRawUnsafe('DROP TABLE "OAuthAttempt"');
    await prisma.$executeRawUnsafe('ALTER TABLE "User" DROP COLUMN "neonSubject"');
    await prisma.$executeRawUnsafe(
      'INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, logs, started_at, applied_steps_count) VALUES ($1, $2, CURRENT_TIMESTAMP, $3, NULL, CURRENT_TIMESTAMP, 1)',
      randomUUID(),
      checksum,
      name,
    );
    console.log(JSON.stringify({ migration: name, result: "applied" }));
  }
} finally {
  await disconnectDatabase();
}
