# System Health Checker

A lightweight, zero-dependency Node.js package that monitors server health (CPU, memory, disk, network) and shows it on a live dashboard you can embed in any frontend.

![System Health Dashboard](https://raw.githubusercontent.com/srikar045p/system-health-checker/main/assets/dashboard-preview.jpg)

> **Moved:** this package was previously published as `@srikarp/system-health-monitor`. Replace it with `npm uninstall @srikarp/system-health-monitor && npm install system-health-checker` and change your imports to `system-health-checker`. Nothing else changes.

## Features

- **One line to add:** `app.use(monitor.middleware({ auth }))` serves a JSON endpoint and a dashboard page, with authentication built in.
- **Request metrics:** requests per second, status codes and p50/p95/p99 response times, per route template (`/users/:id`), for Express, Fastify and Koa.
- **Health checks and probes:** `/healthz` and `/readyz` for Kubernetes and load balancers, with your own database, cache and URL checks.
- **Drop-in for express-status-monitor:** change one `require` and keep your config.
- **Cross-platform:** Linux (including Alpine), macOS and Windows, tested on all three in CI.
- **Container-aware:** inside Docker or Kubernetes, memory and CPU are measured against the container's limits, and out-of-memory kills raise an alert.
- **Accurate memory:** "used" excludes reclaimable cache, so it matches what `free` and Task Manager call available.
- **Safe to embed:** every OS command has a timeout, collections never overlap, and the monitor never crashes or holds open your process.
- **Zero runtime dependencies.** The dashboard loads a pinned Chart.js version with an integrity hash, or a copy you host yourself.
- **TypeScript and ESM:** bundled types; works with `require` and `import`.
- **Framework agnostic:** plain JavaScript dashboard with React and Angular examples.

## Installation

```bash
npm install system-health-checker
```

Requires Node.js 18 or later.

## Quick start (Express)

```javascript
const express = require('express');
const monitor = require('system-health-checker');

const app = express();

app.use(monitor.middleware({
    auth: { username: 'admin', password: process.env.HEALTH_PASSWORD }
}));

app.listen(3000);
```

That's all. Open:

- `http://localhost:3000/_system-health/dashboard`: the dashboard (your browser asks for the username and password)
- `http://localhost:3000/_system-health`: the raw JSON

The middleware starts the monitor, passes every other request on to your routes, and also works with Connect and Node's built-in `http` module.

With ES modules or TypeScript:

```typescript
import monitor, { type HealthSample } from 'system-health-checker';
```

### Authentication

The endpoint reveals your hostname, IP and MAC addresses, OS version and process ID, so `auth` is required. Leaving it out is an error at startup.

| `auth` value | Use it for |
| --- | --- |
| `{ username, password }` | People opening the dashboard in a browser (HTTP basic auth). |
| `{ token }` | Scripts and monitoring tools. Send `Authorization: Bearer <token>` or `X-Health-Token: <token>`. |
| `(req) => boolean \| Promise<boolean>` | Reusing your app's own login, for example `(req) => req.session?.user?.isAdmin`. |
| `false` | No authentication. Local development only. |

Always serve the dashboard over HTTPS in production: basic auth and tokens are sent with every request.

### Without the middleware

If you prefer your own routes, the building blocks are still available:

```javascript
monitor.start();

app.get('/_system-health', requireAdmin, (req, res) => {
    res.json(monitor.getHealthResponse({ since: req.query.since }));
});

app.get('/dashboard', requireAdmin, (req, res) => {
    res.send(monitor.getSystemHealthUI('/_system-health'));
});
```

## Request metrics

Mount the middleware **before your routes** and every request is timed automatically. The dashboard adds "Requests per Second" (by status class), "Response Time" (p50, p95, p99) and a "Top Routes" table.

- Routes are grouped by their template (`GET /api/users/:id`), never the raw URL, so IDs and query strings don't create separate entries. Requests no route matched (404s, scanners) are grouped as `(unmatched)`, and the number of distinct routes is capped.
- The monitor's own endpoints and probes are not counted.
- Alerts: more than 5% of requests returning 5xx raises a warning (`requestErrorRatePercent`); set `requestLatencyP95Ms` to also alert on slow responses.
- Turn it off with `trackRequests: false`. Serving the endpoint yourself? Use `app.use(monitor.trackRequests())` before your routes.

### Fastify

```javascript
const fastify = require('fastify')();
const monitor = require('system-health-checker');

fastify.register(monitor.fastify({ auth: { username: 'admin', password: process.env.HEALTH_PASSWORD } }));
```

Route templates come from Fastify (`request.routeOptions.url`). Use the `path` option rather than Fastify's `prefix`.

### Koa

```javascript
const app = new Koa();
app.use(monitor.koa({ auth: { token: process.env.HEALTH_TOKEN } }));   // before your router
app.use(router.routes());
```

Route templates come from `@koa/router`, including router prefixes.

### NestJS

With the default Express adapter, add `app.use(monitor.middleware({ auth }))` in `main.ts` before `app.listen()`. With the Fastify adapter, register `monitor.fastify({ auth })` on `app.getHttpAdapter().getInstance()`.

## Health checks and probes (Kubernetes, load balancers)

Define checks once; they run on every sample (shown on the dashboard, with a critical alert when one fails) and behind the readiness probe:

```javascript
const { createMonitor } = require('system-health-checker');

const monitor = createMonitor({
    checks: {
        database: () => pool.query('SELECT 1'),               // throw or return false to fail
        cache: async () => (await redis.ping()) === 'PONG',
        payments: { url: 'https://payments.internal/health' } // any 2xx passes
    },
    checkTimeoutMs: 2000
});

app.use(monitor.middleware({ auth: { username: 'admin', password: process.env.HEALTH_PASSWORD }, probes: true }));
```

| Endpoint | Answers | Use it for |
| --- | --- | --- |
| `GET /healthz` | Always `200` while the process responds | Kubernetes `livenessProbe` |
| `GET /readyz` | `200`, or `503` when a check fails, a threshold is exceeded, or after `monitor.setReady(false)` | Kubernetes `readinessProbe`, load balancer health checks |

- Probes need no authentication by default (the kubelet sends none) and return only pass or fail per check. Error messages can contain internal host names, so they are included only with `probes: { verbose: true }`.
- Each check has a timeout, and concurrent probe requests share one run (results are reused for `cacheMs`, default 1 s), so many probes don't hammer your database.
- Liveness deliberately does not run your checks: a database outage should take a pod out of rotation, not restart it.

```javascript
// Fail readiness when memory or a disk is nearly full (off by default).
probes: { thresholds: { memoryPercent: 95, diskPercent: 95 } }

// Stop receiving traffic before shutting down.
process.on('SIGTERM', () => {
    monitor.setReady(false);
    setTimeout(() => {
        monitor.stop();   // stop sampling and health checks before closing
        server.close(() => process.exit(0));
    }, 10000);
});
```

```yaml
# Kubernetes
livenessProbe:
  httpGet: { path: /healthz, port: 3000 }
readinessProbe:
  httpGet: { path: /readyz, port: 3000 }
  periodSeconds: 5
```

## Migrating from express-status-monitor

Change the `require`; your config keeps working:

```javascript
// before
app.use(require('express-status-monitor')({ title: 'My API', healthChecks: [/* ... */] }));

// after
app.use(require('system-health-checker').statusMonitor({ title: 'My API', healthChecks: [/* ... */] }));
```

- The page is at `/status` as before, with CPU, memory, requests per second, response times, status codes and your `healthChecks`, plus disks, network and per-route figures.
- Supported config: `title`, `path`, `ignoreStartsWith` (default `/admin`, as before), `healthChecks`, `chartVisibility`. Socket.io options (`websocket`, `socketPath`, `port`, `spans`, `theme`, `iframe`) are accepted and ignored: the page updates over plain HTTP, so no socket.io dependency.
- `statusMonitor.middleware` and `statusMonitor.pageRoute` work as before for putting the page behind your own login. The page loads its data from the same URL with `?format=json`, so your login protects both.
- Add `auth: { username, password }` to protect the page without extra packages. Without any auth, a warning is logged once at startup.

Then `npm uninstall express-status-monitor`: that also removes socket.io 2.x and axios 0.26 and their known vulnerabilities.

## Frontend integration

To show the dashboard inside your own app instead of the ready-made page:

### React

```jsx
import { useEffect, useRef } from 'react';
import SystemHealthClient from 'system-health-checker/client';

export default function HealthDashboard() {
    const ref = useRef(null);
    useEffect(() => {
        const dashboard = SystemHealthClient.initMonitor(ref.current, { apiEndpoint: '/_system-health' });
        return () => dashboard?.destroy();
    }, []);
    return <div ref={ref} />;
}
```

Full app: [`examples/react-vite`](examples/react-vite).

### Angular

```typescript
import { AfterViewInit, Component, ElementRef, OnDestroy, viewChild } from '@angular/core';
import SystemHealthClient from 'system-health-checker/client';

@Component({ selector: 'app-health-dashboard', template: '<div #host></div>' })
export class HealthDashboardComponent implements AfterViewInit, OnDestroy {
    private readonly host = viewChild.required<ElementRef<HTMLDivElement>>('host');
    private dashboard?: ReturnType<typeof SystemHealthClient.initMonitor>;

    ngAfterViewInit() {
        this.dashboard = SystemHealthClient.initMonitor(this.host().nativeElement, { apiEndpoint: '/_system-health' });
    }

    ngOnDestroy() {
        this.dashboard?.destroy();
    }
}
```

Full app: [`examples/angular`](examples/angular).

### Plain HTML

Serve `client/system-health-client.js` from your backend (or copy it into your public folder):

```html
<div id="health-dashboard"></div>
<script src="/path/to/system-health-client.js"></script>
<script>
    SystemHealthClient.initMonitor('health-dashboard', { apiEndpoint: '/_system-health' });
</script>
```

### Dashboard on a different domain

If your frontend (say `https://app.example.com`) calls an API on another origin, allow that origin and send credentials:

```javascript
// Backend
app.use(monitor.middleware({ auth: { token: process.env.HEALTH_TOKEN }, cors: ['https://app.example.com'] }));

// Frontend
SystemHealthClient.initMonitor('health-dashboard', {
    apiEndpoint: 'https://api.example.com/_system-health',
    headers: { Authorization: `Bearer ${token}` }
});
```

## Try it locally (Windows, macOS, Linux)

You need [Node.js](https://nodejs.org) 18 or later and Git. The commands below are for PowerShell on Windows; they are the same on macOS and Linux except for the path separators.

### Option 1: run the demo from this repository

```powershell
git clone https://github.com/srikar045p/system-health-checker.git
cd system-health-checker
npm install
npm run demo
```

Then open:

- http://localhost:3000 for the dashboard embedded in a page
- http://localhost:3000/dashboard for the ready-made page
- http://localhost:3000/_system-health for the raw JSON

Stop it with `Ctrl+C`. If Windows Firewall asks whether Node.js may accept connections, you can click **Cancel**: localhost works either way.

### Option 2: test the package exactly as users will install it

This checks the packed package, including its `files` list, before you publish.

```powershell
cd system-health-checker
npm pack                       # creates system-health-checker-<version>.tgz

cd ..
mkdir shm-try
cd shm-try
npm init -y
npm install express ..\system-health-checker\system-health-checker-2.4.0.tgz
```

Create `server.js` in `shm-try`:

```javascript
const express = require('express');
const monitor = require('system-health-checker');

const app = express();
app.use(monitor.middleware({ auth: { username: 'admin', password: 'test' } }));
app.listen(3000, () => console.log('Open http://localhost:3000/_system-health/dashboard'));
```

Run `node server.js`, open http://localhost:3000/_system-health/dashboard and sign in as `admin` / `test`.

### Option 3: the React and Angular examples

Use two terminals. In the first, start the backend:

```powershell
cd system-system-health-checker\examples\server
npm install
npm start
```

In the second, start one frontend:

```powershell
cd system-system-health-checker\examples\react-vite    # or examples\angular
npm install
npm run dev                              # Angular: npm start
```

Open http://localhost:5173 (React) or http://localhost:4200 (Angular). Sign in as `admin` / `change-me`.

### What to check on Windows

| Panel | Compare with |
| --- | --- |
| Disk Usage | File Explorer > This PC: each fixed drive (C:, D:) with matching sizes |
| Memory Used | Task Manager > Performance > Memory > "In use" |
| CPU Usage | Task Manager > Performance > CPU; it should rise while something heavy runs |
| Network Traffic | Download a large file; the chart should move |
| GPU | Device Manager > Display adapters |

Run the test suite with `npm test` (and `npm run test:types` for the TypeScript definitions).

## Configuration

### `monitor.middleware(options)`

| Option | Default | Description |
| --- | --- | --- |
| `auth` | required | See [Authentication](#authentication). |
| `path` | `/_system-health` | JSON endpoint. The dashboard is served at `{path}/dashboard`. |
| `dashboard` | `true` | Serve the dashboard page. |
| `cors` | off | Allowed origin(s) for cross-origin dashboards: a string, an array, or `true` for any origin. |
| `historyLimit` | `50` | Samples returned on the first request. |
| `clientOptions` | `{}` | Options passed to the dashboard page (see the client options below). |
| `autoStart` | `true` | Start the monitor if it is not running. |
| `trackRequests` | `true` | Time every request passed on to your routes. |
| `routeLabel` | | `(req, res) => string`: label requests yourself (for plain `http` servers). Return a template, never the raw URL. |
| `probes` | off | `true`, or `{ livenessPath, readinessPath, auth, verbose, thresholds, cacheMs }`. See [Health checks and probes](#health-checks-and-probes-kubernetes-load-balancers). |

### `monitor.start(options)`

`monitor.start(4000)` still works. All options:

| Option | Default | Description |
| --- | --- | --- |
| `intervalMs` | `4000` | Time between samples, in ms. |
| `commandTimeoutMs` | `2500` | Timeout for each OS command. A command that exceeds it is killed and the previous value is reused. |
| `diskRefreshMs` | `10000` | How often disk usage is re-read. |
| `scope` | `auto` | `auto` uses container (cgroup) limits when the process has them; `host` always reports the whole machine; `container` prefers cgroup figures. See [Containers](#containers-docker-kubernetes). |
| `includeNetworkMounts` | `false` | Linux: also list NFS, SMB and other remote mounts. They are read with a `df` process that is killed on timeout. |
| `historySize` | `1000` | Samples kept in memory. |
| `memoryAlertPercent` | `90` | Memory usage that raises a warning. |
| `checks` | none | Health checks: `{ name: () => ... }` or `{ name: { url, expectStatus } }`. |
| `checkTimeoutMs` | `2000` | Timeout for each health check. |
| `requestErrorRatePercent` | `5` | Warn when more than this percent of requests return 5xx (`null` to disable). |
| `requestLatencyP95Ms` | `null` | Warn when the 95th-percentile response time exceeds this. |
| `requestAlertMinCount` | `20` | Request alerts apply only to samples with at least this many requests. |
| `networkExclude` | loopback, Docker, Kubernetes and VPN interfaces | RegExp of interface names to leave out of network traffic. |
| `logging` | `false` | `{ dir, retentionDays }` to write one JSON line per sample to `dir/health-YYYY-MM-DD.log`. Files older than `retentionDays` (default 7) are deleted. |

Use `monitor.configure(options)` to change options without starting.

### Reading data

| Method | Returns |
| --- | --- |
| `getHealthResponse({ historyLimit = 50, since })` | `{ status, alerts, stale, intervalMs, serverTime, error, data, history }`. `status` is `starting`, `healthy`, `warning` or `stale`. |
| `getCurrentHealth()` | `{ status, alerts, data }`. `data` is `null` until the first sample. |
| `getHealthHistory(limit = 50, since)` | Array of samples, newest last. |
| `getSystemHealthUI(apiEndpoint, clientOptions)` | Complete HTML page with the dashboard. |
| `runChecks({ maxAgeMs })` | Runs the health checks now: `{ status, checkedAt, checks }`, or `null` without checks. |
| `getReadiness({ thresholds })` | What `/readyz` reports: `{ status, reasons, checks }`. |
| `setReady(false)` | Makes readiness fail, for graceful shutdown. |
| `stop()` | Stops collecting. |

Need more than one monitor, or don't want the shared default instance? Use `createMonitor(options)`; it returns an independent monitor that is not started yet:

```javascript
const { createMonitor } = require('system-health-checker');
const monitor = createMonitor({ intervalMs: 2000 }).start();
```

### Dashboard client: `SystemHealthClient.initMonitor(target, options)`

`target` is an element id or an element. Returns `{ stop, destroy }`. Calling it again on the same element replaces the old dashboard.

| Option | Default | Description |
| --- | --- | --- |
| `apiEndpoint` | `/_system-health` | URL of your metrics endpoint. |
| `refreshInterval` | `4000` | Polling interval in ms. |
| `historySize` | `50` | Samples shown in the charts. |
| `headers` | none | Extra request headers, for example `{ Authorization: 'Bearer <token>' }`. |
| `credentials` | `same-origin` | `fetch` credentials mode; `include` for cookies or basic auth across origins. |
| `chartJsUrl` | pinned jsDelivr URL | Self-hosted Chart.js 4 URL for offline or strict-CSP sites, or `null` if your page already loads Chart.js. |
| `chartColors` | | Hex colors, for example `{ cpu: '#ff0000' }`. |
| `title` | `System Health` | Dashboard heading. |
| `panels` | all shown | Hide panels, for example `{ network: false, disk: false }`. Names: `cpu`, `memory`, `network`, `info`, `requests`, `checks`, `disk`. |

## Containers (Docker, Kubernetes)

Inside a container, the host's RAM and CPU count are misleading: a pod with a 512 MB limit is killed at 512 MB even if the node has 64 GB free. On Linux the monitor reads the container's cgroup (v1 or v2, including limits set on a Kubernetes pod's parent cgroup):

- **Memory:** when a memory limit is set, `memory.systemTotal` is the limit and `memory.systemUsed` is the working set (usage minus reclaimable file cache), the same figure `docker stats` and `kubectl top` show. `memory.scope` is `"container"`; the whole machine is still in `memory.host`.
- **CPU:** when a CPU limit is set, `system.cpuPercent` is the share of that limit in use (100% means the container is being throttled at its limit). `system.cpuLimitCores` is the limit, for example `1.5`; `system.hostCpuPercent` is the whole machine.
- **Out-of-memory kills:** `container.oomKills` counts them, and a kill after monitoring starts raises a critical alert.

Set `scope: 'host'` to keep reporting the whole machine.

## Metrics collected

| Metric | Linux | macOS | Windows |
| :--- | :--- | :--- | :--- |
| CPU usage | cgroup `cpu.stat` with a CPU limit, else `os.cpus()` | `os.cpus()` | `os.cpus()` |
| Memory | cgroup with a memory limit, else `/proc/meminfo` (MemAvailable) | `vm_stat` | `os` module |
| Disk usage | `fs.statfs` per local mount (remote mounts opt-in) | `df -kP` | PowerShell `Get-CimInstance` (WMIC fallback) |
| Network traffic | `/proc/net/dev` | Not yet (`null`) | `netstat -e` |
| GPU name | `lspci` (once) | `system_profiler` (once) | PowerShell `Get-CimInstance` (once) |
| Process, event loop | Node APIs | Node APIs | Node APIs |

Memory values are in MB; disk values in GB; network speeds in bytes per second. A value the platform cannot measure is `null`, never `0`.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

ISC
