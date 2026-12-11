// Backend shared by the React and Angular examples.
// Start it with `npm start` in this folder, then start one of the frontends.
const express = require('express');
const monitor = require('@srikarp/system-health-monitor');

const app = express();

// Serves GET /_system-health (JSON) and GET /_system-health/dashboard (HTML).
// Basic auth: the browser shows a login prompt. The frontends' dev servers
// proxy /_system-health here, so the same credentials apply there.
app.use(monitor.middleware({
    auth: {
        username: process.env.HEALTH_USER || 'admin',
        password: process.env.HEALTH_PASSWORD || 'change-me'
    }
}));

const port = process.env.PORT || 3000;
app.listen(port, () => {
    console.log(`Health API:       http://localhost:${port}/_system-health`);
    console.log(`Ready dashboard:  http://localhost:${port}/_system-health/dashboard`);
    console.log('Login: admin / change-me (set HEALTH_USER and HEALTH_PASSWORD to change)');
});
