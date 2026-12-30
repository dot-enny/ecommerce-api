process.env.NODE_ENV ??= "test";
process.env.ACCESS_TOKEN_SECRET ??= "test-only-access-token-secret";
const testDatabaseUrl = process.env.TEST_DATABASE_URL
	?? "postgres://ecomm_test_user:ecomm_test_password@localhost:5433/ecomm_test_db";

if (new URL(testDatabaseUrl).pathname !== "/ecomm_test_db") {
	throw new Error("TEST_DATABASE_URL must target the isolated ecomm_test_db database.");
}

process.env.DATABASE_URL = testDatabaseUrl;
process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? "";
process.env.FRONTEND_ORIGINS = "http://localhost:3001";
process.env.DEMO_MODE = "false";
process.env.STRIPE_SECRET_KEY ??= "sk_test_unit_test_key";
process.env.STRIPE_WEBHOOK_SECRET ??= "whsec_unit_test_secret";
