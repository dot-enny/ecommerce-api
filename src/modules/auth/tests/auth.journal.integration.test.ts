import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import app from "../../../app.js";
import { initDb, pool } from "../../../db.js";
import { cleanupTestUser, createTestUser } from "./test-helpers.js";

describe("Authentication: names and error codes", () => {
    const testUser = createTestUser();

    beforeAll(() => initDb());
    afterAll(async () => {
        await cleanupTestUser(testUser.email);
        await pool.end();
    });

    it("reports every invalid registration field with VALIDATION_FAILED", async () => {
        const response = await request(app)
            .post("/api/auth/register")
            .send({ email: "not-an-email", password: "short" });

        expect(response.status).toBe(400);
        expect(response.body.code).toBe("VALIDATION_FAILED");
        expect(Object.keys(response.body.details.fields).sort()).toEqual(["email", "name", "password"]);
    });

    it("stores the name and returns it from register, login and profile", async () => {
        const registered = await request(app).post("/api/auth/register").send(testUser);
        expect(registered.status).toBe(201);
        expect(registered.body.user.name).toBe(testUser.name);

        const login = await request(app).post("/api/auth/login").send(testUser);
        expect(login.status).toBe(200);
        expect(login.body.user).toMatchObject({ name: testUser.name, role: "customer" });

        const profile = await request(app)
            .get("/api/profile")
            .set("Authorization", `Bearer ${login.body.accessToken}`);
        expect(profile.body.user.name).toBe(testUser.name);
    });

    it("uses EMAIL_TAKEN for a duplicate email", async () => {
        const duplicate = await request(app).post("/api/auth/register").send(testUser);
        expect(duplicate.status).toBe(409);
        expect(duplicate.body.code).toBe("EMAIL_TAKEN");
    });

    it("uses INVALID_CREDENTIALS for a wrong password", async () => {
        const response = await request(app)
            .post("/api/auth/login")
            .send({ email: testUser.email, password: "WrongPassword123!" });
        expect(response.status).toBe(401);
        expect(response.body.code).toBe("INVALID_CREDENTIALS");
    });

    it("distinguishes a missing token from an expired one", async () => {
        const missing = await request(app).get("/api/profile");
        expect(missing.body.code).toBe("AUTH_REQUIRED");

        const invalid = await request(app).get("/api/profile").set("Authorization", "Bearer not-a-token");
        expect(invalid.status).toBe(401);
        expect(invalid.body.code).toBe("SESSION_EXPIRED");
    });

    it("names the required role on an admin route", async () => {
        const login = await request(app).post("/api/auth/login").send(testUser);
        const response = await request(app)
            .get("/api/admin/orders")
            .set("Authorization", `Bearer ${login.body.accessToken}`);
        expect(response.status).toBe(403);
        expect(response.body).toMatchObject({ code: "FORBIDDEN", details: { requiredRole: "admin" } });
    });
});
