/**
 * JWT session validity for password-change invalidation (auth only).
 */
export function isJwtSessionValid(decoded = {}, user = {}) {
    if (!decoded || !user) return false;
    const currentVersion = Number(user.tokenVersion || 0);
    const tokenVersion = decoded.tv === undefined || decoded.tv === null ? 0 : Number(decoded.tv);

    if (tokenVersion !== currentVersion) {
        return false;
    }

    if (user.passwordChangedAt) {
        const changedAtSec = Math.floor(new Date(user.passwordChangedAt).getTime() / 1000);
        const issuedAtSec = Number(decoded.iat || 0);
        if (!issuedAtSec || issuedAtSec + 1 < changedAtSec) {
            return false;
        }
    }

    return true;
}
