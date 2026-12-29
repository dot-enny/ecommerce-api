import { type Request, type Response } from "express"
import { changePassword as changePasswordService, getUser, loginUser as loginUserService, renameUser, logoutUser as logoutUserService, refreshToken as refreshTokenService, registerUser as registerUserService } from "../services/auth.service.js";
import { sendError, sendInternalError } from "../../../lib/http-error.js";
import { clearFailures, lockedForSeconds, MAX_FAILURES, recordFailure, throttleKey } from "../../../lib/login-throttle.js";
import { passwordProblem } from "../password-policy.js";

const MAX_NAME_LENGTH = 120;

export const register = async (req: Request, res: Response) => {
    const { email, password, name } = req.body ?? {};

    // Basic sanity validation; every failing field is reported at once.
    const fields: Record<string, string> = {};
    if (typeof name !== 'string' || !name.trim()) {
        fields.name = 'Name is required.';
    } else if (name.trim().length > MAX_NAME_LENGTH) {
        fields.name = `Name must be at most ${MAX_NAME_LENGTH} characters.`;
    }
    if (!email || typeof email !== 'string' || !email.includes('@')) {
        fields.email = 'A valid email address is required.';
    }
    const problem = passwordProblem(password, typeof email === 'string' ? email : undefined);
    if (problem) fields.password = problem;

    if (Object.keys(fields).length > 0) {
        return sendError(res, 400, "VALIDATION_FAILED", Object.values(fields)[0]!, { fields });
    }

    try {
        const user = await registerUserService(email, password, name.trim());

        return res.status(201).json({ user });

    } catch (error) {
        if (error instanceof Error && error.message === "USER_ALREADY_EXISTS") {
            return sendError(res, 409, "EMAIL_TAKEN", "A user with this email already exists.");
        }

        console.error("Registration error:", error);
    }

    return sendInternalError(res);
};

function tooManyAttempts(res: Response, seconds: number) {
    res.set('Retry-After', String(seconds));
    return sendError(res, 429, "TOO_MANY_ATTEMPTS", "Too many attempts. Sign-in is paused for a while.", { retry_after_seconds: seconds });
}

export const login = async (req: Request, res: Response) => {
    const { email, password } = req.body ?? {};

    if (
        !email ||
        typeof email !== "string" ||
        !email.includes("@") ||
        !password ||
        typeof password !== "string"
    ) {
        return sendError(res, 400, "VALIDATION_FAILED", "A valid email and password are required.");
    }

    const staffOnly = req.body?.audience === 'staff';
    const key = throttleKey(email, req.ip);

    const lockedFor = await lockedForSeconds(key);
    if (lockedFor > 0) return tooManyAttempts(res, lockedFor);

    try {
        const { accessToken, rawToken, user } = await loginUserService(email, password, { staffOnly })
        await clearFailures(key);

        // Set refresh token in httpOnly cookie
        res.cookie('refreshToken', rawToken, {
            httpOnly: true,       // Prevents access via client-side JavaScript (mitigates XSS)
            secure: process.env.NODE_ENV === 'production', // Transmit only over HTTPS in production
            sameSite: 'strict',   // Defends against CSRF
            path: '/api/auth',    // Restrict cookie to auth routes only
            maxAge: 7 * 24 * 60 * 60 * 1000,
        });

        return res.status(200).json({ accessToken, user });

    } catch (error) {
        if (error instanceof Error && error.message === "NOT_STAFF") {
            return sendError(res, 403, "NOT_STAFF", "This account is not a staff account.");
        }
        if (error instanceof Error && error.message === "INVALID_CREDENTIALS") {
            const failures = await recordFailure(key);
            if (failures >= MAX_FAILURES) return tooManyAttempts(res, await lockedForSeconds(key));
            return sendError(
                res, 401, "INVALID_CREDENTIALS", "Invalid email or password.",
                failures >= 3 ? { attempts_left: MAX_FAILURES - failures } : undefined
            );
        }

        console.error("Login error:", error);
    }

    return sendInternalError(res);
};

