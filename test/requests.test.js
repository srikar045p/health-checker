'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { RequestTracker, percentile } = require('../lib/requests');
const { createMonitor } = require('../index');

const NODE_MAJOR = Number(process.versions.node.split('.')[0]);
// fastify@5 and @koa/router@15 (dev dependencies) require Node 20 or later.
const FRAMEWORKS_SKIP = NODE_MAJOR < 20 ? 'fastify 5 and @koa/router 15 need Node 20+' : false;


async function listen(server) {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${server.address().port}`;
}

test('percentile picks the nearest-rank value', () => {
    const sorted = Array.from({ length: 100 }, (_, i) => i + 1);
    assert.equal(percentile(sorted, 50), 50);
    assert.equal(percentile(sorted, 95), 95);
    assert.equal(percentile(sorted, 99), 99);
    assert.equal(percentile([], 50), null);
});

test('tracker: window figures, status classes and reset', () => {
    const t = new RequestTracker();
    assert.equal(t.takeWindow(), null, 'null until tracking is used');
    for (let i = 1; i <= 100; i++) t.record({ method: 'get', route: '/a/:id', status: 200, durationMs: i });
    t.record({ method: 'POST', route: '/pay', status: 503, durationMs: 5 });
    t.record({ method: 'GET', route: null, status: 404, durationMs: 1 });
    t.record({ method: 'GET', route: '/a/:id', status: 0, durationMs: 2, aborted: true });
    const w = t.takeWindow(t._windowStart + 2000);
    assert.equal(w.count, 103);
    assert.equal(w.perSecond, 51.5);
    assert.deepEqual(w.status, { '2xx': 100, '3xx': 0, '4xx': 1, '5xx': 1, other: 0 });
    assert.equal(w.aborted, 1);
    assert.equal(w.errorRate, 1);
    assert.equal(w.latency.maxMs, 100);
    assert.equal(w.routes[0].route, '/a/:id');
    assert.equal(w.routes[0].method, 'GET');
    assert.ok(w.routes.some((r) => r.route === '(unmatched)'));
    const next = t.takeWindow();
    assert.equal(next.count, 0);
    assert.equal(next.latency, null);
    assert.equal(next.totalSinceStart, 103);
});

test('tracker: distinct routes are capped; extras count as (other)', () => {
    const t = new RequestTracker({ maxRoutes: 3 });
    for (let i = 0; i < 10; i++) t.record({ method: 'GET', route: `/r${i}`, status: 200, durationMs: 1 });
    const routes = t.takeWindow().routes.map((r) => r.route);
    assert.deepEqual(routes.sort(), ['(other)', '/r0', '/r1', '/r2'].sort());
});

test('tracker: memory stays bounded under heavy traffic', () => {
    const t = new RequestTracker({ reservoirSize: 500 });
    for (let i = 0; i < 50000; i++) t.record({ method: 'GET', route: '/x', status: 200, durationMs: i % 100 });
    assert.equal(t._window.latency.values.length, 500);
    const w = t.takeWindow();
    assert.equal(w.count, 50000);
    assert.ok(w.latency.p50Ms >= 40 && w.latency.p50Ms <= 60, `p50 ${w.latency.p50Ms}`);
});

test('Express: route templates (nested routers), 404s and own endpoints', async () => {
    const express = require('express');
    const m = createMonitor();
    const app = express();
    app.use(m.middleware({ auth: false, autoStart: false }));
    const api = express.Router();
    api.get('/users/:id', (req, res) => res.json({ id: req.params.id }));
    app.use('/api', api);
    app.get('/boom', (req, res) => res.status(500).end());
    const server = http.createServer(app);
    const base = await listen(server);
    try {
        for (let i = 0; i < 3; i++) await fetch(`${base}/api/users/${i}`);
        await fetch(`${base}/boom`);
        await fetch(`${base}/nothing-here`);
        await fetch(`${base}/_system-health`);
        await fetch(`${base}/_system-health/dashboard`);
        const w = m.requests.takeWindow();
        assert.equal(w.count, 5, 'monitor endpoints are not counted');
        assert.deepEqual(w.routes.map((r) => `${r.method} ${r.route} ${r.count}`).sort(), [
            'GET (unmatched) 1', 'GET /api/users/:id 3', 'GET /boom 1'
        ]);
        assert.equal(w.inFlight, 0);
    } finally {
        if (server.closeAllConnections) server.closeAllConnections();
        server.close();
    }
});

test('Express: trackRequests: false and custom routeLabel', async () => {
    const express = require('express');
    const off = createMonitor();
    const app = express();
    app.use(off.middleware({ auth: false, autoStart: false, trackRequests: false }));
    app.get('/x', (req, res) => res.end());
    const s1 = http.createServer(app);
    const b1 = await listen(s1);
    await fetch(`${b1}/x`);
    if (s1.closeAllConnections) s1.closeAllConnections();
    s1.close();
    assert.equal(off.requests.takeWindow(), null);

    const labelled = createMonitor();
    const handler = labelled.middleware({ auth: false, autoStart: false, routeLabel: (req) => (req.url.startsWith('/v2') ? '/v2/*' : null) });
    const s2 = http.createServer((req, res) => handler(req, res, () => res.end('ok')));
    const b2 = await listen(s2);
    await fetch(`${b2}/v2/thing/123`);
    if (s2.closeAllConnections) s2.closeAllConnections();
    s2.close();
    assert.equal(labelled.requests.takeWindow().routes[0].route, '/v2/*');
});

test('trackRequests() standalone middleware', async () => {
    const express = require('express');
    const m = createMonitor();
    const app = express();
    app.use(m.trackRequests());
    app.get('/items/:id', (req, res) => res.end());
    const server = http.createServer(app);
    const base = await listen(server);
    await fetch(`${base}/items/9`);
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
    assert.equal(m.requests.takeWindow().routes[0].route, '/items/:id');
});

test('Fastify plugin: endpoint with auth, route templates, errors, 404s', { skip: FRAMEWORKS_SKIP }, async () => {
    const fastify = require('fastify')();
    const m = createMonitor();
    fastify.register(m.fastify({ auth: { token: 't' }, autoStart: false }));
    fastify.get('/items/:id', async (req) => ({ id: req.params.id }));
    fastify.get('/err', async () => { throw new Error('x'); });
    await fastify.listen({ port: 0, host: '127.0.0.1' });
    const base = `http://127.0.0.1:${fastify.server.address().port}`;
    try {
        await fetch(`${base}/items/1`);
        await fetch(`${base}/items/2`);
        await fetch(`${base}/err`);
        await fetch(`${base}/missing`);
        assert.equal((await fetch(`${base}/_system-health`)).status, 401);
        assert.equal((await fetch(`${base}/_system-health`, { headers: { Authorization: 'Bearer t' } })).status, 200);
        const w = m.requests.takeWindow();
        assert.equal(w.count, 4);
        assert.deepEqual(w.status, { '2xx': 2, '3xx': 0, '4xx': 1, '5xx': 1, other: 0 });
        assert.ok(w.routes.some((r) => r.route === '/items/:id' && r.count === 2));
    } finally {
        await fastify.close();
    }
});

