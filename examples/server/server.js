// Backend shared by the React and Angular examples.
// Start it with `npm start` in this folder, then start one of the frontends.
const express = require('express');
const monitor = require('system-health-checker');

const app = express();

// Serves GET /_system-health (JSON) and GET /_system-health/dashboard (HTML).
// Basic auth: the browser shows a login prompt. The frontends' dev servers
// proxy /_system-health here, so the same credentials apply there.
app.use(monitor.middleware({
    auth: {
        username: process.env.HEALTH_USER || 'admin',
        password: process.env.HEALTH_PASSWORD || 'change-me'
    },
    // GET /healthz and /readyz for Kubernetes or a load balancer (no login).
    probes: true
}));

// A couple of routes so the request panels have something to show.
app.get('/api/hello/:name', (req, res) => res.json({ hello: req.params.name }));
app.get('/api/slow', (req, res) => setTimeout(() => res.json({ ok: true }), 200));

const port = process.env.PORT || 3000;
app.listen(port, () => {
    console.log(`Health API:       http://localhost:${port}/_system-health`);
    console.log(`Ready dashboard:  http://localhost:${port}/_system-health/dashboard`);
    console.log(`Probes:           http://localhost:${port}/healthz and /readyz`);
    console.log(`Try some traffic: http://localhost:${port}/api/hello/world`);
    console.log('Login: admin / change-me (set HEALTH_USER and HEALTH_PASSWORD to change)');
});
