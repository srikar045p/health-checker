const express = require('express');
const path = require('path');
const monitor = require('../index');

const app = express();
const PORT = process.env.PORT || 3000;

// Serves GET /_system-health (JSON) and GET /_system-health/dashboard (page),
// and starts the monitor.
//
// `auth: false` is for this local demo only. In a real app use, for example:
//   auth: { username: 'admin', password: process.env.HEALTH_PASSWORD }
app.use(monitor.middleware({ auth: false, probes: true }));

// Routes so the request panels have something to show.
app.get('/api/hello/:name', (req, res) => res.json({ hello: req.params.name }));

// Short link to the ready-made dashboard.
app.get('/dashboard', (req, res) => res.redirect('/_system-health/dashboard'));

// Serve the client library for the embedded example page.
app.use('/client', express.static(path.join(__dirname, '../client')));

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, () => {
    console.log(`Demo running at http://localhost:${PORT}`);
    console.log(`- Embedded dashboard: http://localhost:${PORT}/`);
    console.log(`- Ready-made page:    http://localhost:${PORT}/dashboard`);
    console.log(`- Raw JSON:           http://localhost:${PORT}/_system-health`);
});
