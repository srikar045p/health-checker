// Compile-only checks for CommonJS consumers (npm run test:types).
import monitor = require('system-health-checker');
import http = require('http');

monitor.start();
monitor.start(2000);
monitor.start({ intervalMs: 2000, logging: { dir: './logs', retentionDays: 3 } });
monitor.configure({ memoryAlertPercent: 85, networkExclude: /^lo$/ });

const res: monitor.HealthResponse = monitor.getHealthResponse({ since: new Date() });
const status: 'starting' | 'healthy' | 'warning' | 'stale' = res.status;
const cpu: number | null | undefined = res.data?.system.cpuPercent;
const disks: monitor.DiskInfo[] = res.history[0]?.disk ?? [];

const current = monitor.getCurrentHealth();
if (current.data) {
    const used: number = current.data.memory.systemUsed;
    const speed = current.data.network.speed;
    if (speed) {
        const rx: number = speed.rx_sec;
    }
}

const other = new monitor.SystemHealthMonitor().configure({ intervalMs: 1000 });
const interval: number = other.options.intervalMs;

http.createServer(monitor.middleware({ auth: { token: 'x' } })).listen(0);
monitor.middleware({ auth: { username: 'a', password: 'b' }, cors: ['https://a.example'] });
monitor.middleware({ auth: async (req) => req.headers['x-admin'] === '1' });
monitor.middleware({ auth: false, clientOptions: { refreshInterval: 5000 } });

// @ts-expect-error auth is required
monitor.middleware({});
// @ts-expect-error intervalMs must be a number
monitor.start({ intervalMs: 'fast' });

const independent = monitor.createMonitor({ scope: 'host', includeNetworkMounts: true });
const sample = independent.getCurrentHealth().data;
if (sample) {
    const scope: 'host' | 'container' = sample.memory.scope;
    const limit: number | null = sample.container?.memoryLimit ?? null;
    const hostTotal: number = sample.memory.host.total;
    const elu: number | null = sample.process.eventLoopUtilization.percent;
    void scope; void limit; void hostTotal; void elu;
}
// @ts-expect-error scope must be auto, host or container
monitor.createMonitor({ scope: 'pod' });

void status; void cpu; void disks; void interval;
