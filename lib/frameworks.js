'use strict';

/**
 * Fastify and Koa adapters. Both serve the same JSON endpoint and dashboard
 * as monitor.middleware() (same auth, CORS and options) and time every other
 * request with the framework's own route templates.
 */

const { createMiddleware, probePaths, DEFAULT_PATH } = require('./middleware');

function normalisePath(p) {
    const s = String(p || '').replace(/\/+$/, '');
    return s.startsWith('/') ? s : `/${s}`;
}

function ownPaths(options) {
    const base = normalisePath(options.path || DEFAULT_PATH);
    const paths = [base];
    if (options.dashboard !== false) paths.push(`${base}/dashboard`);
    return paths.concat(probePaths(options));
}

const { fastPathname } = require('./middleware');

function pathnameOf(url) {
    return fastPathname(url);
}

const START = Symbol('systemHealthStart');
const DONE = Symbol('systemHealthDone');

/**
 * fastify.register(monitor.fastify({ auth: { username, password } }))
 */
function createFastifyPlugin(monitor, options = {}) {
    const { trackRequests = true, routeLabel, ...rest } = options;
    const handler = createMiddleware(monitor, { ...rest, trackRequests: false });
    const paths = ownPaths(rest);
    const tracker = trackRequests ? monitor.requests : null;
    if (tracker) tracker.enable();

    async function systemHealthPlugin(fastify) {
        const serve = (request, reply) => {
            reply.hijack();
            handler(request.raw, reply.raw, () => {
                reply.raw.statusCode = 404;
                reply.raw.end('Not found');
            });
        };
        for (const url of paths) {
            fastify.route({ method: ['GET', 'OPTIONS'], url, handler: serve });
        }
        if (!tracker) return;

        const finish = (request, reply, aborted) => {
            if (request[DONE] || request[START] === undefined) return;
            request[DONE] = true;
            let route = null;
            try {
                route = routeLabel
                    ? routeLabel(request, reply)
                    : (request.routeOptions && request.routeOptions.url) || request.routerPath || null;
            } catch (_) {
                route = null;
            }
            tracker.end({ method: request.method, route, status: reply.statusCode, startedAt: request[START], aborted });
        };

        fastify.addHook('onRequest', (request, reply, done) => {
            if (!paths.includes(pathnameOf(request.raw.url))) request[START] = tracker.begin();
            done();
        });
        fastify.addHook('onResponse', (request, reply, done) => {
            finish(request, reply, false);
            done();
        });
        if (typeof fastify.addHook === 'function') {
            try {
                fastify.addHook('onRequestAbort', (request, done) => {
                    finish(request, { statusCode: 0 }, true);
                    done();
                });
            } catch (_) { /* older Fastify without onRequestAbort */ }
        }
    }

    // Same effect as wrapping with fastify-plugin: hooks apply to the whole
    // app, not just this plugin's scope.
    systemHealthPlugin[Symbol.for('skip-override')] = true;
    systemHealthPlugin[Symbol.for('fastify.display-name')] = 'system-health-checker';
    return systemHealthPlugin;
}

/**
 * app.use(monitor.koa({ auth: { username, password } }))   // before your router
 */
function createKoaMiddleware(monitor, options = {}) {
    const { trackRequests = true, routeLabel, ...rest } = options;
    const handler = createMiddleware(monitor, { ...rest, trackRequests: false });
    const paths = ownPaths(rest);
    const tracker = trackRequests ? monitor.requests : null;
    if (tracker) tracker.enable();

    return async function systemHealthKoa(ctx, next) {
        if (paths.includes(pathnameOf(ctx.req.url))) {
            ctx.respond = false;
            await new Promise((resolve) => {
                ctx.res.once('finish', resolve);
                ctx.res.once('close', resolve);
                handler(ctx.req, ctx.res, () => {
                    ctx.res.statusCode = 404;
                    ctx.res.end('Not found');
                });
            });
            return;
        }
        if (!tracker) return next();

        const startedAt = tracker.begin();
        let status = 500;
        try {
            await next();
            status = ctx.status;
        } catch (err) {
            status = (err && (err.status || err.statusCode)) || 500;
            throw err;
        } finally {
            let route = null;
            try {
                route = routeLabel ? routeLabel(ctx) : (ctx._matchedRoute ? String(ctx._matchedRoute) : null);
            } catch (_) {
                route = null;
            }
            tracker.end({ method: ctx.method, route, status, startedAt });
        }
    };
}

module.exports = { createFastifyPlugin, createKoaMiddleware };
