'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createMonitor } = require('../index');

const NODE_MAJOR = Number(process.versions.node.split('.')[0]);
// fastify@5 and @koa/router@15 (dev dependencies) require Node 20 or later.
const FRAMEWORKS_SKIP = NODE_MAJOR < 20 ? 'fastify 5 and @koa/router 15 need Node 20+' : false;


async function serve(handler, fn) {
    const server = http.createServer(handler);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        await fn(base);
    } finally {
        // Node 18's close() waits for keep-alive sockets; close them explicitly.
        if (server.closeAllConnections) server.closeAllConnections();
        await new Promise((r) => server.close(r));
    }
}

test('checks: functions, false, throws, timeouts, and HTTP checks', async () => {
    await serve((req, res) => { res.statusCode = req.url === '/up' ? 200 : 503; res.end(); }, async (base) => {
        const m = createMonitor({
            checkTimeoutMs: 200,
            checks: {
                ok: () => true,
                asyncOk: async () => 'anything but false',
                no: () => false,
                throws: async () => { throw new Error('ECONNREFUSED'); },
                slow: () => new Promise((r) => setTimeout(r, 2000)),
                // Real HTTP calls get a realistic timeout; slow CI runners
                // (Windows) can exceed the 200 ms default used above.
                httpUp: { url: `${base}/up`, timeoutMs: 5000 },
                httpDown: { url: `${base}/down`, timeoutMs: 5000 },
                httpExpected: { url: `${base}/down`, expectStatus: 503, timeoutMs: 5000 }
            }
        });
        const started = Date.now();
        const r = await m.runChecks();
        assert.ok(Date.now() - started < 1900, 'slow check (2 s) timed out instead of blocking');
        const s = Object.fromEntries(Object.entries(r.checks).map(([k, v]) => [k, v.status]));
        assert.deepEqual(s, { ok: 'ok', asyncOk: 'ok', no: 'fail', throws: 'fail', slow: 'fail', httpUp: 'ok', httpDown: 'fail', httpExpected: 'ok' });
        assert.equal(r.status, 'fail');
        assert.match(r.checks.slow.error, /timed out/);
        assert.match(r.checks.httpDown.error, /HTTP 503/);
    });
});

test('checks: concurrent callers share one run; results are cached for maxAgeMs', async () => {
    let calls = 0;
    const m = createMonitor({ checks: { db: async () => { calls += 1; await new Promise((r) => setTimeout(r, 50)); } } });
    await Promise.all([m.runChecks(), m.runChecks(), m.runChecks()]);
    assert.equal(calls, 1);
    await m.runChecks({ maxAgeMs: 10000 });
    assert.equal(calls, 1, 'cached');
    await m.runChecks({ maxAgeMs: 0 });
    assert.equal(calls, 2);
});

test('invalid check definitions are rejected early', () => {
    assert.throws(() => createMonitor({ checks: { bad: 42 } }), /must be a function/);
});

test('samples include checks; failing checks raise critical alerts', async () => {
    const m = createMonitor({ checks: { db: () => true, cache: () => false } });
    await m.collectHealthMetrics();
    const d = m.getCurrentHealth().data;
    assert.equal(d.checks.checks.db.status, 'ok');
    assert.deepEqual(m.alerts.map((a) => [a.type, a.level]), [['check', 'critical']]);
    assert.equal(m.getCurrentHealth().status, 'warning');
});

test('probes: liveness always 200; readiness 503 on failure without leaking errors', async () => {
    const m = createMonitor({ checks: { db: async () => { throw new Error('connect ECONNREFUSED 10.0.0.5:5432'); } } });
    const handler = m.middleware({ auth: { token: 'secret' }, autoStart: false, probes: true });
    await serve(handler, async (base) => {
        const live = await fetch(`${base}/healthz`);
        assert.equal(live.status, 200);
        assert.equal((await live.json()).status, 'ok');

        const ready = await fetch(`${base}/readyz`);
        assert.equal(ready.status, 503);
        const body = await ready.text();
        assert.ok(!body.includes('10.0.0.5'), 'error details hidden by default');
        assert.deepEqual(JSON.parse(body).reasons, ['checks failing']);

        assert.equal((await fetch(`${base}/_system-health`)).status, 401, 'metrics endpoint keeps its auth');
        assert.equal((await fetch(`${base}/readyz`, { method: 'POST' })).status, 405);
    });
});

test('probes: verbose shows errors; custom paths; probe auth; setReady(false)', async () => {
    const m = createMonitor({ checks: { db: () => { throw new Error('boom'); } } });
    const handler = m.middleware({
        auth: false,
        autoStart: false,
        probes: { livenessPath: '/live', readinessPath: '/ready', verbose: true, auth: { token: 'probe' }, cacheMs: 0 }
    });
    await serve(handler, async (base) => {
        assert.equal((await fetch(`${base}/ready`)).status, 401);
        const ready = await fetch(`${base}/ready`, { headers: { Authorization: 'Bearer probe' } });
        assert.equal((await ready.json()).checks.db.error, 'boom');
        assert.equal((await fetch(`${base}/healthz`)).status, 404, 'default path not served when customised');

        m.configure({ checks: { db: () => true } });
        assert.equal((await fetch(`${base}/ready`, { headers: { Authorization: 'Bearer probe' } })).status, 200);
        m.setReady(false);
        const down = await fetch(`${base}/ready`, { headers: { Authorization: 'Bearer probe' } });
        assert.equal(down.status, 503);
        assert.deepEqual((await down.json()).reasons, ['shutting down']);
    });
});

test('probes: thresholds on memory and disk', async () => {
    const m = createMonitor();
    m.healthHistory = [{ timestamp: new Date().toISOString(), memory: { usagePercent: 97 }, disk: [{ mount: '/', usagePercent: 99 }, { mount: '/data', usagePercent: 10 }] }];
    const r = await m.getReadiness({ thresholds: { memoryPercent: 95, diskPercent: 98 } });
    assert.equal(r.status, 'fail');
    assert.deepEqual(r.reasons, ['memory 97% > 95%', 'disk / 99% > 98%']);
    assert.equal((await m.getReadiness()).status, 'ok', 'no thresholds, no checks: ready');
});

test('probes are not counted as application requests', async () => {
    const express = require('express');
    const m = createMonitor();
    const app = express();
    app.use(m.middleware({ auth: false, autoStart: false, probes: true }));
    app.get('/work', (req, res) => res.end());
    await serve(app, async (base) => {
        await fetch(`${base}/healthz`);
        await fetch(`${base}/readyz`);
        await fetch(`${base}/work`);
        assert.equal(m.requests.takeWindow().count, 1);
    });
});

test('Fastify and Koa adapters serve probes too', { skip: FRAMEWORKS_SKIP }, async () => {
    const m = createMonitor({ checks: { db: () => false } });
    const fastify = require('fastify')();
    fastify.register(m.fastify({ auth: false, autoStart: false, probes: true }));
    await fastify.listen({ port: 0, host: '127.0.0.1' });
    const fb = `http://127.0.0.1:${fastify.server.address().port}`;
    assert.equal((await fetch(`${fb}/healthz`)).status, 200);
    assert.equal((await fetch(`${fb}/readyz`)).status, 503);
    await fastify.close();

    const Koa = require('koa');
    const app = new Koa();
    app.use(m.koa({ auth: false, autoStart: false, probes: true }));
    await serve(app.callback(), async (kb) => {
        assert.equal((await fetch(`${kb}/healthz`)).status, 200);
        assert.equal((await fetch(`${kb}/readyz`)).status, 503);
    });
});
