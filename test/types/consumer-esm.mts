// Compile-only checks for ES module consumers.
import monitor, { SystemHealthMonitor, type HealthSample, type MiddlewareOptions } from '@srikarp/system-health-monitor';

monitor.start();
const second = new SystemHealthMonitor();
second.configure({ diskRefreshMs: 5000 });

const opts: MiddlewareOptions = { auth: { token: 't' }, path: '/health' };
monitor.middleware(opts);

const history: HealthSample[] = monitor.getHealthHistory(10);
const first: string | undefined = history[0]?.timestamp;
void first;
