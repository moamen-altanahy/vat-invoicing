// Cross-cutting request handling: a request id on every response, security headers,
// and a mapping from PostgreSQL error codes to HTTP answers the caller can act on.
import crypto from 'node:crypto';
export function requestId(req, res, next) {
    req.id = req.get('x-request-id') || crypto.randomUUID();
    res.setHeader('X-Request-ID', req.id);
    next();
}
export function securityHeaders(req, res, next) {
    // The page is a built bundle served from this origin, so nothing outside it is allowed. Inline
    // script is permitted because the built index.html carries one inline block; a strict policy that
    // blocks it would break the page, and a policy nobody can keep is worse than an honest one.
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
    if (req.secure || req.get('x-forwarded-proto') === 'https') {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
}
// 23505 unique_violation, 23503 foreign_key_violation, 23514 check_violation,
// 40001 serialization_failure, 22P02 invalid_text_representation.
export const PG_ERRORS = {
    '23505': [409, 'That record already exists'],
    '23503': [409, 'A related record is missing'],
    '23514': [400, 'A value is outside the allowed range'],
    '40001': [503, 'Conflicting update, please retry'],
    '22P02': [400, 'Invalid value'],
    '22007': [400, 'Invalid date'],
    '22008': [400, 'Date out of range'],
};
// A body that is not JSON is refused before it reaches a handler. A request with no
// body at all is not a content-type problem, so it passes through to routing.
export function jsonOnly(req, res, next) {
    if (!['POST', 'PUT', 'PATCH'].includes(req.method)) {
        next();
        return;
    }
    const hasBody = Number(req.get('content-length') || 0) > 0 || Boolean(req.get('transfer-encoding'));
    if (!hasBody || req.is('application/json')) {
        next();
        return;
    }
    res.status(415).json({ error: 'Send a JSON body with content-type: application/json' });
}
export function paging(req) {
    const { limit, offset } = req.query;
    let lim = null;
    if (limit !== undefined) {
        lim = Number(limit);
        if (!Number.isInteger(lim) || lim < 1 || lim > 500) {
            const e = new Error('limit must be an integer between 1 and 500');
            e.status = 400;
            throw e;
        }
    }
    let off = 0;
    if (offset !== undefined) {
        off = Number(offset);
        if (!Number.isInteger(off) || off < 0) {
            const e = new Error('offset must be a non-negative integer');
            e.status = 400;
            throw e;
        }
    }
    return { limit: lim, offset: off };
}
