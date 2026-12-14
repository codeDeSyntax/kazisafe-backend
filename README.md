# Concomp — Artisan Safety Backend Server

The **Concomp Backend** is an enterprise-grade REST API server built with **Node.js**, **Express 5**, **Prisma 7 ORM**, and **Neon PostgreSQL**. It acts as the 24/7 central guardian for artisans, managing user credentials, visit lifecycles, GPS location ingestion, emergency SOS dispatch, and automated escalation workers for missed check-ins.

---

## 1. Backend Server Architecture

The backend architecture is structured into modular layers running on a cloud Node.js runtime:

```mermaid
flowchart TD
    subgraph Ingress_Layer["1. Ingress & Process Entry Layer"]
        HttpEntry["server.ts\n(HTTP Server · Port 4000 · Graceful Shutdown)"]
        WorkerEntry["worker.ts\n(Background Escalation Daemon)"]
    end

    subgraph Security_Layer["2. Gateway, Security & Middleware Pipeline"]
        Helmet["Security Headers (Helmet) & CORS Policy"]
        Logger["Structured Tracing Logger (Pino HTTP)"]
        RateLimits["Independent Rate Limiters\n• GPS Stream: 6,000 / 15m\n• SOS Emergencies: 100 / 1h\n• Auth: 30 / 15m · Register: 5s dev / 1h prod"]
        ErrorMiddleware["Centralized Error Handler\n(Zod validation issue extraction & AppError)"]
    end

    subgraph Route_Layer["3. API Routing & Controller Layer"]
        AuthRoutes["/api/v1/auth/*\n(register, login, refresh, logout)"]
        SafetyRoutes["/api/v1/visits & /api/v1/me\n(visits, check-ins, locations, circle)"]
        SosRoutes["/api/v1/alerts/sos\n(idempotent emergency broadcast)"]
        HealthRoutes["/health & /ready\n(Kubernetes/Cloud liveness & readiness)"]
    end

    subgraph Domain_Services["4. Core Domain Services & Business Rules"]
        AuthService["AuthService\n• Scrypt password key derivation\n• Opaque access (30m) & refresh (30d) tokens"]
        SafetyService["SafetyService\n• Enforce 1 active visit limit\n• Dual-consent contact verification\n• Location sample bounding & validation"]
    end

    subgraph Background_Worker["5. Safety Escalation Engine (Watchdog)"]
        Poller["safety.worker.ts\n(Polls database every 10 seconds for overdue visits)"]
        Outbox["Delivery Outbox & Retry Engine\n(Exponential backoff with delivery leases)"]
        PushGateway["Push Gateway\n(Dispatches alerts via Expo Push Service API)"]
    end

    subgraph Data_Layer["6. Data Persistence Layer"]
        PrismaORM["Prisma 7 ORM & @prisma/adapter-pg\n(Type-safe query engine & bounded socket pool)"]
        PostgresDB[("Neon Cloud PostgreSQL Database\n(11 relational tables with foreign keys)")]
    end

    Ingress_Layer --> Security_Layer
    Security_Layer --> Route_Layer
    Route_Layer --> Domain_Services
    Domain_Services --> Data_Layer
    Background_Worker --> Data_Layer
    Poller --> Outbox
    Outbox --> PushGateway
```

---

## 2. Directory & File Structure (With Inline Explanations)

Below is the complete file organization of the backend server with **inline explanations** detailing what each folder and its files do:

