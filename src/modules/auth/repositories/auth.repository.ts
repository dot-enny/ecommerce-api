import { pool } from "../../../db.js";

export const findUserByEmail = async (email: string) => {
    const result = await pool.query(
        `
            SELECT id FROM users WHERE email = $1
        `,
        [email.toLowerCase()]);

    return result.rows[0] ?? null;
}

export const fetchUserByEmail = async (email: string) => {
    const result = await pool.query(
      'SELECT id, email, name, password_hash, role FROM users WHERE email = $1',
      [email.toLowerCase()]
    );

    return result.rows[0];
}

export const createUser = async (email: string, passwordHash: string, name: string) => {
    const result = await pool.query(
        `
            INSERT INTO users (email, password_hash, name)
            VALUES ($1, $2, $3)
            RETURNING id, email, name, role, created_at
        `,
        [email.toLowerCase(), passwordHash, name]
    );

    return result.rows[0];
}

export const storeRefreshToken = async (userId: number, tokenHash: string, familyId: string, expiresAt: Date) => {
    const insertTokenQuery = `
      INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
      VALUES ($1, $2, $3, $4)
      RETURNING id;
    `;
    const result = await pool.query(insertTokenQuery, [userId, tokenHash, familyId, expiresAt]);

    return result.rows[0]
}

export const fetchRefreshToken = async (incomingHash: string) => {
    const tokenQuery = `
      SELECT rt.id, rt.user_id, rt.family_id, rt.is_revoked, rt.expires_at, u.role
      FROM refresh_tokens rt
      JOIN users u ON u.id = rt.user_id
      WHERE rt.token_hash = $1;
    `;
    const result = await pool.query(tokenQuery, [incomingHash]);
    
    return result.rows[0]
}

export const invalidateTokenFamily = async (familyId: string) => {
    const result = await pool.query('UPDATE refresh_tokens SET is_revoked = TRUE WHERE family_id = $1', [familyId]);
    return result.rowCount ?? 0
}

export const findUserById = async (userId: number) => {
    const result = await pool.query('SELECT id, email, name, role, created_at FROM users WHERE id = $1', [userId]);
    return result.rows[0] ?? null
}

export const rotateRefreshToken = async (
    tokenId: number,
    userId: number,
    familyId: string,
    tokenHash: string,
    expiresAt: Date
) => {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const consumed = await client.query(
            `
            UPDATE refresh_tokens
            SET is_revoked = TRUE
            WHERE id = $1
              AND is_revoked = FALSE
            RETURNING id;
            `,
            [tokenId]
        );

        // Another request already consumed this token.
        if (consumed.rowCount !== 1) {
            await client.query("ROLLBACK");
            return false;
        }

        await client.query(
            `
            INSERT INTO refresh_tokens
                (user_id, token_hash, family_id, expires_at)
            VALUES ($1, $2, $3, $4);
            `,
            [userId, tokenHash, familyId, expiresAt]
        );

        await client.query("COMMIT");
        return true;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
};

export const findTokenFamily = async (tokenHash: string) => {
    const findQuery = 'SELECT family_id FROM refresh_tokens WHERE token_hash = $1';
    const result = await pool.query(findQuery, [tokenHash]);

    return result.rows[0]?.family_id ?? null
}

export const updateUserName = async (userId: number, name: string) => {
    const result = await pool.query(
        'UPDATE users SET name = $2 WHERE id = $1 RETURNING id, email, name, role, created_at',
        [userId, name]
    );
    return result.rows[0] ?? null;
}

export const fetchPasswordHash = async (userId: number): Promise<string | null> => {
    const result = await pool.query('SELECT password_hash FROM users WHERE id = $1', [userId]);
    return result.rows[0]?.password_hash ?? null;
}

export const updatePasswordHash = async (userId: number, passwordHash: string) => {
    await pool.query("WITH removed AS (DELETE FROM password_resets WHERE user_id=$1) UPDATE users SET password_hash = $2 WHERE id = $1", [userId,passwordHash]);
}

/**
 * Ends every session of a user except the one in `keepFamilyId`. The other
 * sessions' tokens are deleted (not flagged revoked): their next refresh is an
 * ordinary "session expired", not a replay-attack alarm.
 */
export const deleteOtherTokenFamilies = async (userId: number, keepFamilyId: string | null) => {
    const result = await pool.query(
        'DELETE FROM refresh_tokens WHERE user_id = $1 AND ($2::uuid IS NULL OR family_id <> $2::uuid)',
        [userId, keepFamilyId]
    );
    return result.rowCount ?? 0;
}