export const refresh = async (req: Request, res: Response) => {
    const rawRefreshToken = req.cookies.refreshToken;

    if (!rawRefreshToken) {
        return sendError(res, 401, "AUTH_REQUIRED", 'Refresh token cookie missing.');
    }

    try {
        const { newAccessToken, nextRawToken } = await refreshTokenService(rawRefreshToken);

        // Update client cookie with the rotated token
        res.cookie('refreshToken', nextRawToken, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'strict',
            path: '/api/auth',
            maxAge: 7 * 24 * 60 * 60 * 1000,
        });

        return res.status(200).json({
            accessToken: newAccessToken,
        });

    } catch (error) {
        if (!(error instanceof Error)) {
            console.error("Refresh token error:", error);
            return sendInternalError(res);
        }

        res.clearCookie('refreshToken', { path: '/api/auth' });

        switch (error.message) {
            case "INVALID_REFRESH_TOKEN":
                return sendError(res, 401, "SESSION_EXPIRED", "Invalid refresh token.");

            case "SESSION_COMPROMISED":
                return sendError(res, 403, "SESSION_COMPROMISED", 'Compromised session detected. All sessions revoked.');

            case "TOKEN_EXPIRED":
                return sendError(res, 401, "SESSION_EXPIRED", 'Refresh token has expired.');

            default:
                console.error("Refresh token error:", error);
                break;
        }
    }

    return sendInternalError(res);
}

export const testProtected = async (req: Request, res: Response) => {
    // req.user is guaranteed to exist by requireAuth
    const userId = req.user!.userId;
    try {
        const user = await getUser(userId);
        return res.status(200).json({ user });

    } catch (error) {
        if (error instanceof Error && error.message === "USER_NOT_FOUND") {
            return sendError(res, 404, "NOT_FOUND", 'User not found.');
        }

        console.error("Protected route error:", error);
    }

    return sendInternalError(res);
}

export const logout = async (req: Request, res: Response) => {
    const rawRefreshToken = req.cookies.refreshToken;

    if (rawRefreshToken) {
        try {
            await logoutUserService(rawRefreshToken)
        } catch (error) {
            console.error('Error during token revocation on logout:', error);
        }
    }

    // Clear cookie from the client regardless of DB outcome
    res.clearCookie('refreshToken', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        path: '/api/auth',
    });

    return res.status(200).json({ message: 'Logged out successfully.' });
}


export const updateProfile = async (req: Request, res: Response) => {
    const { name } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim()) {
        return sendError(res, 400, "VALIDATION_FAILED", "Name is required.", { fields: { name: "Name is required." } });
    }
    if (name.trim().length > MAX_NAME_LENGTH) {
        const message = `Name must be at most ${MAX_NAME_LENGTH} characters.`;
        return sendError(res, 400, "VALIDATION_FAILED", message, { fields: { name: message } });
    }
    try {
        const user = await renameUser(req.user!.userId, name.trim());
        return res.status(200).json({ user });
    } catch (error) {
        if (error instanceof Error && error.message === "USER_NOT_FOUND") {
            return sendError(res, 404, "NOT_FOUND", "User not found.");
        }
        console.error("Profile update error:", error);
    }
    return sendInternalError(res);
};

export const changePassword = async (req: Request, res: Response) => {
    const { current_password: current, new_password: next } = req.body ?? {};
    if (typeof current !== 'string' || !current || typeof next !== 'string') {
        return sendError(res, 400, "VALIDATION_FAILED", "current_password and new_password are required.");
    }
    try {
        const user = await getUser(req.user!.userId);
        const problem = passwordProblem(next, user.email) ?? (next === current ? "Choose a password different from your current one." : null);
        if (problem) return sendError(res, 400, "VALIDATION_FAILED", problem, { fields: { new_password: problem } });

        await changePasswordService(req.user!.userId, current, next, req.cookies.refreshToken);
        return res.status(200).json({ message: 'Password updated. Other devices were signed out.' });
    } catch (error) {
        if (error instanceof Error && error.message === "CURRENT_PASSWORD_INCORRECT") {
            return sendError(res, 422, "CURRENT_PASSWORD_INCORRECT", "That is not your current password.");
        }
        if (error instanceof Error && error.message === "USER_NOT_FOUND") {
            return sendError(res, 404, "NOT_FOUND", "User not found.");
        }
        console.error("Password change error:", error);
    }
    return sendInternalError(res);
};