```
concompBackend/
│
├── prisma/                          # Database Definition & Migration Subsystem
│   Collectively defines the PostgreSQL schema, relational models, and applied migration history.
│   ├── schema.prisma                # Definitive Prisma blueprint defining 11 models:
│   │                                # • User: Artisan credentials, trade, phone, status.
│   │                                # • Session: Access/refresh token hashes, expiration times.
│   │                                # • Contact: Trusted contacts with dual-consent flags (alerts/location).
│   │                                # • Visit: Work visit details, client info, appointment & return times.
│   │                                # • LocationSample: GPS coordinate breadcrumb history.
│   │                                # • CheckIn: Confirmed check-in timestamps.
│   │                                # • Alert: SOS triggers and automated missed-check-in records.
│   │                                # • Delivery: Push notification delivery outbox and attempt tracking.
│   │                                # • Device: Registered mobile hardware push tokens.
│   └── migrations/                  # Version-controlled SQL migration scripts applied to Neon PostgreSQL
│       ├── 202610310001_safety/     # Baseline table creation (users, visits, contacts, alerts, locations).
│       ├── 202610310002_neon_auth/  # OAuth tables and session token support.
│       └── 202610310003_credentials/# Cryptographic key derivation and security indexes.
│
├── src/                             # Backend Application Source Code (TypeScript)
│   ├── app.ts                       # Express Application Factory: Configures Helmet security headers, CORS, body parsers, rate limits, routes, and error middleware.
│   ├── server.ts                    # HTTP Network Entry Point: Binds to Port 4000, manages TCP keep-alive, and orchestrates graceful shutdown.
│   ├── worker.ts                    # Dedicated Safety Watchdog Entry Point: Runs the independent background escalation daemon.
│   │
│   ├── config/                      # Infrastructure & Runtime Configuration
│   │   Collectively initializes database pooling, validates environment variables, and configures logging.
│   │   ├── env.ts                   # Zod-validated environment config: Validates DATABASE_URL, PORT, timeouts, and rate-limit settings on boot.
│   │   ├── database.ts              # PrismaPg adapter pool: Connects to Neon PostgreSQL with bounded TCP connections and 15s timeout for cold starts.
│   │   └── logger.ts                # Pino high-performance structured JSON logging with unique X-Request-Id correlation.
│   │
│   ├── middleware/                  # Request Pipeline Middleware
│   │   Collectively guards incoming HTTP requests against abuse, invalid formats, and unexpected errors.
│   │   ├── rate-limit.ts            # Rate limiting factory: Supports isolated budget windows per route.
│   │   ├── error-handler.ts         # Centralized error interceptor: Extracts Zod validation issues into human-readable messages and maps AppErrors.
│   │   └── validate.ts              # Schema validation middleware for query params and URL route parameters.
│   │
│   ├── modules/                     # Domain-Driven Backend Services
│   │   │
│   │   ├── auth/                    # Identity, Credentials & Sessions
│   │   │   Collectively protects artisan accounts and session tokens using cryptography.
│   │   │   ├── auth.service.ts      # Scrypt password key derivation, session creation, rotating refresh tokens, and authentication verification.
│   │   │   └── credentials.ts       # Generates secure random 256-bit tokens and computes SHA-256 digests.
│   │   │
│   │   ├── safety/                  # Core Artisan Safety Domain
│   │   │   Collectively manages work visits, contact permissions, GPS logging, and emergency SOS alerts.
│   │   │   ├── safety.routes.ts     # REST endpoints: POST /visits, POST /visits/:id/locations, POST /alerts/sos, PATCH /me. Assigns isolated rate limits.
│   │   │   ├── safety.schemas.ts    # Zod schemas: Validates phone numbers (local & international), 12+ character passwords, and ISO date ranges.
│   │   │   └── safety.service.ts    # Safety business logic: Enforces 1 active visit per artisan, verifies dual-consent contact authorization, logs GPS samples, and idempotently dispatches SOS.
│   │   │
│   │   ├── notifications/           # Alert Dispatch & Escalation Watchdog
│   │   │   Collectively handles push notification delivery and automated emergency escalations.
│   │   │   ├── push.gateway.ts      # HTTP client for Expo Push Service API: Dispatches high-priority push notifications to Android/iOS devices.
│   │   │   └── safety.worker.ts     # Autonomous Background Worker: Polls database every 10s for overdue visits; creates missed_checkin alerts and retries delivery outbox.
│   │   │
│   │   ├── health/                  # System Monitoring & Cloud Readiness Probes
│   │   │   Collectively provides liveness and readiness endpoints for cloud hosting (Render/Railway/Kubernetes).
│   │   │   └── health.routes.ts     # GET /health (liveness probe) and GET /ready (database connection readiness probe).
│   │   │
│   │   └── validation/              # Diagnostic validation endpoints for automated test harnesses.
│   │       ├── validation.controller.ts
│   │       ├── validation.routes.ts
│   │       ├── validation.schema.ts
│   │       └── validation.service.ts
│   │
│   ├── shared/                      # Cross-Domain Shared Utilities
│   │   └── errors.ts                # Custom AppError class with HTTP status code, internal error code, and client message.
│   │
│   └── generated/prisma/            # Auto-generated type-safe Prisma client and query builder.
│
├── tests/                           # Vitest Automated Test Suite
│   ├── app.test.ts                  # Tests liveness/readiness, security headers, rate limits, and 404 handlers.
│   ├── env.test.ts                  # Tests environment variable parsing and invalid configuration rejections.
│   ├── safety.integration.test.ts   # End-to-end integration tests for registration, visits, check-ins, GPS, and alerts.
│   └── support/                     # In-memory database mocks and test harnesses.
│
├── scripts/                         # Maintenance & Health Check Scripts
│   ├── check-database.mjs           # Performs read-only connection, table, and migration check against Neon PostgreSQL.
│   ├── audit-requirements.mjs       # End-to-end requirement audit runner.
│   └── smoke.mjs                    # Production deployment sanity test.
│
├── .env.example                     # Environment variable template.
├── package.json                     # Backend dependencies, build scripts, and test runners.
└── tsconfig.json                    # Strict TypeScript compiler options.
```

