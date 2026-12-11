# Changelog

## 3.1.0

Request metrics, health probes and an express-status-monitor drop-in. Nothing from 3.0 changes behaviour.

### Added

- **Request metrics.** `monitor.middleware()` now times every request passed on to your routes: requests per second, status classes, p50/p95/p99/max response times and per-route figures keyed by route template (`GET /users/:id`). Unmatched requests are grouped as `(unmatched)` and distinct routes are capped (overflow goes to `(other)`), so scanners and IDs cannot grow memory. Samples gain a `requests` block (`null` when tracking is not in use). Options: `trackRequests`, `routeLabel`; standalone `monitor.trackRequests()`.
- **Fastify and Koa:** `fastify.register(monitor.fastify({ auth }))` and `app.use(monitor.koa({ auth }))` serve the endpoint, dashboard and probes and time requests using each framework's route templates.
- **Dashboard panels:** Requests per Second (2xx/3xx, 4xx, 5xx), Response Time (p50, p95, p99), Top Routes and Health Checks. Client options `title` and `panels` (hide panels).
- **Health checks:** `checks: { name: fn | { url, expectStatus } }` with `checkTimeoutMs`, run on every sample; results in `sample.checks`; failing checks raise critical alerts. `monitor.runChecks()`.
- **Probes:** `probes: true` serves `/healthz` (liveness, always 200) and `/readyz` (readiness: 503 on failing checks, optional memory/disk thresholds, or after `monitor.setReady(false)`). Open by default, pass/fail only unless `verbose`; concurrent probes share one check run. `monitor.getReadiness()`.
- **Request alerts:** 5xx share above `requestErrorRatePercent` (default 5%) and optional p95 above `requestLatencyP95Ms`, for samples with at least `requestAlertMinCount` requests.
- **express-status-monitor drop-in:** `app.use(monitor.statusMonitor(config))` with `title`, `path`, `ignoreStartsWith`, `healthChecks`, `chartVisibility`, `.middleware` and `.pageRoute`; optional `auth`. Socket.io options are accepted and ignored.
- Types for all of the above.
- `npm run bench` measures the per-request cost of the middleware and request tracking (about 0.5 µs per request on a CI-class machine).

### Fixed

- Inside Docker, single-file bind mounts (`/etc/hosts`, `/etc/hostname`, `/etc/resolv.conf`) could appear in the disk list. Mount points that are files are now skipped.
- The same disk could appear twice when it was written to between two reads (for example a Docker overlay root and a bind mount on the same host disk). Disks with the same total size whose used space differs by under 0.1% are now shown once.

## 3.0.0

Accurate numbers inside containers. This is a major version because some figures change meaning; the API is otherwise compatible with 2.x.

### Breaking changes

- **Memory and CPU are container-scoped when a limit applies** (Linux, `scope: 'auto'`, the default). In a container with a memory limit, `memory.systemTotal` is the limit and `memory.systemUsed` is the working set; with a CPU limit, `system.cpuPercent` is relative to that limit. Host figures moved to `memory.host` and `system.hostCpuPercent`. Use `scope: 'host'` for the 2.x behaviour.
- **Remote filesystems are no longer listed by default** (Linux). NFS, SMB, sshfs, rclone and similar mounts are skipped, because reading a hung remote mount can block a Node.js worker thread with no way to cancel it. Set `includeNetworkMounts: true` to list them again; they are read with a `df` process that is killed on timeout.
- **Values that cannot be measured are `null` instead of `0`:** `process.eventLoopUtilization.percent` on the first sample, and `process.activeHandles` on Node versions without `process.getActiveResourcesInfo()`.
- Memory alert messages say "container memory limit" when container-scoped. A new alert type `oom` (level `critical`) exists; code that assumed every alert has `type: 'memory'` should check `type`.

### Added

- Container (cgroup v1 and v2) memory limit, working set, CPU limit and CPU usage, including limits set on a parent cgroup (Kubernetes pod level). New `container` block in each sample: `cgroupVersion`, `memoryLimit`, `memoryUsed`, `memoryUsage`, `cpuLimitCores`, `cpuPercent`, `oomKills`, `oomKillsSinceStart`.
- Critical alert when the kernel kills a process in the container for running out of memory.
- `createMonitor(options)` creates an independent monitor without touching the shared default instance (also an ES module named export).
- Options `scope` (`auto`, `host`, `container`) and `includeNetworkMounts`.
- The dashboard shows the container's limits in the system panel and labels memory as "of container limit".
- CI runs the package inside Docker containers limited to 512 MB and 1.5 CPUs (Alpine and Debian) and checks the reported limits.

### Changed

- Linux disk usage is read with `fs.statfs` (no `df` process). A mount that ever fails to answer within the timeout is not read again. Node.js versions without `fs.statfs` (before 18.15) still use `df`.

### Migrating from 2.x

1. Running on a VM or bare metal without cgroup limits: nothing changes.
2. Running in Docker or Kubernetes: dashboards and alerts now reflect the container. If you need the old host numbers, read `memory.host` and `system.hostCpuPercent`, or set `scope: 'host'`.
3. If you relied on NFS or SMB mounts appearing in `disk`, set `includeNetworkMounts: true`.
4. If your code does arithmetic on `eventLoopUtilization.percent` or `activeHandles`, handle `null`.

## 2.5.0

### Changed

