# Plinth commerce API

Keep real configuration in ignored `.env` files. The tracked `.env.example` contains only placeholders. For a fresh checkout with no other Git hooks, enable the staged configuration check with `git config --local core.hooksPath .githooks`. If you already use hooks, add `node scripts/check-env.cjs` to the existing pre-commit hook. The check reads the staged snapshot and reports no values.

[Storefront](https://github.com/dot-enny/plinth-client) · [Deployment guide](DEPLOYMENT.md) · [Demo walkthrough](DEMO.md)

The portfolio mode supports temporary visitor stores, test payments and editable staff workflows. The development commands below use a different fixture with local-only passwords. Use the deployment guide for a hosted database.

A RESTful E-Commerce API built with **Express**, **TypeScript**, **PostgreSQL**, **Redis**, and **Stripe**. Designed around a modular monolith architecture with raw SQL queries, pessimistic row-level locking, atomic idempotency keys, and asynchronous webhook reconciliation.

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

* Node.js 24
* Docker & Docker Compose
* Stripe Test Mode account

### 1. Clone & Install Dependencies

```bash
git clone https://github.com/dot-enny/ecommerce-api.git e-commerce_api
cd e-commerce_api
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

For a fresh or intentionally reset development database, do not run the migration scripts: start the server with `npm run dev`, and `initDb()` creates the complete current schema from `src/db.ts`.

For an existing database whose data must be preserved, `CREATE TABLE IF NOT EXISTS` does not add columns to existing tables. Apply the numbered SQL migrations in order before using the new admin/storefront flows:

```powershell
Get-Content migrations\001_admin_product_lifecycle.sql | docker exec -i ecomm_postgres psql -U ecomm_user -d ecomm_db
Get-Content migrations\002_storefront_order_flows.sql | docker exec -i ecomm_postgres psql -U ecomm_user -d ecomm_db
Get-Content migrations\003_journal_storefront.sql | docker exec -i ecomm_postgres psql -U ecomm_user -d ecomm_db
```

`003` adds `users.name`. Registration now requires a name, and login, refresh responses and `/api/profile` return it.

Set `FRONTEND_ORIGINS` to a comma-separated allowlist of exact browser origins. Production startup requires it. The development default is `http://localhost:3001`.

Run the server, then seed sample categories and products from another terminal if desired:

```bash
npm run dev
```

```bash
npm run seed
```

The seed command adds 20 sample products each time it runs.

#### Journal demo data (for the Plinth storefront and back office)

```bash
npm run seed:journal
```

Loads the Journal storefront's catalogue (4 departments, 16 products with explicit ids 101-404 and image URLs under `PLINTH_ASSET_BASE`, default `http://localhost:3001`), shoppers with order history and an open cart, three staff accounts, and the audit history. It is idempotent, runs in one transaction, and **refuses to run when `NODE_ENV=production`**. Point it at a development database you are happy to fill: it sets product stock and resets id sequences so the next order is `10420`.

Development-only accounts it creates (never shown in the UI):

| Account | Email | Password |
| :--- | :--- | :--- |
| Shopper | `sade.martins@example.com` | `plinth-demo` |
| Staff (administrator) | `adaeze.obi@plinth.example` | `back-office-demo` |

The other seeded shoppers and staff get random passwords, since nothing needs to sign in as them.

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
| `PUT` | `/api/auth/password` | Change password (`current_password`, `new_password`). Ends every other session; this one continues. Lives under `/api/auth` because the refresh cookie is only sent to that path |
| `GET` | `/api/profile` | The signed-in user: `id`, `email`, `name`, `role` |
| `PATCH` | `/api/me` | Update the signed-in user's `name` |

**Errors** are `{ "error": "<message>", "code": "<CODE>", "details"?: {...} }`. Clients should branch on `code`, never on the message. Codes include `VALIDATION_FAILED` (with `details.fields`), `INVALID_CREDENTIALS` (`details.attempts_left` from the third miss), `TOO_MANY_ATTEMPTS`, `NOT_STAFF`, `EMAIL_TAKEN`, `AUTH_REQUIRED`, `SESSION_EXPIRED`, `SESSION_COMPROMISED`, `FORBIDDEN`, `EXCEEDS_STOCK`, `STOCK_CONFLICT`, `TOTAL_CHANGED`, `CART_EMPTY`, `IDEMPOTENCY_KEY_REQUIRED`, `REQUEST_IN_PROGRESS`, `RECOVERY_REQUIRED`, `STOCK_BELOW_ZERO` and `INVALID_DELTA`. The full list is in `src/lib/http-error.ts`.

**Sign-in rules.** Passwords need at least 10 characters, must differ from the email, and must not be on a short common-password list. `login` accepts `audience: "staff"`: a non-admin account then gets `403 NOT_STAFF` and no session. Five wrong passwords for one email from one address pause sign-in for 15 minutes (`429 TOO_MANY_ATTEMPTS`, `Retry-After`); counters live in Redis and a Redis outage never blocks sign-in.

### Catalog & Cart
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/categories` | List categories and active product counts |
| `GET` | `/api/products` | List active products; supports `category_id`, `q`, `sort` (`newest`, `price_asc`, `price_desc`), `page`, and `limit` (maximum 50) |
| `GET` | `/api/products/:productId` | Fetch one active product |
| `GET` | `/api/cart` | Retrieve authenticated user's cart items and subtotals |
| `POST` | `/api/cart/items` | Add a product to the cart |
| `PATCH` | `/api/cart/items/:cartItemId` | Update exact item quantity |
| `DELETE` | `/api/cart/items/:cartItemId` | Remove an item from the cart |

### Orders & Webhooks
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/orders/checkout` | Reserve stock, create pending order, and initialize Stripe `PaymentIntent` |
| `GET` | `/api/orders` | List the authenticated customer's orders with pagination |
| `GET` | `/api/orders/:orderId` | Fetch order status and itemized receipt |
| `POST` | `/api/orders/:orderId/cancel` | Cancel a `pending` order and restore reserved stock |
| `POST` | `/api/webhooks/stripe` | Receive and verify signed Stripe payment events |

Checkout accepts an optional `expected_total_cents`: if prices moved since the shopper saw their total it answers `409 TOTAL_CHANGED` with `details: { was, now }` before reserving anything. When stock is short it reports every failing line at once as `409 STOCK_CONFLICT` with `details.conflicts: [{ product_id, name, requested, available, reason }]`. Admin accounts get `403`. `GET /api/orders` includes each order's `items` as sold.

Checkout requires an `Idempotency-Key` header and a JSON `shipping_address` with `recipient_name`, `address_line_1`, `city`, `region`, `postal_code`, and a two-letter `country` code. `address_line_2` and `phone` are optional. Shipping and tax are not charged in this version. Pending payments are cancelled after 30 minutes; inventory is restored only after Stripe confirms cancellation. The order exposes `cancellation_reason` (`customer_request`, `payment_timeout`, or `stripe_cancelled`) so the client can distinguish customer cancellation from timeout. An unresolved Stripe create is retried using the persisted Stripe idempotency key; after that key's safe recovery window, the order is flagged `reconciliation_required` for operator review instead of risking duplicate payment creation.

### Admin

Admin routes require a bearer access token whose role is `admin`.

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/admin/categories` | Paginated category list with `product_count` (live) and `all_product_count` |
| `POST` | `/api/admin/categories` | Create a category |
| `GET` | `/api/admin/products` | Paginated product list; supports `status` (`active`, `discontinued`, `all`), `category_id`, and `q`. Each product has `open_carts` and `past_orders`; the response has status `counts` |
| `POST` | `/api/admin/products` | Create a product; optional `image_url` must be HTTP(S) |
| `PATCH` | `/api/admin/products/:id` | Update product fields, including/clearing `image_url` |
| `POST` | `/api/admin/products/:id/stock` | Set stock quantity |
| `POST` | `/api/admin/products/:id/stock-adjustments` | Add a signed `delta` to the current stock with a `reason` (`restock`, `return`, `damage`, `shrinkage`, `correction`). Atomic under a row lock; `422 STOCK_BELOW_ZERO` (`details.current`) if it would go negative; audited with the reason in the same transaction |
| `GET` | `/api/admin/audit-logs` | Read-only, newest first. Supports `kind` (`price`, `stock`, `status`, `archive`, `catalogue`), `admin_id`, `q`, `page`, `limit`; returns `kind_counts` and the `admins` who appear. There is no route that edits or deletes entries |
| `DELETE` | `/api/admin/products/:id` | Discontinue a product |
| `PATCH` | `/api/admin/products/:id/restore` | Restore a discontinued product |
| `GET` | `/api/admin/orders` | Paginated order list; supports `status`, `q` (order number, customer name or email) and `from` (ISO date). Rows include `customer_name`, `item_count`, `first_item`, and `reconciliation_required`; the response has per-status `counts` |
| `GET` | `/api/admin/orders/:id` | Order detail with customer, shipping address, and item snapshots |
| `PATCH` | `/api/admin/orders/:id/status` | Mark a paid order shipped or a shipped order delivered |

The API does not expose public admin promotion. Provision the initial administrator through a trusted operator connection after registering the account:

```sql
UPDATE users SET role = 'admin' WHERE email = 'admin@example.com';
```

The browser must send credentialed requests for refresh/logout so the HTTP-only refresh cookie is included (for example, `credentials: "include"` with `fetch`). Keep access tokens in memory where practical; never read the refresh token in frontend JavaScript.

The refresh cookie uses `SameSite=Strict`; deploy the frontend and API on the same site (for example, sibling subdomains under one domain) for browser refresh to work without changing the CSRF model. A cross-site deployment requires a deliberate cookie and CSRF-protection change rather than only enabling CORS.

---

## Running Tests

```bash
npm run db:test:up
npm test
npm run db:test:down
```

The integration tests use a separate, temporary PostgreSQL database on port `5433`; they do not use the development database. The test setup supplies test-only token and Stripe secrets.