---

## 3. What Each Folder & Its Files Collectively Do

### `prisma/` — Database Schema & Migrations
* **What it does collectively:** Defines the entire relational database structure and keeps track of every structural database change over time.
* **Key files:**
  * `schema.prisma`: The master blueprint defining 11 models:
    * `User`: Artisan profile, phone, trade, password hash.
    * `Session`: Access & refresh token hashes, expiration timestamps.
    * `Contact`: Trusted contact records with dual-consent flags (`receiveAlerts`, `shareLocation`).
    * `Visit`: Work visit with client info, appointment time, return time, and check-in intervals.
    * `LocationSample`: GPS coordinate history (latitude, longitude, accuracy, timestamp).
    * `CheckIn`: Timestamped records proving the artisan confirmed their safety.
    * `Alert`: SOS triggers and automated missed-check-in emergency alerts.
    * `Delivery`: Outbox queue tracking push notification delivery attempts to contacts.
    * `Device`: Registered mobile hardware push tokens.
  * `migrations/`: Version-controlled SQL scripts applied safely to Neon PostgreSQL.

### `src/config/` — Infrastructure & Database Connectivity
* **What it does collectively:** Loads and verifies environment settings, initializes structured logging, and establishes the database connection.
* **Key files:**
  * `env.ts`: Ensures the server refuses to start if critical settings (like `DATABASE_URL` or `PORT`) are missing or invalid.
  * `database.ts`: Instantiates the `@prisma/adapter-pg` connection pool with bounded TCP sockets and configurable timeouts (15s) to handle Neon serverless compute spin-ups.
  * `logger.ts`: Configures high-performance `pino` JSON logging with request tracing IDs.

### `src/middleware/` — Security, Rate Limiting & Validation
* **What it does collectively:** Intercepts incoming HTTP requests to ensure they are safe, within rate limits, and formatted correctly before reaching business logic.
* **Key files:**
  * `error-handler.ts`: Converts unhandled exceptions and Zod validation errors into clean, informative JSON responses (`{ error: { code, message, requestId, details } }`).
  * `rate-limit.ts`: Protects the server from abuse. In development, limits reset in 5 seconds to facilitate testing.
  * `validate.ts`: Enforces schema checks on query strings, route parameters, and request bodies.

