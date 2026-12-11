/**
 * Real client IP & User-Agent extraction for Render / reverse-proxy deployments.
 * Works with Express `app.set('trust proxy', 1)`.
 */

function normalizeIp(raw) {
    if (!raw) return '';
    let value = String(raw).trim();
    if (!value) return '';
    // Handle comma-separated X-Forwarded-For chains (left-most = client IP)
    if (value.includes(',')) {
        value = value.split(',')[0].trim();
    }
    // Strip IPv4-mapped IPv6 prefix
    if (value.startsWith('::ffff:')) {
        value = value.slice(7);
    }
    return value.slice(0, 120);
}

function isLoopbackIp(ip) {
    return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
}

export function extractClientIp(req = {}) {
    const reqIp = normalizeIp(req.ip);
    const forwarded = normalizeIp(req.headers?.['x-forwarded-for']);
    const realIp = normalizeIp(req.headers?.['x-real-ip']);
    const remote = normalizeIp(req.socket?.remoteAddress || req.connection?.remoteAddress);

    // When Express trust proxy is active, req.ip already resolves the client IP.
    // If req.ip is still loopback (e.g. direct unit call or local proxy), prefer forwarded header.
    if (reqIp && !isLoopbackIp(reqIp)) return reqIp;
    if (forwarded && !isLoopbackIp(forwarded)) return forwarded;
    if (realIp && !isLoopbackIp(realIp)) return realIp;
    return reqIp || forwarded || realIp || remote || '';
}

export function extractUserAgent(req = {}, fallback = '') {
    const raw = req.headers?.['user-agent'] || fallback || '';
    return String(raw).trim().slice(0, 500);
}
