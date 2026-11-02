import "dotenv/config";
import { z } from "zod";

const dbUrl = z.url().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    ["postgres:", "postgresql:"].includes(url.protocol) &&
    (!url.hostname.endsWith(".neon.tech") ||
      ["require", "verify-full"].includes(url.searchParams.get("sslmode") ?? ""))
  );
}, "Expected PostgreSQL URL; Neon requires TLS");

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  CORS_ORIGINS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean),
    )
    .pipe(
      z.array(
        z
          .url()
          .refine(
            (v) =>
              URL.canParse(v) &&
              ["http:", "https:"].includes(new URL(v).protocol) &&
              new URL(v).origin === v,
          ),
      ),
    ),
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().max(2147483647).default(900000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(100),
  BODY_LIMIT_BYTES: z.coerce.number().int().positive().default(102400),
  DB_POOL_MAX: z.coerce.number().int().positive().max(100).default(5),
  DB_TIMEOUT_MS: z.coerce.number().int().positive().max(30000).default(5000),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().max(120000).default(15000),
  DATABASE_URL: dbUrl,
  NOTIFICATIONS_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  EXPO_ACCESS_TOKEN: z.string().min(1).optional(),
  CHECKIN_GRACE_MS: z.coerce.number().int().min(0).max(3600000).default(60000),
  WORKER_POLL_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
});
export type Environment = z.infer<typeof envSchema>;
export function parseEnvironment(input: NodeJS.ProcessEnv): Environment {
  const result = envSchema.safeParse(input);
  if (!result.success) {
    throw new Error(
      "Invalid environment configuration: " +
        [...new Set(result.error.issues.map((issue) => issue.path.join(".")))].join(", "),
    );
  }
  return result.data;
}
export const env = parseEnvironment(process.env);
