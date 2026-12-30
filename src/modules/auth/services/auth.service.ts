import { randomUUID, createHash } from "node:crypto";
import { generateRefreshToken, hashPassword, signAccessToken, verifyPassword } from "../auth.utils.js";
import { createUser, deleteOtherTokenFamilies, fetchPasswordHash, updatePasswordHash, updateUserName, fetchRefreshToken, fetchUserByEmail, findTokenFamily, findUserByEmail, findUserById, invalidateTokenFamily, rotateRefreshToken, storeRefreshToken } from "../repositories/auth.repository.js";

export const registerUser = async (email: string, password: string, name: string) => {
    const existingUser = await findUserByEmail(email);

    if (existingUser) throw new Error("USER_ALREADY_EXISTS");

    const passwordHash = await hashPassword(password);

    const record = createUser(email, passwordHash, name)

    return record;
};

export const loginUser = async (email: string, password: string, options: { staffOnly?: boolean } = {}) => {
    const existingUser = await fetchUserByEmail(email)
    if (!existingUser) throw new Error("INVALID_CREDENTIALS")

    // Verify password with Argon2
    const isValid = await verifyPassword(password, existingUser.password_hash)
    if (!isValid) throw new Error("INVALID_CREDENTIALS")

    // The staff sign-in refuses shopper accounts before any session exists.
    if (options.staffOnly && existingUser.role !== 'admin') throw new Error("NOT_STAFF")

    return issueSession(existingUser);
}

export async function issueSession(existingUser: { id: number; name: string; email: string; role: string }) {
    // Issue short-lived access token
    const accessToken = signAccessToken({ userId: existingUser.id, role: existingUser.role });

    // Issue refresh token and new family chain
    const { rawToken, tokenHash } = generateRefreshToken();
    const familyId = randomUUID();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

    await storeRefreshToken(existingUser.id, tokenHash, familyId, expiresAt)

    return {
        accessToken,
        rawToken,
        user: {
            id: existingUser.id,
            email: existingUser.email,
            name: existingUser.name,
            role: existingUser.role
        },
    };
}

export const refreshToken = async (rawRefreshToken: string) => {
    // Hash the incoming token to match DB representation
    const incomingHash = createHash('sha256').update(rawRefreshToken).digest('hex');
    const tokenRecord = await fetchRefreshToken(incomingHash);
    if (!tokenRecord) {
        throw new Error("INVALID_REFRESH_TOKEN")
    }

    // REUSE DETECTION TRAP:
    // If a revoked token is used again, the session family has been compromised
    if (tokenRecord.is_revoked) {
        console.warn(`[SECURITY BREACH] Replay attack detected for family_id: ${tokenRecord.family_id}. Revoking entire chain.`);
        // Invalidate all tokens associated with this session family
        await invalidateTokenFamily(tokenRecord.family_id)
        throw new Error("SESSION_COMPROMISED")
    }

    if (new Date() > new Date(tokenRecord.expires_at)) {
        throw new Error("TOKEN_EXPIRED")
    }

    // Rotate: Generate next token pair in the same family
    const { rawToken: nextRawToken, tokenHash: nextTokenHash } = generateRefreshToken();
    const newExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

    const rotated = await rotateRefreshToken(
        tokenRecord.id,
        tokenRecord.user_id,
        tokenRecord.family_id,
        nextTokenHash,
        newExpiresAt
    );

    if (!rotated) {
        await invalidateTokenFamily(tokenRecord.family_id);
        throw new Error("SESSION_COMPROMISED");
    }

    // 7. Issue fresh access token
    const newAccessToken = signAccessToken({
        userId: tokenRecord.user_id,
        role: tokenRecord.role,
    });

    return {
        newAccessToken,
        nextRawToken,
    }
}

export const getUser = async (userId: number) => {
    const user = await findUserById(userId);

    if (!user) throw new Error("USER_NOT_FOUND");

    return user;
}

export const logoutUser = async (rawRefreshToken: string) => {
    const tokenHash = createHash('sha256').update(rawRefreshToken).digest('hex');
    const familyId = await findTokenFamily(tokenHash);
    if (familyId) await invalidateTokenFamily(familyId);
}

export const renameUser = async (userId: number, name: string) => {
    const user = await updateUserName(userId, name);
    if (!user) throw new Error("USER_NOT_FOUND");
    return user;
}

/** Changes the password and signs every other device out; the session calling this carries on. */
export const changePassword = async (userId: number, current: string, next: string, rawRefreshToken: string | undefined) => {
    const hash = await fetchPasswordHash(userId);
    if (!hash) throw new Error("USER_NOT_FOUND");
    if (!(await verifyPassword(current, hash))) throw new Error("CURRENT_PASSWORD_INCORRECT");

    await updatePasswordHash(userId, await hashPassword(next));

    const keepFamily = rawRefreshToken
        ? await findTokenFamily(createHash('sha256').update(rawRefreshToken).digest('hex'))
        : null;
    await deleteOtherTokenFamilies(userId, keepFamily);
}