### `src/modules/auth/` — Identity & Credential Management
* **What it does collectively:** Protects artisan accounts using cryptography.
* **Key files:**
  * `credentials.ts`: Uses `scrypt` password hashing with per-user cryptographic salts. Generates cryptographically random 256-bit access and refresh tokens.
  * `auth.service.ts`: Verifies logins, handles token rotation (revoking old refresh tokens upon use), and cleans up expired sessions.

### `src/modules/safety/` — The Core Safety Engine
* **What it does collectively:** Handles everything related to work visits, contact permissions, GPS logging, and emergency SOS alerts.
* **Key files:**
  * `safety.routes.ts`: Maps HTTP endpoints like `POST /visits`, `POST /visits/:id/locations`, `POST /alerts/sos`, and assigns isolated rate-limiting budgets so high-volume GPS updates can never exhaust the SOS quota.
  * `safety.schemas.ts`: Validates input data with flexible phone patterns (allowing local numbers like `0201234567` or international numbers like `+233...`) and strict 12+ character passwords.
  * `safety.service.ts`: Implements critical safety business rules:
    * Enforces that an artisan can only have **one active visit** at a time.
    * Requires **dual consent** before location data is revealed to contacts.
    * Deduplicates emergency SOS broadcasts via idempotent request keys.

### `src/modules/notifications/` — Push Notifications & Escalation Worker
* **What it does collectively:** Alerts human contacts when danger occurs or when an artisan fails to check in on time.
* **Key files:**
  * `push.gateway.ts`: Sends formatted push notifications to Android/iOS devices via the Expo Push Service API.
  * `safety.worker.ts`: An independent background daemon that polls the database every 10 seconds. If an active visit's check-in deadline plus grace period has passed with no check-in, the worker automatically generates a `missed_checkin` alert and dispatches it to trusted contacts.

---

## 4. Complete API Specification (Endpoints, Parameters & Responses)

All endpoints are mounted under `/api/v1` (with the exception of `/health` and `/ready`). Protected routes require a Bearer access token: `Authorization: Bearer <access_token>`.

### Group 1: Authentication & Account Management

#### 1. `POST /api/v1/auth/register`
* **Purpose:** Registers a new artisan account and automatically creates an initial active session.
* **Authentication:** Public (No token required).
* **Rate Limit:** 5 requests / hour (Production) | 100 requests / 5 seconds (Development).
* **Request Body (JSON):**
  * `name` (string, required): Full name (2–100 chars).
  * `email` (string, required): Valid email address (lowercased, max 254 chars).
  * `phone` (string, required): Phone number (7–30 chars, e.g. `0201234567` or `+233201234567`).
  * `trade` (string, required): Trade title (2–80 chars, e.g., `Carpenter`, `Plumber`).
  * `password` (string, required): Password (12–128 characters).
* **Success Response (200 OK):**
  ```json
  {
    "access_token": "string (valid 30 mins)",
    "refresh_token": "string (valid 30 days)",
    "access_token_expires_at": "ISO8601",
    "refresh_token_expires_at": "ISO8601"
  }
  ```
* **Error Codes:** `400 VALIDATION_ERROR` (invalid field), `409 CONFLICT` (email or phone already registered).

#### 2. `POST /api/v1/auth/login`
* **Purpose:** Authenticates an artisan using their email or phone number and password.
* **Authentication:** Public.
* **Rate Limit:** 30 requests / 15 minutes.
* **Request Body (JSON):**
  * `identifier` (string, required): Email address or phone number (3–254 chars).
  * `password` (string, required): Plaintext password (1–128 chars).
* **Success Response (200 OK):** Returns `{ access_token, refresh_token, access_token_expires_at, refresh_token_expires_at }`.
* **Error Codes:** `401 INVALID_CREDENTIALS` (wrong password or user not found).

#### 3. `POST /api/v1/auth/token/refresh`
* **Purpose:** Exchanges a valid refresh token for a brand new access token and rotating refresh token.
* **Authentication:** Public (Uses refresh token body).
* **Request Body (JSON):**
  * `refresh_token` (string, required): Active refresh token (32–200 chars).
