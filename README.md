# KaziSafe safety backend

Express 5, strict TypeScript, Prisma 7 and Neon PostgreSQL for the artisan safety app. Use pnpm 10 and Node 22.12+ (Node 24 LTS is the deployment target). See the [verified requirements audit](../docs/backend-requirements-audit.md).

## Setup and database

```sh
pnpm install --frozen-lockfile
# Copy .env.example to .env and configure DATABASE_URL.
pnpm db:generate
pnpm db:validate
pnpm db:deploy
pnpm dev
# In a second terminal:
pnpm worker:dev
```

PowerShell can use pnpm.cmd when its execution policy blocks pnpm.ps1. Preserve the existing .env; never commit credentials. The configured Neon database has both committed migrations applied. No sample accounts or safety records were inserted by the audit.

After building, pnpm db:check performs a read-only runtime connection, table, migration and readiness check against the configured database.

Runtime DATABASE_URL uses a pooled Neon connection with TLS. Prisma CLI uses DIRECT_URL when supplied, otherwise derives Neon's direct hostname from DATABASE_URL. The two migrations create eleven application tables for users, sessions, contacts, visits, selected visit contacts, GPS samples, check-ins, alerts, device registrations, delivery attempts and OAuth handoffs. They do not manage Neon's own auth schema.

Create future migrations on a separate development branch with pnpm db:migrate --name description, review SQL, then use pnpm db:deploy in the release job. Never reset the shared database or use db push for releases. A partial unique index enforces one active visit per artisan.

## Neon Google sign-in

This implementation targets **Neon Auth with Managed Better Auth**, using @neon/neon-js in a backend-served browser page. It does not target the legacy Stack Auth integration.

1. Enable Neon Auth on the intended branch and enable its Google provider.
2. Copy the public Auth URL from Neon Console into .env as NEON_AUTH_BASE_URL. This URL is separate from the PostgreSQL DATABASE_URL.
3. Add the backend's public HTTPS browser origin to Neon Auth's trusted origins. The browser callback is /api/v1/auth/neon/browser/:attemptId?complete=1 on that origin. Use a stable HTTPS development tunnel when testing on a device.
4. For web, add the frontend's exact origin to backend CORS_ORIGINS. /auth-complete is the only allowed web app return path.
5. Restart the backend. Use Continue with Google, or sign in with a password and use Profile > Link Google.

Google's development credentials can be managed by Neon. Production provider credential requirements are configured in the Neon Console, not as a secret in the mobile app. See [Neon OAuth setup](https://neon.com/docs/auth/guides/setup-oauth).

The app creates a random PKCE verifier, opens the backend's browser page, and receives only a short-lived one-time code through kazisafe://auth-complete. The browser uses Neon's official Google flow. The backend verifies the signed Neon JWT through its JWKS, including issuer, audience, expiry and verified email, and exchanges the bound code for application tokens. Browser state is HTTP-only; the code expires after 60 seconds and is single-use. Existing accounts require authenticated explicit linking.

Neon's SDK is browser-oriented; this browser-to-native bridge is application code, not a claim of a native Neon SDK. Its state/PKCE/JWT paths are tested in isolation. Completing Google OAuth and cookies across actual Neon/Google/Android browser origins still needs the configured Auth URL and an interactive device test. If the Console instead shows Stack Auth, use the matching Stack integration rather than configuring this verifier against it.

## Safety behavior

All feature routes require a bearer application session except registration/login/refresh and the state-bound Neon handoff. Success is plain JSON; errors use {error:{code,message,requestId,details?}}. Mobile adapters validate those responses.

