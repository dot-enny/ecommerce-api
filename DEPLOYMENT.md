# Deploy the Plinth portfolio

Plinth runs a Next.js storefront and a long-running Express process. The API needs direct PostgreSQL, Redis and Stripe test keys. Use a fresh database reserved for this demonstration. Keep all secrets in provider settings or ignored local environment files.

## 1. Prepare the media

1. Open the [Cloudinary Console](https://console.cloudinary.com/) and select the environment for Plinth. Under **Settings → API Keys**, generate a key. See [Cloudinary's credential guide](https://cloudinary.com/documentation/developer_onboarding_faq_find_credentials).
2. Use a dynamic-folder environment. Give the application key **Media Library User** and assign [folder roles](https://cloudinary.com/documentation/admin_api#assign_folder_roles) through the Admin API. Use **Contributor** on `plinth/images` for the initial catalogue upload and **Manager** on `plinth/demos` for visitor uploads and reset cleanup. The application sends the folder separately from the public ID. A standalone shop outside demo mode also needs write access to `plinth/products`. Keep administrative credentials out of the application. Add `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` for the application key to the API's local `.env`. Keep the credentials server-side.
3. With the storefront checked out at `../plinth_client`, run the following in this API folder using Node 24.

```powershell
npm ci
npm run build
npm run media:journal
```

4. Review the 19 proposed names. After approval, run `npm run media:journal -- --upload`. Uploads use fixed IDs in `plinth/images` with overwriting disabled. Save the printed delivery base for both apps. Check that adding `/images/j-cut-kettle.webp` to it returns the kettle image. A repeated upload retains existing assets.

## 2. Set up data services

1. Sign in to [Neon](https://console.neon.tech/). Create an empty Free project named **plinth** near the API region. Choose **Connect**, select the new database and switch off **Connection pooling**. Copy the full direct PostgreSQL URL including TLS settings. The hostname must omit `-pooler`. Each visitor's database connection has a fixed schema search path, which requires a direct session. [Neon connection guide](https://neon.com/docs/connect/connect-from-any-app)
2. In [Upstash](https://console.upstash.com/), choose **Redis → Create Database** and create **plinth** on Free in a nearby region. Copy the Redis connection URL beginning with `rediss://` from the connection examples for ioredis. The REST URL and token use a different protocol. [Upstash client guide](https://upstash.com/docs/redis/howto/connect-client)
3. Create an ignored file named `.env.portfolio` in this API directory. Keep local `.env` unchanged. Set the following values, replacing the examples locally.

```dotenv
NODE_ENV=production
DEMO_MODE=true
DATABASE_URL=postgresql://DIRECT_NEON_URL
REDIS_URL=rediss://UPSTASH_CONNECTION
PLINTH_ASSET_BASE=https://res.cloudinary.com/CLOUD_NAME/image/upload/plinth
ACCESS_TOKEN_SECRET=GENERATE_A_UNIQUE_RANDOM_SECRET
```

Generate a fresh secret locally with `node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"`. Never post the output or connection strings in chat, commits or screenshots.

4. Verify the database selection. In a fresh terminal without existing database environment overrides, run the following **once** from this directory after approving the target.

```powershell
npm run build
node --env-file=.env.portfolio dist/seed-journal.js --portfolio
```

The seed checks for existing records, builds a private fixture, and copies only the catalogue into the public schema. Expect four categories, 16 products including one archive, eight fixture users, seven historical orders and 12 audit records. The development-only pending order has no real PaymentIntent and is omitted. Do not run any seed as a recurring build or startup command.

## 3. Deploy the API

1. Open [Render](https://dashboard.render.com/), choose **New → Web Service** and connect [ecommerce-api](https://github.com/dot-enny/ecommerce-api). Select the branch containing the portfolio changes. Use the Node runtime, Free instance and a region near the database. [Render's Express guide](https://render.com/docs/deploy-node-express-app)
2. Use build command `npm ci --include=dev && npm run build`, start command `npm start`, and health check path `/health`. Let Render set `PORT`. Choose Node 24 through `NODE_VERSION`.
3. Add the environment variables from step 2 and the three Cloudinary settings. Set `FRONTEND_ORIGINS` to the exact intended HTTPS storefront origin, with no trailing slash. Update it after Vercel assigns the address.
4. In a dedicated [Stripe sandbox](https://docs.stripe.com/sandboxes), obtain the matching test keys from [API keys](https://dashboard.stripe.com/test/apikeys). Set `STRIPE_SECRET_KEY` on Render only. Reserve the publishable key for Vercel.
5. Once the Render service URL is assigned, open [Stripe Webhooks](https://dashboard.stripe.com/test/webhooks) in that same sandbox. Create an event destination for the account using snapshot events. Select `payment_intent.succeeded`, `payment_intent.payment_failed` and `payment_intent.canceled`. Use `https://YOUR-API.onrender.com/api/webhooks/stripe`. Reveal that destination's signing secret and add it to Render as `STRIPE_WEBHOOK_SECRET`. The CLI signing secret is local only. [Stripe webhook guide](https://docs.stripe.com/webhooks)
6. Deploy or redeploy after supplying the signing secret. Startup checks the environment, PostgreSQL and Redis. Verify `/health`, `/api/categories`, and `/api/products` before building the storefront. The product list should report 15 live products.

## 4. Deploy the storefront

1. [Import the frontend on Vercel](https://vercel.com/new) from [plinth-client](https://github.com/dot-enny/plinth-client). Select the branch with the portfolio UI, Next.js defaults and Node 24. Use Hobby for personal, non-commercial use. [Vercel terms](https://vercel.com/legal/terms)
2. Set these variables in the intended environment before building.

| Variable | Value |
| --- | --- |
| `API_ORIGIN` | Render HTTPS origin without a trailing slash or /api |
| `NEXT_PUBLIC_SITE_ORIGIN` | Exact storefront HTTPS origin |
| `NEXT_PUBLIC_DEMO_MODE` | true |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Corresponding pk_test_ key |
| `NEXT_PUBLIC_ASSET_BASE` | Same delivery base as PLINTH_ASSET_BASE |
| `NEXT_PUBLIC_PASSWORD_RECOVERY` | false until a sender is verified |

3. Deploy, then correct either origin if the assigned URL differs. Redeploy affected services after changes. Keep browser API requests on the storefront's same-origin rewrite so the refresh and demo cookies work.
4. Optional registered-customer password recovery uses [Resend](https://resend.com/domains). Verify a sending domain, set `RESET_FROM` and `RESEND_API_KEY` on Render, and put the canonical storefront first in `FRONTEND_ORIGINS`. Enable the frontend flag and rebuild. Test one link in a controlled inbox. Link expiry is 15 minutes. Leave this disabled without a verified sender.

## 5. Verify the presentation

Use [the demo walkthrough](DEMO.md) in two separate browser profiles. Verify product images and uploads, a test payment, a successful webhook delivery in Stripe, the paid receipt, staff fulfilment and isolation after reset. Verify ordinary customer registration separately outside the demo. Check direct links and mobile layouts.

[Render Free](https://render.com/docs/free) sleeps after inactivity. The first request can take about a minute, and cleanup jobs resume on wake. Open the store before a live presentation. Free services have usage limits. Review usage after sharing the link.

For a rollback, redeploy the previous known-good commits with their compatible environment settings. Disable both demo flags together if taking the sandbox offline. Preserve the database and review migrations before changing schema versions.
