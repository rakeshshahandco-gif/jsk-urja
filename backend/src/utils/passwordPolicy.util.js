/**
 * Password strength & audit-sanitization helpers for Admin Password Reset
 * and Force Password Change flows.
 */

export const PASSWORD_RULES_SUMMARY =
    'Minimum 8 characters, including at least one uppercase letter, one lowercase letter, and one number.';

/**
 * Validate password strength for reset / change-password flows.
 * @param {string} password
 * @param {{ username?: string, currentPassword?: string }} [opts]
 * @returns {{ ok: boolean, message?: string }}
 */
export function validateStrongPassword(password, opts = {}) {
    if (typeof password !== 'string' || password.length === 0) {
        return { ok: false, message: 'Password is required.' };
    }
    if (password.trim() !== password) {
        return { ok: false, message: 'Password cannot start or end with spaces.' };
    }
    if (password.length < 8) {
        return { ok: false, message: `Password must be at least 8 characters. ${PASSWORD_RULES_SUMMARY}` };
    }
    if (password.length > 128) {
        return { ok: false, message: 'Password must not exceed 128 characters.' };
    }
    if (!/[A-Z]/.test(password)) {
        return { ok: false, message: `Password must include at least one uppercase letter. ${PASSWORD_RULES_SUMMARY}` };
    }
    if (!/[a-z]/.test(password)) {
        return { ok: false, message: `Password must include at least one lowercase letter. ${PASSWORD_RULES_SUMMARY}` };
    }
    if (!/[0-9]/.test(password)) {
        return { ok: false, message: `Password must include at least one number. ${PASSWORD_RULES_SUMMARY}` };
    }
    const uname = String(opts.username || '').trim().toLowerCase();
    if (uname && uname.length >= 3 && password.toLowerCase() === uname) {
        return { ok: false, message: 'Password cannot be the same as the username.' };
    }
    if (typeof opts.currentPassword === 'string' && opts.currentPassword.length > 0 && password === opts.currentPassword) {
        return { ok: false, message: 'New password must be different from the current password.' };
    }
    return { ok: true };
}

const FORBIDDEN_AUDIT_KEYS = new Set([
    'password',
    'newpassword',
    'confirmpassword',
    'currentpassword',
    'temporarypassword',
    'temppassword',
    'adminpassword',
    'token',
    'secret',
]);

/**
 * Deep-strip any secret/password keys before persisting audit metadata.
 * @param {Record<string, any>} obj
 */
export function sanitizeSecurityAuditMeta(obj) {
    if (!obj || typeof obj !== 'object') return {};
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
        if (FORBIDDEN_AUDIT_KEYS.has(String(k).toLowerCase())) continue;
        if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
            out[k] = sanitizeSecurityAuditMeta(v);
        } else {
            out[k] = v;
        }
    }
    return out;
}

/**
 * Paths allowed while a user has forcePasswordChange === true.
 * Blocks all normal CRM business APIs until password change completes.
 */
const FORCE_CHANGE_ALLOWED_PATHS = [
    '/api/v1/auth/me',
    '/api/v1/auth/logout',
    '/api/v1/auth/change-password',
];

export function isAllowedDuringForcePasswordChange(originalUrl = '') {
    const cleanPath = String(originalUrl || '').split('?')[0].replace(/\/+$/, '').toLowerCase();
    return FORCE_CHANGE_ALLOWED_PATHS.includes(cleanPath);
}
