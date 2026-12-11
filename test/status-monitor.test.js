'use strict';

// The three usage patterns from express-status-monitor's README, with only
// the require changed to system-health-checker.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const express = require('express');
const { createMonitor } = require('../index');

async function serve(app, fn) {
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        await fn(base, server.address().port);
    } finally {
        // Node 18's close() waits for keep-alive sockets; close them explicitly.
        if (server.closeAllConnections) server.closeAllConnections();
        await new Promise((r) => server.close(r));
    }
}

const quiet = (fn) => async () => {
    const warn = console.warn;
    console.warn = () => {};
    try { await fn(); } finally { console.warn = warn; }
};

test('pattern 1: app.use(statusMonitor()) serves /status and tracks routes', quiet(async () => {
    const m = createMonitor();
    const app = express();
    app.use(m.statusMonitor());
    app.get('/users/:id', (req, res) => res.json({}));
    app.get('/admin/stats', (req, res) => res.end());
    await serve(app, async (base) => {
        await fetch(`${base}/users/1`);
        await fetch(`${base}/admin/stats`);
        const page = await fetch(`${base}/status`);
        assert.equal(page.status, 200);
        const html = await page.text();
        assert.match(html, /<title>Express Status<\/title>/);
        assert.match(html, /"apiEndpoint":"\/status\?format=json"/);
        const data = await (await fetch(`${base}/status?format=json`)).json();
        assert.ok(data.serverTime);
        const w = m.requests.takeWindow();
        assert.deepEqual(w.routes.map((r) => r.route), ['/users/:id'], '/admin is ignored by default, like express-status-monitor');
    });
    m.stop();
}));

test('pattern 2: statusMonitor + pageRoute behind your own login', quiet(async () => {
    const m = createMonitor();
    const ensureLoggedIn = (req, res, next) => (req.headers['x-user'] ? next() : res.status(401).end());
    const statusMonitor = m.statusMonitor();
    const app = express();
    app.use(statusMonitor);
    app.get('/status', ensureLoggedIn, statusMonitor.pageRoute);
    await serve(app, async (base) => {
        // app.use() sees /status first and serves it, exactly as express-status-monitor does.
        assert.equal((await fetch(`${base}/status`)).status, 200);
    });

    const m2 = createMonitor();
    const sm2 = m2.statusMonitor({ path: '' });
    const app2 = express();
    app2.use(sm2.middleware);
    app2.get('/status', ensureLoggedIn, sm2.pageRoute);
    await serve(app2, async (base) => {
        assert.equal((await fetch(`${base}/status`)).status, 401, 'path "" leaves /status to your protected route');
        assert.equal((await fetch(`${base}/status?format=json`)).status, 401, 'the data URL is protected too');
        const ok = await fetch(`${base}/status?format=json`, { headers: { 'X-User': 'me' } });
        assert.equal(ok.status, 200);
    });
    m.stop();
    m2.stop();
}));

test('pattern 3: healthChecks, title, chartVisibility and built-in auth', async () => {
    const m = createMonitor();
    const app = express();
    app.get('/admin/health/ok', (req, res) => res.send('ok'));
    app.get('/admin/health/down', (req, res) => res.status(500).end());
    await serve(app, async (base, port) => {
        const sm = m.statusMonitor({
            title: 'Orders <API>',
            auth: { username: 'admin', password: 'pw' },
            chartVisibility: { mem: false, responseTime: false, rps: false, statusCodes: false },
            healthChecks: [
                { protocol: 'http', host: '127.0.0.1', path: '/admin/health/ok', port: String(port) },
                { protocol: 'http', host: '127.0.0.1', path: '/admin/health/down', port: String(port) }
            ]
        });
        const wrapper = express();
        wrapper.use(sm);
        await serve(wrapper, async (wb) => {
            assert.equal((await fetch(`${wb}/status`)).status, 401);
            const auth = { Authorization: `Basic ${Buffer.from('admin:pw').toString('base64')}` };
            const html = await (await fetch(`${wb}/status`, { headers: auth })).text();
            assert.match(html, /<title>Orders &lt;API&gt;<\/title>/);
            assert.match(html, /"panels":\{"memory":false,"requests":false\}/);
            const result = await m.runChecks();
            const statuses = Object.values(result.checks).map((c) => c.status).sort();
            assert.deepEqual(statuses, ['fail', 'ok']);
            // Stop the monitor before the servers close: its health checks
            // would otherwise keep calling the app under test.
            m.stop();
        });
    });
});

test('statusMonitor warns once when there is no authentication', () => {
    const messages = [];
    const warn = console.warn;
    console.warn = (msg) => messages.push(msg);
    try {
        // Fresh module state so the once-only flag is clean.
        delete require.cache[require.resolve('../lib/status-monitor')];
        const { createStatusMonitor } = require('../lib/status-monitor');
        const m = createMonitor();
        createStatusMonitor(m, {});
        createStatusMonitor(m, {});
        m.stop();
    } finally {
        console.warn = warn;
    }
    assert.equal(messages.length, 1);
    assert.match(messages[0], /without authentication/);
});
