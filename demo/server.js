const express = require('express');
const path = require('path');
const monitor = require('../index');

const app = express();
const PORT = process.env.PORT || 3000;

// 1. Start collecting metrics.
monitor.start();

// 2. Metrics endpoint. In production, put this behind authentication:
//    it reveals hostname, IP addresses and OS details.
//    `since` lets the dashboard download only new samples.
app.get('/_system-health', (req, res) => {
    res.json(monitor.getHealthResponse({ since: req.query.since }));
});

// 3. Optional: a ready-made dashboard page.
app.get('/dashboard', (req, res) => {
    res.send(monitor.getSystemHealthUI('/_system-health'));
});

// Serve the client library for the embedded example.
app.use('/client', express.static(path.join(__dirname, '../client')));

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, () => {
    console.log(`Demo running at http://localhost:${PORT}`);
    console.log(`- Embedded dashboard: http://localhost:${PORT}/`);
    console.log(`- Instant dashboard:  http://localhost:${PORT}/dashboard`);
});
