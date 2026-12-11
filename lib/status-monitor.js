'use strict';

/**
 * Drop-in replacement for express-status-monitor.
 *
 *   // before
 *   app.use(require('express-status-monitor')(config));
 *   // after
 *   app.use(require('system-health-checker').statusMonitor(config));
 *
 * Supported config: title, path, ignoreStartsWith, healthChecks,
 * chartVisibility, plus `auth` (same forms as monitor.middleware()).
 * Socket.io options (websocket, socketPath, port, spans, theme, iframe) are
 * accepted and ignored: the page polls over HTTP instead.
 *
 * Also exposes `.middleware` and `.pageRoute`, as express-status-monitor
 * does, so the page can sit behind your own login:
 *
 *   const statusMonitor = require('system-health-checker').statusMonitor({ path: '' });
 *   app.use(statusMonitor.middleware);
 *   app.get('/status', ensureLoggedIn, statusMonitor.pageRoute);
 */

const { buildAuthCheck, trackRequest, fastPathname } = require('./middleware');

const DEFAULTS = {
    title: 'Express Status',
    path: '/status',
    ignoreStartsWith: '/admin',
    healthChecks: [],
    chartVisibility: {}
};

let warned = false;

function healthCheckName(hc) {
    const port = hc.port ? `:${hc.port}` : '';
    return `${hc.protocol || 'http'}://${hc.host}${port}${hc.path || ''}`;
}

// express-status-monitor's chart names -> our dashboard panels.
function panelsFrom(visibility = {}) {
    const panels = {};
    if (visibility.cpu === false) panels.cpu = false;
    if (visibility.mem === false) panels.memory = false;
    if (visibility.responseTime === false && visibility.rps === false && visibility.statusCodes === false) {
        panels.requests = false;
    }
    return panels;
}

function createStatusMonitor(monitor, userConfig = {}) {
    const config = { ...DEFAULTS, ...userConfig, chartVisibility: { ...(userConfig.chartVisibility || {}) } };
    const checkAuth = config.auth === undefined ? null : buildAuthCheck(config.auth);

    if (config.auth === undefined && !warned) {
        warned = true;
        console.warn(
            'system-health-checker: statusMonitor() serves its page without authentication, like express-status-monitor. ' +
            'Pass { auth: { username, password } } or protect statusMonitor.pageRoute with your own login.'
        );
    }

    if (Array.isArray(config.healthChecks) && config.healthChecks.length) {
        const checks = { ...(monitor.options.checks || {}) };
        for (const hc of config.healthChecks) {
            const url = healthCheckName(hc);
            // express-status-monitor treats only HTTP 200 as healthy.
            checks[url] = { url, expectStatus: 200 };
        }
        monitor.configure({ checks });
    }

    const tracker = monitor.requests;
    tracker.enable();
    if (!monitor.monitoringInterval) monitor.start();

    const clientOptions = { title: config.title, panels: panelsFrom(config.chartVisibility) };

    function render(req, res) {
        const url = new URL(req.originalUrl || req.url || '/', 'http://localhost');
        const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
        if (url.searchParams.get('format') === 'json') {
            const body = JSON.stringify(monitor.getHealthResponse({ since: url.searchParams.get('since') || undefined }));
            res.writeHead(200, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(body);
        }
        const html = monitor.getSystemHealthUI(`${url.pathname}?format=json`, clientOptions);
        res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
    }

    function pageRoute(req, res, next) {
        if (!checkAuth) return render(req, res);
        Promise.resolve(checkAuth(req)).then((result) => {
            if (result.ok) return render(req, res);
            res.writeHead(result.status, { ...(result.headers || {}), 'Content-Type': 'text/plain; charset=utf-8' });
            return res.end(result.status === 403 ? 'Forbidden' : 'Authentication required');
        }).catch((err) => {
            if (typeof next === 'function') return next(err);
            res.writeHead(500);
            return res.end();
        });
    }

    function trackOnly(req, res, next) {
        const pathname = fastPathname(req.url);
        if (!(config.ignoreStartsWith && pathname.startsWith(config.ignoreStartsWith))) {
            trackRequest(tracker, req, res);
        }
        if (typeof next === 'function') next();
    }

    function middleware(req, res, next) {
        const pathname = fastPathname(req.url);
        if (config.path && pathname === config.path) return pageRoute(req, res, next);
        return trackOnly(req, res, next);
    }

    middleware.middleware = middleware;
    middleware.pageRoute = pageRoute;
    return middleware;
}

module.exports = { createStatusMonitor };
