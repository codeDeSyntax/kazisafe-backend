import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../src/generated/prisma/client.js";

// Always an ephemeral local engine. This helper never reads DATABASE_URL.
export async function testDatabase() {
  const engine = await PGlite.create();
  const migrations = new URL("../../prisma/migrations/", import.meta.url);
  for (const directory of (await readdir(migrations)).filter((name) => /^\d/.test(name)).sort()) {
    await engine.exec(await readFile(new URL(directory + "/migration.sql", migrations), "utf8"));
  }
  const socket = new PGLiteSocketServer({ db: engine, port: 0, host: "127.0.0.1" });
  await socket.start();
  const db = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        "postgresql://postgres:postgres@" + socket.getServerConn() + "/postgres?sslmode=disable",
      max: 1,
    }),
  });
  return {
    db,
    async close() {
      await db.$disconnect();
      await socket.stop();
      await engine.close();
    },
  };
}
