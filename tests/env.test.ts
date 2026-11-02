import { describe, expect, it } from "vitest";
import { parseEnvironment } from "../src/config/env.js";

const valid = { DATABASE_URL: "postgresql://test:test@localhost:5432/test" };
describe("environment validation", () => {
  it("requires a database URL without leaking supplied values", () => {
    expect(() => parseEnvironment({})).toThrow("DATABASE_URL");
    try {
      parseEnvironment({ DATABASE_URL: "secret" });
    } catch (error) {
      expect(String(error)).not.toContain("secret");
    }
    expect(() => parseEnvironment({ DATABASE_URL: "secret" })).toThrow("DATABASE_URL");
  });
  it("validates bounds, protocols, origins and Neon TLS", () => {
    for (const overrides of [
      { PORT: "0" },
      { TRUST_PROXY: "true" },
      { RATE_LIMIT_MAX: "-1" },
      { DATABASE_URL: "https://example.com" },
      { DATABASE_URL: "postgresql://test:test@ep-example.neon.tech/test" },
      { CORS_ORIGINS: "*" },
      { CORS_ORIGINS: "https://example.com/path" },
    ])
      expect(() => parseEnvironment({ ...valid, ...overrides })).toThrow();
  });
  it("applies typed defaults and parses origins", () => {
    const config = parseEnvironment({
      ...valid,
      CORS_ORIGINS: "https://a.example, https://b.example",
    });
    expect(config.PORT).toBe(4000);
    expect(config.TRUST_PROXY).toBe(0);
    expect(config.CORS_ORIGINS).toEqual(["https://a.example", "https://b.example"]);
  });
});
