# E-Commerce Backend API

A production-grade RESTful E-Commerce API built with **Express**, **TypeScript**, **PostgreSQL**, **Redis**, and **Stripe**. Designed around a modular monolith architecture with raw SQL queries, pessimistic row-level locking, atomic idempotency keys, and asynchronous webhook reconciliation.

---

## Key Architectural Features

* **ACID Checkout & Concurrency Control:** Executes checkout inside an explicit PostgreSQL transaction (`BEGIN ... COMMIT`) using deterministic row-level locks (`ORDER BY p.id ASC FOR UPDATE OF p`) to prevent deadlocks and overselling under concurrent requests.
* **Two-Phase Payment Lifecycle:** Reserves stock and creates a `pending` order synchronously during checkout, then reconciles final fulfillment (`paid`) or automatic inventory restoration (`cancelled`) via cryptographically verified Stripe webhooks (`stripe.webhooks.constructEvent`).
* **Distributed Idempotency:** Protects `POST /api/orders/checkout` with atomic Redis check-and-set locks (`SET ... NX EX`) scoped to `(userId, Idempotency-Key)`, safely replaying cached responses on network retries while compensating inventory if downstream Stripe calls fail.
* **Custom Authentication & RBAC:** Dual-token JWT access + rotating refresh token families stored as SHA-256 hashes in PostgreSQL with reuse detection and HTTP-only cookies.
* **Explicit Relational Schema:** Creates the PostgreSQL tables and indexes during server startup, with foreign keys and constraints protecting users, carts, products, and order records.

---

## Tech Stack

* **Runtime & Framework:** Node.js, Express, TypeScript
* **Database:** PostgreSQL (`pg` driver with parameterized queries & `unnest()` bulk operations)
* **Caching & Locking:** Redis (`ioredis`)
* **Payments:** Stripe SDK (`PaymentIntents` + Webhook signature verification)
* **Infrastructure & Tooling:** Docker Compose, Adminer, Stripe CLI, Vitest, Supertest

---

## Project Structure

```text
.
├── docker-compose.yml
├── package.json
├── package-lock.json
├── .env.example
├── tsconfig.json
├── vitest.config.ts
└── src/
   ├── app.ts           # Express middleware, routes, and raw-body webhook mounting
   ├── db.ts            # PostgreSQL pool and schema initialization
   ├── redis.ts         # Redis client
   ├── server.ts        # HTTP server bootstrap
   ├── seed.ts          # Sample category and product data
   ├── lib/
   │   └── stripe.ts    # Stripe SDK instance
   └── modules/
      ├── auth/        # Registration, login, JWT middleware, refresh-token rotation
      └── ecomm/       # Cart, checkout, orders, Stripe webhook, and tests
```

---

## Getting Started

### Prerequisites

* Node.js (v20+)
* Docker & Docker Compose
* Stripe Test Mode account

### 1. Clone & Install Dependencies

```bash
git clone [https://github.com/](https://github.com/)<your-username>/<your-repo-name>.git
cd <your-repo-name>
npm install
```

### 2. Configure Environment Variables

Copy `.env.example` to `.env` in the project root, then replace the placeholder secrets and Stripe test credentials. In PowerShell:

```powershell
Copy-Item .env.example .env
```

### 3. Start Local Infrastructure

Spin up PostgreSQL, Redis, and Adminer (web database UI at `http://localhost:8080`):

```bash
docker compose up -d
```

### 4. Initialize the Database and Seed Sample Data

The server creates the schema automatically when it starts. Run it first, then seed sample categories and products from another terminal if desired:

```bash
npm run dev
```

```bash
npm run seed
```

The seed command adds 20 sample products each time it runs.

### 5. Check the API

```bash
curl http://localhost:3000/health
```

The server requires PostgreSQL, Redis, `ACCESS_TOKEN_SECRET`, and `STRIPE_SECRET_KEY` to start.

---

## Testing Stripe Webhooks Locally

1. Forward Stripe events to your local server using the Stripe CLI:
   ```bash
   stripe listen --forward-to localhost:3000/api/webhooks/stripe
   ```
2. Copy the printed `whsec_...` signing secret to `STRIPE_WEBHOOK_SECRET` in `.env` and restart the server.
3. Create an order via `POST /api/orders/checkout` with an `Idempotency-Key` UUID header. Complete its PaymentIntent using the returned `clientSecret` and a Stripe test payment method in a client. Stripe then sends the resulting `payment_intent.succeeded` event to the local webhook.

---

## API Endpoints

### Auth
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/auth/register` | Create a new user account |
| `POST` | `/api/auth/login` | Authenticate user and issue access + refresh tokens |
| `POST` | `/api/auth/refresh` | Rotate refresh token pair |
| `POST` | `/api/auth/logout` | Revoke active refresh token family |

### Catalog & Cart
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/products` | List active products with category filtering |
| `GET` | `/api/cart` | Retrieve authenticated user's cart items and subtotals |
| `POST` | `/api/cart/items` | Add a product to the cart |
| `PATCH` | `/api/cart/items/:cartItemId` | Update exact item quantity |
| `DELETE` | `/api/cart/items/:cartItemId` | Remove an item from the cart |

### Orders & Webhooks
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/orders/checkout` | Reserve stock, create pending order, and initialize Stripe `PaymentIntent` |
| `GET` | `/api/orders/:orderId` | Fetch order status and itemized receipt |
| `POST` | `/api/orders/:orderId/cancel` | Cancel a `pending` order and restore reserved stock |
| `POST` | `/api/webhooks/stripe` | Receive and verify signed Stripe payment events |

---

## Running Tests

```bash
npm run db:test:up
npm test
npm run db:test:down
```

The integration tests use a separate, temporary PostgreSQL database on port `5433`; they do not use the development database. The test setup supplies test-only token and Stripe secrets.