- **New package name: `system-health-checker`** (previously `@srikarp/system-health-monitor`). The code and API are the same as 2.4.0. To switch, reinstall under the new name and change imports from `@srikarp/system-health-monitor` to `system-health-checker` (and `.../client` the same way).
- The GitHub repository moved to [srikar045p/system-health-checker](https://github.com/srikar045p/system-health-checker); old links redirect.
- npm description and keywords now describe the package's features.

## 2.4.0

Developer experience release. Nothing from 2.3 is removed or changed in behaviour.

### Added

- **`monitor.middleware({ auth })`** serves the JSON endpoint (`/_system-health`) and the dashboard (`/_system-health/dashboard`) in one line, for Express, Connect or Node's `http` module. It starts the monitor and passes other requests to `next()`.
  - `auth` is required: `{ username, password }` (basic auth), `{ token }` (Bearer or `X-Health-Token`), a function `(req) => boolean | Promise<boolean>`, or `false`. Credentials are compared in constant time. Leaving `auth` out throws at startup so the endpoint is never exposed by accident.
  - `cors` allows cross-origin dashboards (preflight handled without credentials).
  - Options: `path`, `dashboard`, `historyLimit`, `clientOptions`, `autoStart`.
- **TypeScript types** for the server (`require` and `import`) and the browser client.
- **ES module entry points**: `import monitor, { SystemHealthMonitor } from '@srikarp/system-health-monitor'` and `import SystemHealthClient from '@srikarp/system-health-monitor/client'`. ESM and CommonJS share one monitor instance.
- Dashboard client options `headers` and `credentials`, for token auth and cross-origin dashboards.
- Example apps: `examples/server` (Express with basic auth), `examples/react-vite` (React 19, Vite) and `examples/angular` (Angular 22). CI builds both frontends.
- README: guide for trying the package locally on Windows, macOS and Linux.

### Changed

- `package.json` now has an `exports` map. Every documented path keeps working, including `client/system-health-client`. Deep imports of internal files (for example `lib/parsers`) are no longer allowed.
- The demo uses `monitor.middleware()`; `/dashboard` redirects to `/_system-health/dashboard`.

## 2.3.0

A stability release. The public API is unchanged; two defaults changed (see **Behaviour changes**).

### Fixed

- **Server crash on early requests.** `getCurrentHealth()` returned `null` before the first sample, so `getCurrentHealth().data` threw and the demo's async route crashed the Node process. It now returns `{ status: 'starting', alerts: [], data: null }`.
- **Memory usage counted page cache as used.** Linux now reads `MemAvailable` from `/proc/meminfo`. A machine at 5% real usage previously reported 38% and could trigger false "high memory" alerts.
- **A hung command stopped collection for good.** Every external command now has a timeout, runs without a shell, and is killed with its child processes. A command still stuck in the kernel is never started a second time, and collections no longer overlap. Previously one stale NFS mount meant zero samples and a leaked `df` process every interval.
- **Monitoring kept scripts alive.** The scheduling timer is `unref()`'d, so scripts and test runners exit normally.
- **Logs were written inside `node_modules`** with no rotation (about 32 MB a day). See **Behaviour changes**.
- **Dashboard bandwidth.** The client now asks only for samples newer than the last one it has (`?since=`), instead of downloading 50 samples (about 88 KB) every poll.
- **Windows:** WMIC has been removed from current Windows 11 releases. Disk and GPU data now come from PowerShell `Get-CimInstance`, with WMIC as a fallback; memory and OS details come from Node's `os` module.
- **macOS:** disk sizes were strings such as `460Gi` (shown as "460GiGB"); they are now numbers in GB. Memory was never measured, so memory alerts could not fire; it now comes from `vm_stat`.
- **CPU usage.** On every platform CPU is now the whole system's usage, sampled from `os.cpus()`. Previously, when `top` was missing or printed a different format (Alpine/busybox, non-English locales), the value silently became the Node process's own CPU.
- **Network traffic was over-counted.** Loopback and container interfaces (`docker0`, `veth*`, CNI bridges) are excluded. Counter resets no longer produce negative speeds. Platforms that cannot measure network traffic report `null` and the dashboard says so, instead of drawing a flat zero line.
- **Disk list.** Snap (`squashfs`) mounts, which always showed 100%, are hidden; mount points containing spaces parse correctly; `df` output is used even when one mount fails; busybox `df` is supported.
- **Security.** All values shown in the dashboard are HTML-escaped. `getSystemHealthUI()` JSON-encodes the endpoint. Chart.js is pinned to 4.6.3 with a Subresource Integrity hash instead of loading whatever version is latest.
- **Dashboard.** Memory chart is labelled GB and plotted in GB (was MB). Several dashboards can share a page. Calling `initMonitor` twice on the same container (React StrictMode does this) no longer leaves a second poller running. A "Stale data" status appears when the server stops producing new samples.
- `process._getActiveHandles()` (private API) replaced with `process.getActiveResourcesInfo()`.

### Added

- `monitor.getHealthResponse({ historyLimit, since })`: everything the dashboard needs in one call, including `status`, `stale` and `serverTime`.
- `monitor.configure(options)` and `monitor.start({ intervalMs, commandTimeoutMs, diskRefreshMs, historySize, memoryAlertPercent, networkExclude, logging })`.
- `memory.systemAvailable` and `memory.systemUsed` (MB).
- Client options `chartJsUrl` (self-host Chart.js, or `null` if your page already loads it), `historySize`, `requestTimeout`. `initMonitor` returns `{ stop, destroy }` and accepts an element as well as an id.
- Test suite (`npm test`) and CI on Linux, macOS and Windows.

### Behaviour changes

- **File logging is off by default.** Turn it on with `monitor.start({ logging: { dir: './logs/system-health', retentionDays: 7 } })`. When on, files older than `retentionDays` are deleted.
- Default client refresh interval is 4000 ms (was 2000 ms), matching the server's collection interval.

### Package

- Only runtime files are published (no logs, screenshots or demo pages). Added `repository`, `homepage`, `bugs`, `keywords` and `engines` (Node 18+).

## 2.2.1 and earlier

See the git history.
