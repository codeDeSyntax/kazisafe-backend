import { disconnectDatabase, prisma } from "../dist/config/database.js";

try {
  const migrations = await prisma.$queryRawUnsafe(
    'SELECT migration_name, finished_at IS NOT NULL AS applied FROM "_prisma_migrations" ORDER BY started_at',
  );
  const columns = await prisma.$queryRawUnsafe(
    "SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'User' AND column_name IN ('passwordHash', 'neonSubject') ORDER BY column_name",
  );
  const tables = await prisma.$queryRawUnsafe(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'OAuthAttempt'",
  );
  console.log(JSON.stringify({ migrations, columns, oauthTableExists: tables.length > 0 }));
} finally {
  await disconnectDatabase();
}