- Credentials use salted scrypt. Opaque access/refresh tokens are hashed in PostgreSQL. Access lasts 30 minutes; refresh lasts 30 days and rotates once. Logout revokes the session and its devices.
- Visits are owner-scoped, transactional and limited to one active visit. Terminal states stop location ingestion and check-in scheduling.
- Contacts require secret invitation acceptance and separate recipient consent. Owner requests and recipient consent must both permit access; revocation is enforced on subsequent reads/dispatches.
- GPS validates coordinate bounds, accuracy, capture time and active sharing. Reads include sample age. SOS snapshots identity, event time and latest available GPS, or null when unavailable.
- SOS idempotency, alert creation and delivery outbox writes are persistent. A server worker processes check-ins/late returns with a default 60-second grace period and recovers persisted work after restart.
- Delivery retries use leases, bounded exponential backoff and provider receipts. Queued, provider-accepted and human-acknowledged are distinct states. Push bodies contain a generic message and alert ID; full information requires recipient authorization.

Default retention: raw GPS seven days, alerts/delivery history ninety days; expired sessions and OAuth attempts are removed. Alert GPS snapshots therefore follow alert retention. Limit lists to the latest 100 records. Review retention against the project's consent requirements before deployment.

## Notification worker

NOTIFICATIONS_ENABLED defaults to false. Set true only after configuring the Expo/EAS project and Android FCM credentials, registering recipient devices from Profile, and confirming permissions. Set private EXPO_ACCESS_TOKEN when Expo push security requires it. Run both the HTTP server and worker:

```sh
pnpm build
pnpm start
# Separate process:
pnpm worker
```

WORKER_POLL_MS defaults to 10000; CHECKIN_GRACE_MS defaults to 60000. A disabled provider leaves events pending and is disclosed in the mobile UI. No registered device is a retryable condition. A provider receipt means provider acceptance, not proof that the person saw the message. Recipients acknowledge through Safety circle. No SMS or emergency-service integration is configured.

## Routes

All feature paths below use /api/v1.

| Area        | Routes                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------ |
| Health      | GET /health and GET /ready (outside API prefix)                                            |
| Accounts    | POST /auth/register, /auth/login, /auth/token/refresh, /auth/logout; GET/PATCH/DELETE /me  |
| Neon        | POST /auth/neon/start, /complete, /exchange; GET /auth/neon/browser/:id and /browser.js    |
| State       | GET /state, /profile, /contacts, /visits, /alerts                                          |
| Contacts    | POST /contacts; PATCH/DELETE /contacts/:id; POST /contacts/:id/invite, /invitations/accept |
| Visits      | POST /visits; GET/PATCH /visits/:id; POST /visits/:id/start, /check-in, /complete, /cancel |
| Location    | PATCH /visits/:id/location-sharing; POST /visits/:id/locations; GET /visits/:id/location   |
| Recipients  | GET /shared; PATCH /shared/contacts/:id/consent; POST /shared/deliveries/:id/acknowledge   |
| SOS/devices | POST /alerts/sos (Idempotency-Key required); POST/DELETE /devices                          |

MFA is explicitly disabled; its compatibility endpoint returns 400. Forgotten-password recovery is not implemented. The original validation/echo route remains a foundation diagnostic.

## Operations and verification

```sh
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test
pnpm audit:requirements
pnpm test:smoke
```

The audit builds fresh code, uses disposable local PGlite PostgreSQL with all migrations, executes actual mobile API/session parsers and fake push responses, and fails if an assertion fails. It never writes to Neon or sends real notifications. The 36 backend tests additionally exercise signed JWT validation, handoff expiry, PKCE, replay rejection, linking, safe HTTP behavior and configuration.

Use HTTPS ingress, restricted database credentials, separate readiness/liveness probes and process supervision for both server and worker. Set TRUST_PROXY only to the actual trusted hop count; CORS is not authorization. Logs exclude sensitive headers, payloads, paths and query strings. Pool size defaults to five per process; include workers and replicas when budgeting connections. API quotas are per-process: GPS, SOS and ordinary calls have independent budgets. Shared limits are required before horizontal scaling.

Build with development dependencies; ship dist plus production dependencies. dist/auth-browser.js is generated by build:browser and must be shipped. Do not include .env in an image. Graceful shutdown and multi-replica contention must be verified in the deployment environment; local PGlite tests do not measure Neon capacity or Android behavior.