* **Success Response (200 OK):** Returns fresh pair of `{ access_token, refresh_token, access_token_expires_at, refresh_token_expires_at }`.
* **Error Codes:** `401 SESSION_EXPIRED` (invalid or already used refresh token).

#### 4. `POST /api/v1/auth/logout`
* **Purpose:** Revokes the current session and unregisters associated device tokens.
* **Authentication:** Required (`Bearer <access_token>`).
* **Success Response (200 OK):** `{ "ok": true }`.

#### 5. `GET /api/v1/me`
* **Purpose:** Returns the authenticated artisan's user profile.
* **Authentication:** Required.
* **Success Response (200 OK):**
  ```json
  {
    "id": "UUID",
    "name": "Kwame Mensah",
    "email": "kwame@example.com",
    "phone": "0209184754",
    "trade": "Electrician",
    "status": "active"
  }
  ```

#### 6. `PATCH /api/v1/me`
* **Purpose:** Updates artisan profile details (name, phone, trade).
* **Authentication:** Required.
* **Request Body (JSON):**
  * `name` (string, required): 2–100 chars.
  * `phone` (string, required): 7–30 chars.
  * `trade` (string, required): 2–80 chars.
* **Success Response (200 OK):** Returns updated user profile.

#### 7. `DELETE /api/v1/me`
* **Purpose:** Permanently deletes the artisan's account, visits, and contacts.
* **Authentication:** Required.
* **Request Body (JSON):** `{ "password": "current_password" }`.
* **Success Response (200 OK):** `{ "ok": true }`.

---

### Group 2: Work-Visit Lifecycle Management

#### 8. `GET /api/v1/visits`
* **Purpose:** Retrieves all planned, active, completed, and cancelled visits for the artisan.
* **Authentication:** Required.
* **Success Response (200 OK):** Array of Visit objects sorted by creation date.

#### 9. `POST /api/v1/visits`
* **Purpose:** Plans and registers a new upcoming work visit.
* **Authentication:** Required.
* **Request Body (JSON):**
  * `clientName` (string, required): Client's name (2–100 chars).
  * `clientPhone` (string, optional): Client's phone number (max 25 chars).
  * `destination` (string, required): Destination address/landmark (5–300 chars).
  * `work` (string, required): Description of work (2–300 chars).
  * `appointment` (string, required): ISO datetime (e.g. `2026-11-15T10:00:00.000Z`).
  * `expectedReturn` (string, required): ISO datetime (must be strictly after appointment).
  * `intervalMinutes` (integer, required): Check-in frequency in minutes (15, 30, or 60).
  * `contactIds` (array of UUIDs, optional): Selected trusted contact IDs (max 20).
* **Success Response (200 OK):** Returns `{ "id": "UUID", "status": "planned", ... }`.
* **Error Codes:** `400 INVALID_RETURN` (return time not in the future or before appointment).

#### 10. `GET /api/v1/visits/:id`
* **Purpose:** Fetches full details of a specific visit, including next check-in deadline and contact statuses.
* **Parameters:** `id` (URL path parameter: Visit UUID).
* **Success Response (200 OK):** Complete Visit object.

#### 11. `PATCH /api/v1/visits/:id`
* **Purpose:** Edits a visit while it is still in the `planned` state.
* **Parameters:** `id` (URL path parameter: Visit UUID).
* **Request Body:** Same fields as `POST /visits`.
* **Error Codes:** `409 INVALID_VISIT_STATE` (cannot edit once already active or completed).

#### 12. `POST /api/v1/visits/:id/start`
* **Purpose:** Transitions a planned visit to `active`. Starts the safety check-in countdown.
* **Safety Rule:** Rejects if the artisan already has another visit in `active` status.
* **Success Response (200 OK):** `{ "ok": true }` (Sets `status: "active"`, `startedAt: now`, and `nextCheckIn`).

