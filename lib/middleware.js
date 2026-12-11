'use strict';

const crypto = require('crypto');
const { expressRoute } = require('./requests');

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

/**
 * Time one request that is handled by the application (not by us) and record
 * it when the response finishes or the connection closes.
 */
function trackRequest(tracker, req, res, routeLabel) {
    const startedAt = tracker.begin();
    // Node 18+ emits 'close' after 'finish' for every response, and also
    // when the client disconnects first: one listener covers both.
    res.once('close', () => {
        let route = null;
        try {
            route = routeLabel ? routeLabel(req, res) : expressRoute(req);
        } catch (_) {
            route = null;
        }
        tracker.end({ method: req.method, route, status: res.statusCode, startedAt, aborted: !res.writableFinished });
    });
}

// Path without query string or trailing slash. Avoids building a URL object
// for every request; absolute-form URLs (proxies) fall back to URL parsing.
function fastPathname(url) {
    let p = url || '/';
    if (p.charCodeAt(0) !== 47 /* / */) {
        try {
            p = new URL(p, 'http://localhost').pathname;
        } catch (_) {
            return '/';
        }
    }
    const q = p.indexOf('?');
    if (q !== -1) p = p.slice(0, q);
    const h = p.indexOf('#');
    if (h !== -1) p = p.slice(0, h);
    while (p.length > 1 && p.charCodeAt(p.length - 1) === 47) p = p.slice(0, -1);
    return p;
}

/**
 * Probe settings from the `probes` option, or null when probes are off.
 *   probes: true
 *   probes: { livenessPath, readinessPath, auth, verbose, thresholds, cacheMs }
 */
function normaliseProbes(probes) {
    if (!probes) return null;
    const p = probes === true ? {} : probes;
    return {
        livenessPath: normalisePath(p.livenessPath || '/healthz'),
        readinessPath: normalisePath(p.readinessPath || '/readyz'),
        // Kubernetes and load balancers send no credentials, so probes are
        // open by default; they reveal only pass/fail per check.
        checkAuth: buildAuthCheck(p.auth === undefined ? false : p.auth),
        verbose: Boolean(p.verbose),
        thresholds: p.thresholds || {},
        cacheMs: p.cacheMs === undefined ? 1000 : p.cacheMs
    };
}

function probePaths(options = {}) {
    const p = normaliseProbes(options.probes);
    return p ? [p.livenessPath, p.readinessPath] : [];
}

async function handleProbe(monitor, probe, isReadiness, req, res) {
    const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff' };
    if (probe.checkAuth) {
        const result = await probe.checkAuth(req);
        if (!result.ok) {
            return send(res, result.status, { ...headers, ...(result.headers || {}) }, JSON.stringify({ status: 'unauthorized' }));
        }
    }
    if (!isReadiness) {
        return send(res, 200, headers, req.method === 'HEAD' ? '' : JSON.stringify({ status: 'ok', uptime: Math.round(process.uptime()) }));
    }
    const r = await monitor.getReadiness({ maxAgeMs: probe.cacheMs, thresholds: probe.thresholds });
    const checks = {};
    for (const [name, c] of Object.entries(r.checks)) {
        checks[name] = probe.verbose ? c : { status: c.status, durationMs: c.durationMs };
    }
    const body = { status: r.status, checks };
    if (r.reasons.length) body.reasons = r.reasons;
    return send(res, r.status === 'ok' ? 200 : 503, headers, req.method === 'HEAD' ? '' : JSON.stringify(body));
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
        autoStart = true,
        // Time every request passed on to the application. Mount the
        // middleware before your routes so it sees them all.
        trackRequests = true,
        // (req, res) => string: label requests yourself (e.g. for plain http
        // servers without a router). Return a template, never the raw URL.
        routeLabel
    } = options;

    const basePath = normalisePath(path);
    const dashboardPath = `${basePath}/dashboard`;
    const checkAuth = buildAuthCheck(auth);
    const probe = normaliseProbes(options.probes);
    const corsFor = buildCors(cors);

    const tracker = trackRequests && monitor.requests ? monitor.requests : null;
    if (tracker) tracker.enable();

    if (autoStart && !monitor.monitoringInterval) monitor.start();

    return function systemHealthMiddleware(req, res, next) {
        const pathname = fastPathname(req.url);

        if (probe && (pathname === probe.livenessPath || pathname === probe.readinessPath)) {
            if (req.method !== 'GET' && req.method !== 'HEAD') {
                return send(res, 405, { Allow: 'GET, HEAD' }, '');
            }
            return handleProbe(monitor, probe, pathname === probe.readinessPath, req, res).catch((err) => {
                if (typeof next === 'function') return next(err);
                return send(res, 500, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Internal error');
            });
        }

        const isApi = pathname === basePath;
        const isDashboard = dashboard && pathname === dashboardPath;

        if (!isApi && !isDashboard) {
            if (typeof next === 'function') {
                if (tracker) trackRequest(tracker, req, res, routeLabel);
                return next();
            }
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
                let since = req.query && req.query.since;
                if (!since) {
                    try {
                        since = new URL(req.url || '/', 'http://localhost').searchParams.get('since') || undefined;
                    } catch (_) {
                        since = undefined;
                    }
                }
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

module.exports = { createMiddleware, trackRequest, buildAuthCheck, probePaths, normalisePath, fastPathname, DEFAULT_PATH };
