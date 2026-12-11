'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { SystemHealthMonitor } = require('../index');

function makeMonitor() {
    const m = new SystemHealthMonitor();
    m.healthHistory = [
        { timestamp: '2026-01-01T00:00:01.000Z', system: {}, memory: {} },
        { timestamp: '2026-01-01T00:00:02.000Z', system: {}, memory: {} }
    ];
    return m;
}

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

const basic = (u, p) => `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`;

test('middleware() refuses to start without an auth setting', () => {
    const m = makeMonitor();
    assert.throws(() => m.middleware({ autoStart: false }), /auth/);
    assert.throws(() => m.middleware({ autoStart: false, auth: { token: '' } }), /token/);
});

test('auth: false serves JSON and the dashboard; other paths get 404 without next()', async () => {
    const m = makeMonitor();
    await serve(m.middleware({ auth: false, autoStart: false }), async (base) => {
        const api = await fetch(`${base}/_system-health`);
        assert.equal(api.status, 200);
        assert.equal(api.headers.get('cache-control'), 'no-store');
        const body = await api.json();
        assert.equal(body.history.length, 2);

        const page = await fetch(`${base}/_system-health/dashboard`);
        assert.equal(page.status, 200);
        assert.match(page.headers.get('content-type'), /text\/html/);
        assert.match(await page.text(), /"apiEndpoint":"\/_system-health"/);

        assert.equal((await fetch(`${base}/other`)).status, 404);
        assert.equal((await fetch(`${base}/_system-health`, { method: 'POST' })).status, 405);
    });
});

test('since query is honoured', async () => {
    const m = makeMonitor();
    await serve(m.middleware({ auth: false, autoStart: false }), async (base) => {
        const body = await (await fetch(`${base}/_system-health?since=2026-01-01T00:00:01.000Z`)).json();
        assert.equal(body.history.length, 1);
    });
});

test('basic auth: challenge, wrong password, right password', async () => {
    const m = makeMonitor();
    await serve(m.middleware({ auth: { username: 'admin', password: 's3cret' }, autoStart: false }), async (base) => {
        const none = await fetch(`${base}/_system-health/dashboard`);
        assert.equal(none.status, 401);
        assert.match(none.headers.get('www-authenticate'), /^Basic realm="System Health"/);

        const wrong = await fetch(`${base}/_system-health`, { headers: { Authorization: basic('admin', 'nope') } });
        assert.equal(wrong.status, 401);

        const right = await fetch(`${base}/_system-health`, { headers: { Authorization: basic('admin', 's3cret') } });
        assert.equal(right.status, 200);

        const colon = await fetch(`${base}/_system-health`, { headers: { Authorization: basic('admin', 's3cret:extra') } });
        assert.equal(colon.status, 401);
    });
});

test('token auth: Bearer header and X-Health-Token', async () => {
    const m = makeMonitor();
    await serve(m.middleware({ auth: { token: 'abc123' }, autoStart: false }), async (base) => {
        assert.equal((await fetch(`${base}/_system-health`)).status, 401);
        assert.equal((await fetch(`${base}/_system-health`, { headers: { Authorization: 'Bearer wrong' } })).status, 401);
        assert.equal((await fetch(`${base}/_system-health`, { headers: { Authorization: 'Bearer abc123' } })).status, 200);
        assert.equal((await fetch(`${base}/_system-health`, { headers: { 'X-Health-Token': 'abc123' } })).status, 200);
    });
});

test('function auth: async false gives 403, a throw gives 500', async () => {
    const m = makeMonitor();
    await serve(m.middleware({ auth: async (req) => req.headers['x-admin'] === 'yes', autoStart: false }), async (base) => {
        assert.equal((await fetch(`${base}/_system-health`)).status, 403);
        assert.equal((await fetch(`${base}/_system-health`, { headers: { 'X-Admin': 'yes' } })).status, 200);
    });
    await serve(m.middleware({ auth: () => { throw new Error('db down'); }, autoStart: false }), async (base) => {
        assert.equal((await fetch(`${base}/_system-health`)).status, 500);
    });
});

test('CORS: preflight passes without credentials; only listed origins are allowed', async () => {
    const m = makeMonitor();
    const handler = m.middleware({ auth: { token: 't' }, cors: ['https://app.example.com'], autoStart: false });
    await serve(handler, async (base) => {
        const pre = await fetch(`${base}/_system-health`, {
            method: 'OPTIONS',
            headers: { Origin: 'https://app.example.com', 'Access-Control-Request-Method': 'GET' }
        });
        assert.equal(pre.status, 204);
        assert.equal(pre.headers.get('access-control-allow-origin'), 'https://app.example.com');
        assert.equal(pre.headers.get('access-control-allow-credentials'), 'true');
        assert.match(pre.headers.get('access-control-allow-headers'), /Authorization/);

        const other = await fetch(`${base}/_system-health`, { headers: { Origin: 'https://evil.example', Authorization: 'Bearer t' } });
        assert.equal(other.headers.get('access-control-allow-origin'), null);
    });
});

test('custom path and dashboard: false', async () => {
    const m = makeMonitor();
    await serve(m.middleware({ auth: false, path: 'internal/health/', dashboard: false, autoStart: false }), async (base) => {
        assert.equal((await fetch(`${base}/internal/health`)).status, 200);
        assert.equal((await fetch(`${base}/internal/health/dashboard`)).status, 404);
    });
});

test('Express: passes other routes to next() and uses the mount prefix for the dashboard', async () => {
    const express = require('express');
    const m = makeMonitor();
    const app = express();
    app.use('/admin', m.middleware({ auth: false, autoStart: false }));
    app.get('/hello', (req, res) => res.send('world'));
    await serve(app, async (base) => {
        assert.equal(await (await fetch(`${base}/hello`)).text(), 'world');
        assert.equal((await fetch(`${base}/admin/_system-health`)).status, 200);
        const html = await (await fetch(`${base}/admin/_system-health/dashboard`)).text();
        assert.match(html, /"apiEndpoint":"\/admin\/_system-health"/);
    });
});

test('autoStart starts the monitor once', () => {
    const m = makeMonitor();
    m.middleware({ auth: false });
    assert.ok(m.monitoringInterval);
    m.stop();
});