#### 13. `POST /api/v1/visits/:id/check-in`
* **Purpose:** Artisan confirms their safety. Advances `nextCheckIn` by `intervalMinutes` and resets overdue state.
* **Safety Rule:** Visit must be currently `active`.
* **Success Response (200 OK):** `{ "ok": true }`.

#### 14. `POST /api/v1/visits/:id/complete`
* **Purpose:** Confirms safe completion of work. Transitions status to `completed`, disables GPS location tracking, and disarms check-in timers.
* **Success Response (200 OK):** `{ "ok": true }`.

#### 15. `POST /api/v1/visits/:id/cancel`
* **Purpose:** Cancels a planned or active visit.
* **Success Response (200 OK):** `{ "ok": true }`.

---

### Group 3: GPS Location Tracking

#### 16. `PATCH /api/v1/visits/:id/location-sharing`
* **Purpose:** Explicitly toggles live location sharing on an active visit.
* **Request Body (JSON):** `{ "enabled": boolean }`.
* **Success Response (200 OK):** `{ "ok": true }`.

#### 17. `POST /api/v1/visits/:id/locations`
* **Purpose:** Ingests live GPS coordinate breadcrumbs during an active visit with location enabled.
* **Rate Limit:** **6,000 requests / 15 minutes** (Isolated budget for continuous location streaming).
* **Request Body (JSON):**
  * `latitude` (float, required): -90.0 to 90.0.
  * `longitude` (float, required): -180.0 to 180.0.
  * `accuracy` (float, required): Estimated horizontal accuracy in meters (0 to 10,000).
  * `recordedAt` (string, required): ISO datetime of the device sensor reading.
* **Success Response (200 OK):** `{ "ok": true }`.
* **Error Codes:** `409 INVALID_VISIT_STATE` (visit not active or location sharing not enabled).

#### 18. `GET /api/v1/visits/:id/location`
* **Purpose:** Returns the latest authorized GPS coordinate sample and its age in seconds.
* **Success Response (200 OK):**
  ```json
  {
    "latitude": 5.6037,
    "longitude": -0.1870,
    "accuracy": 12.4,
    "recordedAt": "2026-11-15T14:22:00.000Z",
    "ageSeconds": 35
  }
  ```

---

### Group 4: Emergency SOS & Alerts

#### 19. `POST /api/v1/alerts/sos`
* **Purpose:** High-priority distress call. Immediately creates an emergency alert with current location snapshot and queues outbox notifications.
* **Rate Limit:** **100 requests / hour** (Decoupled emergency quota).
* **Request Headers:**
  * `Idempotency-Key` (string, required): 16–100 alphanumeric key (prevents duplicate alerts on mobile retry).
* **Success Response (200 OK):**
  ```json
  {
    "id": "UUID",
    "kind": "sos",
    "time": "ISO8601",
    "artisan": "Kwame Mensah",
    "location": { "latitude": 5.6037, "longitude": -0.1870, "accuracy": 12.4 }
  }
  ```

#### 20. `GET /api/v1/alerts`
* **Purpose:** Lists recent emergency alerts (SOS, missed check-ins, late returns) and their delivery statuses to contacts.
* **Success Response (200 OK):** Array of Alert objects with recipient acknowledgments.

---

### Group 5: Trusted Contacts & Circle Permissions

#### 21. `GET /api/v1/contacts`
* **Purpose:** Lists all trusted contacts added by the artisan with their permission toggles.
* **Success Response (200 OK):** Array of Contact objects (`name`, `phone`, `relationship`, `receiveAlerts`, `shareLocation`, `acceptedAt`).

#### 22. `POST /api/v1/contacts`
* **Purpose:** Adds a new person to the artisan's trusted circle.
* **Request Body (JSON):**
  * `name` (string, required): 2–100 chars.
  * `phone` (string, required): Contact's phone number.
  * `relationship` (string, required): e.g., `Sister`, `Friend`, `Colleague`.
  * `receiveAlerts` (boolean, default: false).
  * `shareLocation` (boolean, default: false).
