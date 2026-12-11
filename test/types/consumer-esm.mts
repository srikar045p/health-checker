// Compile-only checks for ES module consumers.
import monitor, { SystemHealthMonitor, createMonitor, type HealthSample, type MiddlewareOptions, type ContainerInfo } from 'system-health-checker';

monitor.start();
const second = new SystemHealthMonitor();
second.configure({ diskRefreshMs: 5000 });

const opts: MiddlewareOptions = { auth: { token: 't' }, path: '/health' };
monitor.middleware(opts);

const history: HealthSample[] = monitor.getHealthHistory(10);
const first: string | undefined = history[0]?.timestamp;
void first;

const m3 = createMonitor({ intervalMs: 1000 });
const c: ContainerInfo | null | undefined = m3.getCurrentHealth().data?.container;
void c;
