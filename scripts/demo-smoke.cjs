// Run after seeding a disposable portfolio database. All external calls are stubbed.
const assert = require("node:assert/strict");
const request = require("supertest");
const { randomUUID } = require("node:crypto");
const url = new URL(process.env.DATABASE_URL);
if (url.pathname !== "/plinth_demo" || !["localhost", "127.0.0.1"].includes(url.hostname))
  throw new Error("Use an isolated local plinth_demo database");
Object.assign(process.env, {
  DEMO_MODE: "true",
  NODE_ENV: "test",
  STRIPE_SECRET_KEY: "sk_test_dummy",
  STRIPE_WEBHOOK_SECRET: "whsec_local",
  ACCESS_TOKEN_SECRET: "integration-only",
  REDIS_URL: "",
  REDIS_HOST: "127.0.0.1",
  CLOUDINARY_CLOUD_NAME: "test",
  CLOUDINARY_API_SECRET: "test",
  CLOUDINARY_API_KEY: "test",
});
const app = require("../dist/app").default;
const { stripe } = require("../dist/lib/stripe");
const { pool } = require("../dist/db");
const { redis } = require("../dist/redis");
const { sweepStores } = require("../dist/demo");
let intent;
stripe.paymentIntents.create = async (input) => {
  intent = { ...input, id: "pi_" + randomUUID(), client_secret: "secret", amount_received: input.amount };
  return intent;
};
let destroyed = false;
global.fetch = async (url, options) => {
  assert.match(url, /^https:\/\/api\.cloudinary\.com\/v1_1\/test\/image\//);
  assert.ok(options.body.has("signature"));
  if (url.endsWith("/destroy")) {
    assert.equal(options.body.has("asset_folder"), false);
    destroyed = true;
  } else {
    assert.equal(options.body.get("asset_folder"), "plinth/demos");
    assert.equal(options.body.get("overwrite"), "false");
  }
  return Response.json({ secure_url: "https://res.cloudinary.com/test/image/upload/example.webp", result: "ok" });
};
const agent = request.agent(app);
const second = request.agent(app);
async function session(visitor, role, reset = false) {
  const result = await visitor.post("/api/demo/session").send({ role, reset }).expect(200);
  return { Authorization: "Bearer " + result.body.accessToken };
}
async function run() {
  const shopper = await session(agent, "customer");
  const separate = await session(second, "admin");
  await agent.get("/api/admin/products").set(separate).expect(401);
  await request(app).get("/api/admin/products").set(separate).expect(401);
  await agent.get("/api/admin/products").set(shopper).expect(403);
  await agent.post("/api/cart/items").set(shopper).send({ product_id: 101, quantity: 1 }).expect(200);
  const checkout = await agent
    .post("/api/orders/checkout")
    .set(shopper)
    .set("Idempotency-Key", randomUUID())
    .send({
      shipping_address: {
        recipient_name: "Test",
        address_line_1: "Test",
        city: "Test",
        region: "CA",
        country: "US",
        postal_code: "90001",
      },
    })
    .expect(201);
  const id = checkout.body.orderId;
  assert.ok(intent.metadata.demo);
  const payload = JSON.stringify({ type: "payment_intent.succeeded", data: { object: intent } });
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET });
  const deliver = () =>
    request(app)
      .post("/api/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("stripe-signature", signature)
      .send(payload)
      .expect(200);
  await deliver();
  await deliver();
  const order = "/api/orders/" + id;
  assert.equal((await agent.get(order).set(shopper).expect(200)).body.status, "paid");
  const staff = await session(agent, "admin");
  const admin = "/api/admin/orders/" + id;
  await second.get(admin).set(separate).expect(404);
  for (const order_status of ["shipped", "delivered"])
    await agent
      .patch(admin + "/status")
      .set(staff)
      .send({ order_status })
      .expect(200);
  await agent
    .post("/api/admin/images")
    .set(staff)
    .set("Content-Type", "image/png")
    .send(Buffer.from("invalid"))
    .expect(400);
  await agent
    .post("/api/admin/images")
    .set(staff)
    .set("Content-Type", "image/png")
    .send(Buffer.from("89504e470d0a1a0a", "hex"))
    .expect(201);
  const returned = await session(agent, "customer");
  assert.equal((await agent.get(order).set(returned)).body.status, "delivered");
  const fresh = await session(agent, "customer", true);
  await agent.get(order).set(fresh).expect(404);
  await agent.get("/api/profile").set(shopper).expect(401);
  await deliver();
  await sweepStores(async () => {});
  assert.ok(destroyed);
  console.log("Demo isolation, signed webhook, fulfilment, image lifecycle and reset passed.");
}
run()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    for (const visitor of [agent, second]) await visitor.post("/api/demo/exit").send({});
    await sweepStores(async () => {});
    await pool.end();
    redis.disconnect();
  });