test('Koa middleware: prefixed router templates, thrown errors, own endpoint', { skip: FRAMEWORKS_SKIP }, async () => {
    const Koa = require('koa');
    const Router = require('@koa/router');
    const m = createMonitor();
    const app = new Koa();
    app.silent = true;
    const router = new Router({ prefix: '/v1' });
    router.get('/orders/:id', (ctx) => { ctx.body = { id: ctx.params.id }; });
    router.get('/fail', () => { const e = new Error('nope'); e.status = 503; throw e; });
    app.use(m.koa({ auth: false, autoStart: false }));
    app.use(router.routes());
    const server = http.createServer(app.callback());
    const base = await listen(server);
    try {
        await fetch(`${base}/v1/orders/1`);
        await fetch(`${base}/v1/fail`);
        await fetch(`${base}/nope`);
        const own = await fetch(`${base}/_system-health`);
        assert.equal(own.status, 200);
        assert.ok((await own.json()).serverTime);
        const w = m.requests.takeWindow();
        assert.equal(w.count, 3);
        assert.deepEqual(w.routes.map((r) => `${r.route} ${r.count}`).sort(), ['(unmatched) 1', '/v1/fail 1', '/v1/orders/:id 1']);
        assert.equal(w.status['5xx'], 1);
    } finally {
        if (server.closeAllConnections) server.closeAllConnections();
        server.close();
    }
});

test('samples include the request window; alerts on error rate and latency', async () => {
    const m = createMonitor({ requestErrorRatePercent: 5, requestLatencyP95Ms: 100, requestAlertMinCount: 10 });
    for (let i = 0; i < 18; i++) m.requests.record({ method: 'GET', route: '/x', status: 200, durationMs: 250 });
    for (let i = 0; i < 2; i++) m.requests.record({ method: 'GET', route: '/x', status: 500, durationMs: 5 });
    await m.collectHealthMetrics();
    const d = m.getCurrentHealth().data;
    assert.equal(d.requests.count, 20);
    assert.deepEqual(m.alerts.map((a) => a.type).sort(), ['latency', 'requests']);

    const quiet = createMonitor();
    for (let i = 0; i < 5; i++) quiet.requests.record({ method: 'GET', route: '/x', status: 500, durationMs: 1 });
    await quiet.collectHealthMetrics();
    assert.equal(quiet.alerts.length, 0, 'below requestAlertMinCount');
});

test('no request tracking means samples carry requests: null', async () => {
    const m = createMonitor();
    await m.collectHealthMetrics();
    assert.equal(m.getCurrentHealth().data.requests, null);
});

test('fastPathname strips query, hash and trailing slashes; handles absolute-form URLs', () => {
    const { fastPathname } = require('../lib/middleware');
    assert.equal(fastPathname('/a/b?x=1'), '/a/b');
    assert.equal(fastPathname('/a/b/#frag'), '/a/b');
    assert.equal(fastPathname('/_system-health///'), '/_system-health');
    assert.equal(fastPathname('/'), '/');
    assert.equal(fastPathname(''), '/');
    assert.equal(fastPathname('http://proxy.example/readyz?x'), '/readyz');
});

test('client disconnects are counted as aborted, not as status codes', async () => {
    const express = require('express');
    const m = createMonitor();
    const app = express();
    app.use(m.middleware({ auth: false, autoStart: false }));
    app.get('/slow', (req, res) => setTimeout(() => { if (!res.writableEnded) res.end('late'); }, 300));
    const server = http.createServer(app);
    const base = await listen(server);
    try {
        const controller = new AbortController();
        const pending = fetch(`${base}/slow`, { signal: controller.signal }).catch(() => null);
        await new Promise((r) => setTimeout(r, 50));
        controller.abort();
        await pending;
        await new Promise((r) => setTimeout(r, 400));
        const w = m.requests.takeWindow();
        assert.equal(w.count, 1);
        assert.equal(w.aborted, 1);
        assert.equal(w.inFlight, 0);
        assert.equal(w.status['2xx'], 0);
    } finally {
        if (server.closeAllConnections) server.closeAllConnections();
        server.close();
    }
});
