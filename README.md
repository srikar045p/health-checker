# System Health Monitor

A lightweight, zero-dependency Node.js package that monitors server health (CPU, memory, disk, network) and shows it on a live dashboard you can embed in any frontend.

![System Health Dashboard](https://raw.githubusercontent.com/srikar045p/health-checker/main/assets/dashboard-preview.jpg)

## Features

- **Cross-platform:** Linux (including Alpine), macOS and Windows.
- **Accurate memory:** "used" excludes reclaimable cache, so it matches what `free` and Task Manager call available.
- **Safe to embed:** every external command has a timeout, collections never overlap, and the monitor never crashes or holds open your process.
- **Zero runtime dependencies.** The dashboard loads a pinned Chart.js version with an integrity hash, or a copy you host yourself.
- **Framework agnostic:** the dashboard is plain JavaScript and works with React, Angular, Vue or plain HTML.
- **Efficient:** the dashboard downloads only new samples on each poll.

## Installation

```bash
npm install @srikarp/system-health-monitor
```

Requires Node.js 18 or later.

## Quick start (Express)

```javascript
const express = require('express');
const monitor = require('@srikarp/system-health-monitor');

const app = express();

// 1. Start collecting metrics (every 4 seconds by default).
monitor.start();

// 2. Metrics endpoint. Passing `since` lets the dashboard fetch only new samples.
app.get('/_system-health', requireAdmin, (req, res) => {
    res.json(monitor.getHealthResponse({ since: req.query.since }));
});

// 3. Optional: a ready-made dashboard page.
app.get('/dashboard', requireAdmin, (req, res) => {
    res.send(monitor.getSystemHealthUI('/_system-health'));
});

app.listen(3000);
```

> **Security:** the metrics endpoint reveals your hostname, IP and MAC addresses, OS version and process ID. Do not expose it publicly. Put it behind your existing authentication (`requireAdmin` above is your own middleware), or serve it on an internal port.

Run the bundled demo with `npm run demo` and open http://localhost:3000.

## Frontend integration

If you are not using the ready-made `/dashboard` page, render the dashboard inside your own app.

### React, Vue, Angular (bundlers)

```javascript
import SystemHealthClient from '@srikarp/system-health-monitor/client/system-health-client';

// React example
useEffect(() => {
    const dashboard = SystemHealthClient.initMonitor('health-dashboard', {
        apiEndpoint: 'https://api.example.com/_system-health'
    });
    return () => dashboard && dashboard.destroy();
}, []);
```

### Plain HTML

Serve `client/system-health-client.js` from your backend (or copy it into your public folder):

```html
<div id="health-dashboard"></div>
<script src="/path/to/system-health-client.js"></script>
<script>
    SystemHealthClient.initMonitor('health-dashboard', { apiEndpoint: '/_system-health' });
</script>
```

## Configuration

### Backend: `monitor.start(options)`

`monitor.start(4000)` still works. All options:

| Option | Default | Description |
| --- | --- | --- |
| `intervalMs` | `4000` | Time between samples, in ms. |
| `commandTimeoutMs` | `2500` | Timeout for each OS command. A command that exceeds it is killed and the previous value is reused. |
| `diskRefreshMs` | `10000` | How often disk usage is re-read. |
| `historySize` | `1000` | Samples kept in memory. |
| `memoryAlertPercent` | `90` | Memory usage that raises a warning. |
| `networkExclude` | loopback, Docker, Kubernetes and VPN interfaces | RegExp of interface names to leave out of network traffic. |
| `logging` | `false` | `{ dir, retentionDays }` to write one JSON line per sample to `dir/health-YYYY-MM-DD.log`. Files older than `retentionDays` (default 7) are deleted. |

Use `monitor.configure(options)` to change options without starting.

### Backend: reading data

| Method | Returns |
| --- | --- |
| `getHealthResponse({ historyLimit = 50, since })` | `{ status, alerts, stale, intervalMs, serverTime, error, data, history }`. `status` is `starting`, `healthy`, `warning` or `stale`. |
| `getCurrentHealth()` | `{ status, alerts, data }`. `data` is `null` until the first sample. |
| `getHealthHistory(limit = 50, since)` | Array of samples, newest last. |
| `getSystemHealthUI(apiEndpoint, clientOptions)` | Complete HTML page with the dashboard. |
| `stop()` | Stops collecting. |

### Frontend: `SystemHealthClient.initMonitor(target, options)`

`target` is an element id or an element. Returns `{ stop, destroy }`.

| Option | Default | Description |
| --- | --- | --- |
| `apiEndpoint` | `/_system-health` | URL of your metrics endpoint. |
| `refreshInterval` | `4000` | Polling interval in ms. |
| `historySize` | `50` | Samples shown in the charts. |
| `chartJsUrl` | pinned jsDelivr URL | Self-hosted Chart.js 4 URL for offline or strict-CSP sites, or `null` if your page already loads Chart.js. |
| `chartColors` | | Hex colors, for example `{ cpu: '#ff0000' }`. |

## Metrics collected

| Metric | Linux | macOS | Windows |
| :--- | :--- | :--- | :--- |
| CPU usage (whole system) | `os.cpus()` | `os.cpus()` | `os.cpus()` |
| Memory | `/proc/meminfo` (MemAvailable) | `vm_stat` | `os` module |
| Disk usage | `df -kP` + `/proc/self/mounts` | `df -kP` | PowerShell `Get-CimInstance` (WMIC fallback) |
| Network traffic | `/proc/net/dev` | Not yet (`null`) | `netstat -e` |
| GPU name | `lspci` (once) | `system_profiler` (once) | PowerShell `Get-CimInstance` (once) |
| Process, event loop | Node APIs | Node APIs | Node APIs |

Memory values are in MB; disk values in GB; network speeds in bytes per second.

Inside Docker or Kubernetes, memory and CPU currently show the host's totals, not the container's limits. Container-aware numbers are planned for v3.0.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

ISC
