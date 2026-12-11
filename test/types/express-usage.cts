// The middleware must be accepted by Express's app.use() without casts.
import express = require('express');
import monitor = require('@srikarp/system-health-monitor');

const app = express();
app.use(monitor.middleware({ auth: { username: 'admin', password: 'secret' } }));
app.use('/admin', monitor.middleware({ auth: false }));
app.get('/_custom', (req, res) => {
    res.json(monitor.getHealthResponse({ since: typeof req.query.since === 'string' ? req.query.since : undefined }));
});
