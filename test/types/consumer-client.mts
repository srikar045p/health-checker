// Compile-only checks for the browser client.
import SystemHealthClient from 'system-health-checker/client';
import Legacy from 'system-health-checker/client/system-health-client';

const dashboard = SystemHealthClient.initMonitor('health', {
    apiEndpoint: '/_system-health',
    headers: { Authorization: 'Bearer t' },
    credentials: 'include',
    chartJsUrl: null,
    chartColors: { cpu: '#00ff00' }
});
dashboard?.destroy();
Legacy.stop();

// @ts-expect-error credentials must be a fetch credentials mode
SystemHealthClient.initMonitor('health', { credentials: 'always' });

SystemHealthClient.initMonitor('x', { title: 'API', panels: { memory: false } });