* **Success Response (200 OK):** Returns `{ "id": "UUID", "invitation": "7-char-secret-code" }`.

#### 23. `PATCH /api/v1/contacts/:id`
* **Purpose:** Artisan updates what they are willing to share with this contact (`receiveAlerts`, `shareLocation`).
* **Request Body (JSON):** `{ "receiveAlerts"?: boolean, "shareLocation"?: boolean }`.

#### 24. `POST /api/v1/contacts/:id/invite`
* **Purpose:** Generates a new 7-day secret invitation code for an unaccepted contact.
* **Success Response (200 OK):** `{ "invitation": "string", "expiresAt": "ISO8601" }`.

#### 25. `DELETE /api/v1/contacts/:id`
* **Purpose:** Removes a trusted contact and revokes all active location/alert permissions.
* **Success Response (200 OK):** `{ "ok": true }`.

#### 26. `POST /api/v1/invitations/accept`
* **Purpose:** A contact enters the secret invitation code to accept the relationship and set their own consent toggles.
* **Request Body (JSON):**
  * `invitation` (string, required): 32–100 char token.
  * `consentAlerts` (boolean, required): Whether contact agrees to receive emergency alerts.
  * `consentLocation` (boolean, required): Whether contact agrees to receive GPS location data.
* **Success Response (200 OK):** `{ "accepted": true }`.

#### 27. `GET /api/v1/shared`
* **Purpose:** Allows a user to inspect artisans who have added them as a trusted contact.
* **Success Response (200 OK):** List of reciprocal artisan relationships.

#### 28. `PATCH /api/v1/shared/contacts/:id/consent`
* **Purpose:** Recipient modifies their own consent settings for an artisan.
* **Request Body (JSON):** `{ "consentAlerts": boolean, "consentLocation": boolean }`.

#### 29. `POST /api/v1/shared/deliveries/:id/acknowledge`
* **Purpose:** Contact confirms they have received and seen an emergency alert notification.
* **Success Response (200 OK):** `{ "acknowledged": true }`.

---

### Group 6: Device Push Tokens & System Probes

#### 30. `POST /api/v1/devices`
* **Purpose:** Registers the physical device's Expo Push Token with the server for emergency push notifications.
* **Request Body (JSON):**
  * `token` (string, required): Must match `^(Expo|Exponent)PushToken\[[a-zA-Z0-9_-]+\]$`.
* **Success Response (200 OK):** `{ "registered": true }`.

#### 31. `DELETE /api/v1/devices`
* **Purpose:** Unregisters device push tokens when the user signs out.
* **Success Response (200 OK):** `{ "ok": true }`.

#### 32. `GET /api/v1/state`
* **Purpose:** Fast single-call aggregator returning current user profile, active visit, contacts, and notification status.
* **Success Response (200 OK):** `{ user, activeVisit, contacts, notificationsEnabled }`.

#### 33. `GET /health` & `GET /ready`
* **Purpose:** Cloud hosting and Kubernetes health probes.
  * `/health`: Returns `200 OK` (Node.js event loop alive).
  * `/ready`: Executes `SELECT 1` on PostgreSQL and returns `200 OK` (database ready).

---

---

## 5. How to Run the Backend Server

1. **Install dependencies:**
   ```sh
   pnpm install --frozen-lockfile
   ```
2. **Setup environment:**
   Create a `.env` file based on `.env.example` with your Neon `DATABASE_URL`.
3. **Generate Prisma Client & Deploy Migrations:**
   ```sh
   pnpm db:generate
   pnpm db:deploy
   ```
4. **Start the API server (Port 4000):**
   ```sh
   pnpm dev
   ```
5. **Start the Safety Background Worker (Second terminal):**
   ```sh
   pnpm worker:dev
   ```
6. **Run automated test suite:**
   ```sh
   pnpm test        # Runs all 30 Vitest unit and integration tests
   pnpm typecheck   # Validates TypeScript types (0 errors)
   ```
