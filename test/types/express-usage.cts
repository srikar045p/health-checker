// The middleware must be accepted by Express's app.use() without casts.
import express = require('express');
import monitor = require('system-health-checker');

const app = express();
app.use(monitor.middleware({ auth: { username: 'admin', password: 'secret' } }));
app.use('/admin', monitor.middleware({ auth: false }));
app.get('/_custom', (req, res) => {
    res.json(monitor.getHealthResponse({ since: typeof req.query.since === 'string' ? req.query.since : undefined }));
});

// Request tracking, probes and checks
const m2 = monitor.createMonitor({
    checks: {
        db: async () => { await Promise.resolve(); },
        api: { url: 'https://example.com/health', expectStatus: [200, 204] }
    },
    requestLatencyP95Ms: 500
});
app.use(m2.middleware({ auth: false, probes: { thresholds: { diskPercent: 95 } }, routeLabel: (req) => req.url ?? null }));
app.use(m2.trackRequests());
const sm = m2.statusMonitor({ title: 'API', healthChecks: [{ protocol: 'http', host: 'localhost', path: '/admin/health', port: 3000 }], chartVisibility: { mem: false } });
app.use(sm);
app.get('/status', sm.pageRoute);
m2.setReady(false);
void m2.getReadiness().then((r) => r.status === 'ok');
const w = m2.getCurrentHealth().data?.requests;
const p95: number | null | undefined = w?.latency?.p95Ms;
void p95;
// @ts-expect-error probes thresholds take numbers
m2.middleware({ auth: false, probes: { thresholds: { diskPercent: 'high' } } });
