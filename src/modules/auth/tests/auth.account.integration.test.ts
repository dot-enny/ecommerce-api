import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, vi, describe, expect, it } from "vitest";
import request from "supertest";
import app from "../../../app.js";
import { initDb, pool } from "../../../db.js";
import { redis } from "../../../redis.js";
import { cleanupTestUser, createTestUser, getRefreshCookie } from "./test-helpers.js";

describe("Authentication: staff sign-in, throttle, profile and password", () => {
    const emails: string[] = [];
    const newUser = async (role: "customer" | "admin" = "customer") => {
        const user = createTestUser();
        emails.push(user.email);
        const registered = await request(app).post("/api/auth/register").send(user);
        expect(registered.status).toBe(201);
        if (role === "admin") await pool.query("UPDATE users SET role = 'admin' WHERE email = $1", [user.email.toLowerCase()]);
        return user;
    };

    beforeAll(() => initDb());

    it("sends a one-time recovery link, changes the password and revokes refresh tokens", async () => {
        const user = await newUser();
        const before = await request(app).post("/api/auth/login").send(user);
        vi.stubEnv("RESEND_API_KEY","test");
        vi.stubEnv("RESET_FROM","test@example.org");
        const send = vi.spyOn(globalThis,"fetch").mockResolvedValue(new Response("{}"));
        try {
            const start = await request(app).post("/api/auth/forgot-password").send({email:user.email});
            expect(start.status).toBe(202);
            await vi.waitFor(()=>expect(send).toHaveBeenCalledOnce());
            const text = JSON.parse(String(send.mock.calls[0][1]?.body)).text;
            const token = text.match(/#([a-f0-9]{64})/)[1];
            const replacement = randomUUID();
            const reset = () => request(app).post("/api/auth/reset-password").send({token,password:replacement});
            expect((await reset()).status).toBe(204);
            expect((await reset()).status).toBe(400);
            expect((await request(app).post("/api/auth/refresh").set("Cookie",getRefreshCookie(before))).status).toBe(401);
            expect((await request(app).post("/api/auth/login").send({...user,password:replacement})).status).toBe(200);
        } finally {send.mockRestore(); vi.unstubAllEnvs();}
    });
    afterEach(async () => {
        for (const email of emails) {
            const keys = await redis.keys(`login-fail:${email.toLowerCase()}:*`);
            if (keys.length) await redis.del(...keys);
        }
    });
    afterAll(async () => {
        for (const email of emails) await cleanupTestUser(email);
        await pool.end();
    });

    it("refuses a shopper on the staff sign-in without issuing a session, and admits staff", async () => {
        const shopper = await newUser();
        const refused = await request(app).post("/api/auth/login").send({ ...shopper, audience: "staff" });
        expect(refused.status).toBe(403);
        expect(refused.body.code).toBe("NOT_STAFF");
        expect(refused.body.accessToken).toBeUndefined();
        expect(refused.headers["set-cookie"]).toBeUndefined();
        const sessions = await pool.query(
            "SELECT 1 FROM refresh_tokens WHERE user_id = (SELECT id FROM users WHERE email = $1)", [shopper.email.toLowerCase()]);
        expect(sessions.rowCount).toBe(0);

        const staff = await newUser("admin");
        const admitted = await request(app).post("/api/auth/login").send({ ...staff, audience: "staff" });
        expect(admitted.status).toBe(200);
        expect(admitted.body.user.role).toBe("admin");
    });

    it("counts down, then pauses sign-in for that email after five wrong passwords", async () => {
        const user = await newUser();
        const wrong = () => request(app).post("/api/auth/login").send({ email: user.email, password: randomUUID() });

        const first = await wrong();
        expect(first.status).toBe(401);
        expect(first.body.details).toBeUndefined();
        await wrong();
        const third = await wrong();
        expect(third.body.details).toEqual({ attempts_left: 2 });
        const fourth = await wrong();
        expect(fourth.body.details).toEqual({ attempts_left: 1 });

        const fifth = await wrong();
        expect(fifth.status).toBe(429);
        expect(fifth.body.code).toBe("TOO_MANY_ATTEMPTS");
        expect(Number(fifth.headers["retry-after"])).toBeGreaterThan(14 * 60);

        // Even the right password is refused while paused.
        const correct = await request(app).post("/api/auth/login").send(user);
        expect(correct.status).toBe(429);

        // Another account is not affected.
        const other = await newUser();
        expect((await request(app).post("/api/auth/login").send(other)).status).toBe(200);
    });

    it("clears the failure count after a successful sign-in", async () => {
        const user = await newUser();
        const wrong = () => request(app).post("/api/auth/login").send({ email: user.email, password: randomUUID() });
        await wrong();
        await wrong();
        expect((await request(app).post("/api/auth/login").send(user)).status).toBe(200);
        await wrong();
        const next = await wrong();
        expect(next.status).toBe(401);
        expect(next.body.details).toBeUndefined();
    });

    it("rejects common passwords at registration", async () => {
        const response = await request(app)
            .post("/api/auth/register")
            .send({ email: `common-${Date.now()}@example.com`, name: "Common", password: "Password123" });
        expect(response.status).toBe(400);
        expect(response.body.details.fields.password).toMatch(/common/i);
    });

    it("updates the name and validates it", async () => {
        const user = await newUser();
        const login = await request(app).post("/api/auth/login").send(user);
        const auth = { Authorization: `Bearer ${login.body.accessToken}` };

        const ok = await request(app).patch("/api/me").set(auth).send({ name: "  New Name  " });
        expect(ok.status).toBe(200);
        expect(ok.body.user.name).toBe("New Name");

        const empty = await request(app).patch("/api/me").set(auth).send({ name: "   " });
        expect(empty.status).toBe(400);
        expect(empty.body.code).toBe("VALIDATION_FAILED");

        expect((await request(app).patch("/api/me").send({ name: "No token" })).status).toBe(401);
    });

    it("changes the password, keeps this session and ends the others", async () => {
        const user = await newUser();
        const deviceA = await request(app).post("/api/auth/login").send(user);
        const deviceB = await request(app).post("/api/auth/login").send(user);
        const cookieA = getRefreshCookie(deviceA);
        const cookieB = getRefreshCookie(deviceB);
        const auth = { Authorization: `Bearer ${deviceA.body.accessToken}` };
        const next = randomUUID();

        const wrongCurrent = await request(app).put("/api/auth/password").set(auth).set("Cookie", cookieA)
            .send({ current_password: randomUUID(), new_password: next });
        expect(wrongCurrent.status).toBe(422);
        expect(wrongCurrent.body.code).toBe("CURRENT_PASSWORD_INCORRECT");

        const weak = await request(app).put("/api/auth/password").set(auth).set("Cookie", cookieA)
            .send({ current_password: user.password, new_password: "short" });
        expect(weak.status).toBe(400);
        expect(weak.body.details.fields.new_password).toBeDefined();

        const same = await request(app).put("/api/auth/password").set(auth).set("Cookie", cookieA)
            .send({ current_password: user.password, new_password: user.password });
        expect(same.status).toBe(400);

        const changed = await request(app).put("/api/auth/password").set(auth).set("Cookie", cookieA)
            .send({ current_password: user.password, new_password: next });
        expect(changed.status).toBe(200);

        // This device keeps working; the other is an ordinary expired session, not a breach alarm.
        expect((await request(app).post("/api/auth/refresh").set("Cookie", cookieA)).status).toBe(200);
        const other = await request(app).post("/api/auth/refresh").set("Cookie", cookieB);
        expect(other.status).toBe(401);
        expect(other.body.code).toBe("SESSION_EXPIRED");

        expect((await request(app).post("/api/auth/login").send(user)).status).toBe(401);
        expect((await request(app).post("/api/auth/login").send({ email: user.email, password: next })).status).toBe(200);
    });
});
