import { pino } from "pino";
import { env } from "./env.js";

export const logger = pino({
  level: env.LOG_LEVEL,
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      'res.headers["set-cookie"]',
      "password",
      "token",
      "accessToken",
      "DATABASE_URL",
      "DIRECT_URL",
    ],
    censor: "[REDACTED]",
  },
  // Exception messages can contain SQL, credentials or input; retain class and stack frames.
  serializers: {
    err: (error: unknown) =>
      error instanceof Error
        ? {
            type: error.name,
            stack: error.stack
              ?.split("\n")
              .filter((line) => /^\s+at /.test(line))
              .join("\n"),
          }
        : { type: "UnknownError" },
  },
  ...(env.NODE_ENV === "development"
    ? { transport: { target: "pino-pretty", options: { colorize: true, singleLine: true } } }
    : {}),
});
