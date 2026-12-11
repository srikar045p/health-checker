'use strict';

const crypto = require('crypto');

const DEFAULT_PATH = '/_system-health';

function safeEqual(a, b) {
    const left = Buffer.from(String(a));
    const right = Buffer.from(String(b));
    // timingSafeEqual needs equal lengths; compare against itself to keep
    // the timing independent of where the strings differ.
    if (left.length !== right.length) {
        crypto.timingSafeEqual(left, left);
        return false;
    }
    return crypto.timingSafeEqual(left, right);
}

function normalisePath(p) {
    const s = String(p || '').replace(/\/+$/, '');
    return s.startsWith('/') ? s : `/${s}`;
}

function buildAuthCheck(auth) {
    if (auth === false) return null;

    if (typeof auth === 'function') {
        return async (req) => ((await auth(req)) ? { ok: true } : { ok: false, status: 403 });
    }

    if (auth && typeof auth === 'object' && auth.username !== undefined && auth.password !== undefined) {
        const realm = String(auth.realm || 'System Health').replace(/"/g, '');
        return async (req) => {
            const header = req.headers.authorization || '';
            const m = header.match(/^Basic\s+(.+)$/i);
            if (m) {
                const decoded = Buffer.from(m[1], 'base64').toString('utf8');
                const idx = decoded.indexOf(':');
                if (idx !== -1) {
                    const userOk = safeEqual(decoded.slice(0, idx), auth.username);
                    const passOk = safeEqual(decoded.slice(idx + 1), auth.password);
                    if (userOk && passOk) return { ok: true };
                }
            }
            return { ok: false, status: 401, headers: { 'WWW-Authenticate': `Basic realm="${realm}", charset="UTF-8"` } };
        };
    }

    if (auth && typeof auth === 'object' && auth.token !== undefined) {
        if (!auth.token) throw new TypeError('monitor.middleware(): auth.token must be a non-empty string');
        return async (req) => {
            const header = req.headers.authorization || '';
            const m = header.match(/^Bearer\s+(.+)$/i);
            const given = m ? m[1].trim() : req.headers['x-health-token'];
            if (given && safeEqual(given, auth.token)) return { ok: true };
            return { ok: false, status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="System Health"' } };
        };
    }

    throw new TypeError(
        'monitor.middleware(): the metrics endpoint exposes hostname, IP addresses and OS details, so `auth` is required. ' +
        'Use { username, password } for browser access, { token } for scripts, a function (req) => boolean ' +
        'to reuse your own session check, or `auth: false` to allow everyone (local development only).'
    );
}

function buildCors(cors) {
    if (!cors) return null;
    const list = cors === true ? ['*'] : Array.isArray(cors) ? cors : [cors];
    return (origin) => {
        if (!origin) return null;
        if (list.includes('*')) return { origin: '*', credentials: false };
        if (list.includes(origin)) return { origin, credentials: true };
        return null;
    };
}

function send(res, status, headers, body) {
    if (res.headersSent) return;
    res.writeHead(status, headers);
    res.end(body);
}

/**
 * Create a request handler that serves:
 *   GET {path}            -> JSON from monitor.getHealthResponse()
 *   GET {path}/dashboard  -> the HTML dashboard (unless dashboard: false)
 *
 * Works with Express, Connect and Node's http module. Requests for other paths
 * go to next(), or get a 404 when there is no next().
 */
function createMiddleware(monitor, options = {}) {
    const {
        path = DEFAULT_PATH,
        dashboard = true,
        auth,
        cors,
        historyLimit = 50,
        clientOptions = {},
        autoStart = true
    } = options;

    const basePath = normalisePath(path);
    const dashboardPath = `${basePath}/dashboard`;
    const checkAuth = buildAuthCheck(auth);
    const corsFor = buildCors(cors);

    if (autoStart && !monitor.monitoringInterval) monitor.start();

    return function systemHealthMiddleware(req, res, next) {
        let url;
        try {
            url = new URL(req.url || '/', 'http://localhost');
        } catch (_) {
            url = new URL('/', 'http://localhost');
        }
        const pathname = url.pathname.replace(/\/+$/, '') || '/';
        const isApi = pathname === basePath;
        const isDashboard = dashboard && pathname === dashboardPath;

        if (!isApi && !isDashboard) {
            if (typeof next === 'function') return next();
            return send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found');
        }

        const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
        const corsMatch = corsFor ? corsFor(req.headers.origin) : null;
        if (corsFor) headers.Vary = 'Origin';
        if (corsMatch) {
            headers['Access-Control-Allow-Origin'] = corsMatch.origin;
            if (corsMatch.credentials) headers['Access-Control-Allow-Credentials'] = 'true';
        }

        // Browsers send CORS preflight requests without credentials.
        if (req.method === 'OPTIONS') {
            if (corsMatch) {
                headers['Access-Control-Allow-Methods'] = 'GET, OPTIONS';
                headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type, X-Health-Token';
                headers['Access-Control-Max-Age'] = '600';
            }
            return send(res, 204, headers, '');
        }

        if (req.method !== 'GET' && req.method !== 'HEAD') {
            return send(res, 405, { ...headers, Allow: 'GET, HEAD, OPTIONS' }, '');
        }

        const respond = () => {
            if (isApi) {
                const since = (req.query && req.query.since) || url.searchParams.get('since') || undefined;
                const body = JSON.stringify(monitor.getHealthResponse({ historyLimit, since }));
                return send(res, 200, { ...headers, 'Content-Type': 'application/json; charset=utf-8' },
                    req.method === 'HEAD' ? '' : body);
            }
            // Express sets req.baseUrl when the middleware is mounted under a prefix.
            const apiEndpoint = `${req.baseUrl || ''}${basePath}`;
            const html = monitor.getSystemHealthUI(apiEndpoint, clientOptions);
            return send(res, 200, {
                ...headers,
                'Content-Type': 'text/html; charset=utf-8',
                'Referrer-Policy': 'no-referrer'
            }, req.method === 'HEAD' ? '' : html);
        };

        if (!checkAuth) return respond();

        Promise.resolve()
            .then(() => checkAuth(req))
            .then((result) => {
                if (result.ok) return respond();
                const message = result.status === 403 ? 'Forbidden' : 'Authentication required';
                return send(res, result.status, { ...headers, ...(result.headers || {}), 'Content-Type': 'text/plain; charset=utf-8' }, message);
            })
            .catch((err) => {
                if (typeof next === 'function') return next(err);
                return send(res, 500, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Internal error');
            });
    };
}

module.exports = { createMiddleware, DEFAULT_PATH };
