import type { Request, Response, NextFunction } from 'express';
import { verifyAccessToken, type TokenPayload } from './auth.utils.js';
import { sendError } from '../../lib/http-error.js';

// Extend Express Request interface to include the authenticated user payload
declare global {
    namespace Express {
        interface Request {
            user?: TokenPayload;
        }
    }
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
    const authHeader = req.headers.authorization;
    const bearerMatch = authHeader?.match(/^Bearer[ \t]+([^ \t]+)[ \t]*$/i);
    const token = bearerMatch?.[1];

    if (!token) return sendError(res, 401, "AUTH_REQUIRED", "Bearer access token required.");

    const payload = verifyAccessToken(token);

    if (!payload) return sendError(res, 401, "SESSION_EXPIRED", 'Invalid or expired access token.');

    req.user = payload;
    return next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
    if (!req.user) {
        return sendError(res, 401, "AUTH_REQUIRED", 'Authentication required.');
    }

    if (req.user.role !== 'admin') {
        return sendError(res, 403, "FORBIDDEN", 'Admin access required.', { requiredRole: 'admin' });
    }

    return next();
}