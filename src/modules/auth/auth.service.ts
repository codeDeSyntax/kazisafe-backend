import type { PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors.js";
import { digest, hashPassword, token, verifyPassword } from "./credentials.js";
import type { z } from "zod";
import type { registerInput } from "../safety/safety.schemas.js";

export const publicProfile = {
  id: true,
  name: true,
  email: true,
  phone: true,
  trade: true,
  status: true,
} as const;
export class AuthService {
  constructor(
    readonly db: PrismaClient,
    readonly now = () => new Date(),
  ) {}
  private credentials() {
    const access_token = token(),
      refresh_token = token();
    const access_token_expires_at = new Date(+this.now() + 30 * 60000);
    const refresh_token_expires_at = new Date(+this.now() + 30 * 86400000);
    return { access_token, refresh_token, access_token_expires_at, refresh_token_expires_at };
  }
  private sessionData(values: ReturnType<AuthService["credentials"]>) {
    return {
      accessHash: digest(values.access_token),
      refreshHash: digest(values.refresh_token),
      accessExpires: values.access_token_expires_at,
      refreshExpires: values.refresh_token_expires_at,
    };
  }
  async register(input: z.infer<typeof registerInput>) {
    const values = this.credentials();
    const { password, ...data } = input;
    await this.db.user.create({
      data: {
        ...data,
        passwordHash: await hashPassword(password),
        sessions: { create: this.sessionData(values) },
      },
    });
    return values;
  }
  async login(identifier: string, password: string) {
    const normalized = identifier.toLowerCase();
    const user = await this.db.user.findFirst({
      where: { OR: [{ email: normalized }, { phone: normalized }] },
    });
    // Run scrypt for unknown users too, so lookup misses do not skip password work.
    const valid = await verifyPassword(
      password,
      user?.passwordHash ?? "0".repeat(32) + ":" + "0".repeat(128),
    );
    if (!user || !valid || user.status !== "active")
      throw new AppError(401, "Invalid email/phone or password", "INVALID_CREDENTIALS");
    const values = this.credentials();
    await this.db.session.create({ data: { userId: user.id, ...this.sessionData(values) } });
    return values;
  }
  async authenticate(bearer: string | undefined) {
    if (!bearer?.startsWith("Bearer ") || bearer.length > 200)
      throw new AppError(401, "Sign in to continue", "UNAUTHENTICATED");
    const session = await this.db.session.findUnique({
      where: { accessHash: digest(bearer.slice(7)) },
      include: { user: { select: publicProfile } },
    });
    if (!session || session.accessExpires <= this.now() || session.user.status !== "active")
      throw new AppError(401, "Your session has expired", "SESSION_EXPIRED");
    return session;
  }
  async refresh(refreshToken: string) {
    const values = this.credentials();
    const result = await this.db.session.updateMany({
      where: {
        refreshHash: digest(refreshToken),
        refreshExpires: { gt: this.now() },
        user: { status: "active" },
      },
      data: this.sessionData(values),
    });
    if (result.count !== 1)
      throw new AppError(401, "Refresh token is invalid or expired", "SESSION_EXPIRED");
    return values;
  }
  async logout(sessionId: string) {
    await this.db.session.deleteMany({ where: { id: sessionId } });
  }
  async deleteAccount(userId: string, password: string) {
    const user = await this.db.user.findUniqueOrThrow({ where: { id: userId } });
    const verified = Boolean(
      password && user.passwordHash && (await verifyPassword(password, user.passwordHash)),
    );
    if (!verified)
      throw new AppError(
        401,
        "Re-authenticate to delete your account",
        "REAUTHENTICATION_REQUIRED",
      );
    await this.db.user.delete({ where: { id: userId } });
  }
}
