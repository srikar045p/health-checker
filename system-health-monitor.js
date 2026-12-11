'use strict';

/**
 * System Health Monitor
 * Collects process and system metrics on an interval and serves them to the
 * dashboard client. Zero runtime dependencies.
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { performance } = require('perf_hooks');
const { withTimeout } = require('./lib/run');
const { DEFAULT_NETWORK_EXCLUDE } = require('./lib/parsers');
const { createMiddleware, trackRequest } = require('./lib/middleware');
const { RequestTracker } = require('./lib/requests');
const { createFastifyPlugin, createKoaMiddleware } = require('./lib/frameworks');
const { CheckRunner } = require('./lib/checks');
const { createStatusMonitor } = require('./lib/status-monitor');
const cgroup = require('./lib/cgroup');

const windowsMonitor = require('./lib/platform/windows');
const linuxMonitor = require('./lib/platform/linux');
const macosMonitor = require('./lib/platform/macos');

const CHART_JS_URL = 'https://cdn.jsdelivr.net/npm/chart.js@4.6.3/dist/chart.umd.min.js';
const CHART_JS_INTEGRITY = 'sha384-15+MaZPOQzB6LgzespevqKOM2SRE6r5627BhWsFOtm0OQQS0adbw35Gsmt3mxPVE';

const DEFAULTS = Object.freeze({
    intervalMs: 4000,
    // Per-command timeout. A command that exceeds it is killed and the
    // previous value is reused, so one hung tool cannot stall collection.
    commandTimeoutMs: 2500,
    // Disk usage changes slowly; re-read it this often.
    diskRefreshMs: 10000,
    // Include NFS, SMB and other remote mounts in the disk list (Linux). Off by
    // default: a hung remote mount can stall the reading.
    includeNetworkMounts: false,
    // Memory and CPU figures: 'auto' uses container (cgroup) limits when the
    // process has them, 'host' always reports the whole machine, 'container'
    // prefers cgroup figures whenever they can be read.
    scope: 'auto',
    historySize: 1000,
    memoryAlertPercent: 90,
    // Request alerts (when request tracking is in use): 5xx share of
    // requests, and 95th-percentile response time (null = off). Ignored for
    // windows with fewer than requestAlertMinCount requests.
    requestErrorRatePercent: 5,
    requestLatencyP95Ms: null,
    requestAlertMinCount: 20,
    // Health checks: { name: async () => {...} | { url, expectStatus } }.
    // Run on every sample and by the /readyz probe.
    checks: null,
    // Timeout for each health check, in ms.
    checkTimeoutMs: 2000,
    networkExclude: DEFAULT_NETWORK_EXCLUDE,
    // false, or { dir, retentionDays }. Off by default: earlier versions wrote
    // into node_modules with no rotation.
    logging: false
});

function pickPlatformMonitor() {
    switch (process.platform) {
        case 'win32': return windowsMonitor;
        case 'darwin': return macosMonitor;
        case 'linux': return linuxMonitor;
        default: return null;
    }
}

function cpuTotals() {
    let idle = 0;
    let total = 0;
    for (const cpu of os.cpus()) {
        const t = cpu.times;
        idle += t.idle;
        total += t.user + t.nice + t.sys + t.idle + t.irq;
    }
    return { idle, total };
}

// Kept referenced on purpose: callers awaiting a collection expect it to
// finish. Only the idle timer between scheduled ticks is unref'd (see _tick).
const escapeTitle = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class SystemHealthMonitor {
    constructor() {
        this.options = { ...DEFAULTS };
        this.healthHistory = [];
        this.maxHistorySize = DEFAULTS.historySize;
        this.alerts = [];
        this.lastError = null;
        this.monitoringInterval = null; // kept for backward compatibility: truthy while running
        this.platformMonitor = pickPlatformMonitor();

        this._timer = null;
        this._running = false;
        this._collecting = null;
        this._last = {};
        this._diskFetchedAt = 0;
        this._prevCpu = null;
        this._prevElu = null;
        this._lastNetwork = null;
        this._lastNetworkTime = null;
        this._lastPruneDay = null;
        this._clientScript = null;
        this._cgroupLocation = undefined;
        this._prevCgroupCpu = null;
        this._oomBaseline = null;
        this.requests = new RequestTracker();
        this.checkRunner = new CheckRunner();
        this.ready = true;

        if (!this.platformMonitor) {
            this.platformMonitor = linuxMonitor;
            this._unsupportedPlatform = true;
        }
    }

    /**
     * Change options without starting. Accepts any key of DEFAULTS.
     */
    configure(options = {}) {
        this.options = { ...this.options, ...options };
        this.maxHistorySize = this.options.historySize;
        if ('checks' in options || 'checkTimeoutMs' in options) {
            this.checkRunner.configure(this.options.checks, this.options.checkTimeoutMs);
        }
        return this;
    }

    /**
     * Start continuous monitoring.
     *   start()                       -> every 4000 ms
     *   start(2000)                   -> every 2000 ms
     *   start(2000, { logging: {...} })
     *   start({ intervalMs: 2000, logging: {...} })
     */
    start(intervalOrOptions = DEFAULTS.intervalMs, options = {}) {
        if (this._running) return this;

        const opts = typeof intervalOrOptions === 'object' && intervalOrOptions !== null
            ? intervalOrOptions
            : { ...options, intervalMs: Number(intervalOrOptions) || DEFAULTS.intervalMs };
        this.configure(opts);

        if (this._unsupportedPlatform) {
            console.warn(`System Health Monitor: ${process.platform} is not fully supported; some metrics will be null.`);
        }

        this._running = true;
        this.monitoringInterval = true;
        this._tick();
        return this;
    }

    stop() {
        this._running = false;
        this.monitoringInterval = null;
        if (this._timer) {
            clearTimeout(this._timer);
            this._timer = null;
        }
        return this;
    }

    // Runs one collection, then schedules the next one only after it has
    // finished, so slow collections never overlap.
    async _tick() {
        const started = Date.now();
        await this.collectHealthMetrics();
        if (!this._running) return;
        const wait = Math.max(0, this.options.intervalMs - (Date.now() - started));
        this._timer = setTimeout(() => this._tick(), wait);
        // Do not keep the host process alive just for monitoring.
        if (this._timer.unref) this._timer.unref();
    }

    /**
     * Collect one sample into history. Never throws.
     */
    async collectHealthMetrics() {
        if (this._collecting) return this._collecting;
        this._collecting = (async () => {
            try {
                const timestamp = new Date().toISOString();
                const metrics = await this.getDetailedHealthMetrics();
                this.healthHistory.push({ timestamp, ...metrics });
                while (this.healthHistory.length > this.maxHistorySize) this.healthHistory.shift();
                this.checkHealthAlerts(metrics);
                this.lastError = null;
                if (this.options.logging) await this.logHealthMetrics(timestamp, metrics);
            } catch (err) {
                this.lastError = { message: err && err.message ? err.message : String(err), at: new Date().toISOString() };
            } finally {
                this._collecting = null;
            }
        })();
        return this._collecting;
    }

    // Calls a platform collector with a backstop timeout. On failure or
    // timeout it returns the previous value for that metric.
    async _safe(name, fn, fallback) {
        const previous = name in this._last ? this._last[name] : fallback;
        const backstop = Math.max(this.options.commandTimeoutMs, 8000) + 1000;
        try {
            const value = await withTimeout(Promise.resolve().then(fn), backstop, previous);
            this._last[name] = value;
            return value;
        } catch (_) {
            return previous;
        }
    }

    async getDetailedHealthMetrics() {
        const pm = this.platformMonitor;
        const opts = {
            timeoutMs: this.options.commandTimeoutMs,
            networkExclude: this.options.networkExclude,
            includeNetworkMounts: this.options.includeNetworkMounts
        };
        const now = Date.now();

        const diskDue = now - this._diskFetchedAt >= this.options.diskRefreshMs || !('disk' in this._last);
        const diskPromise = diskDue
            ? this._safe('disk', () => pm.getDiskUsage(opts), []).then((v) => { this._diskFetchedAt = Date.now(); return v; })
            : Promise.resolve(this._last.disk);

        const [diskUsage, osMem, osGpu, osInfo, rawNetwork, hostCpuPercent, container, checks] = await Promise.all([
            diskPromise,
            this._safe('memory', () => pm.getMemoryInfo(opts), null),
            this._safe('gpu', () => pm.getGPUInfo(opts), []),
            this._safe('osInfo', () => pm.getOSInfo(opts), {}),
            this._safe('network', () => pm.getNetworkStats(opts), null),
            this.sampleSystemCpu(),
            this._safe('container', () => this.sampleContainer(), null),
            this.checkRunner.size ? this.checkRunner.run({ maxAgeMs: 0 }) : Promise.resolve(null)
        ]);

        const elu = this.calculateEventLoopUtilization();
        const memoryUsage = process.memoryUsage();
        const uptime = process.uptime();
        const systemUptime = os.uptime();
        const cpus = os.cpus();

        // Host memory, in MB. "used" excludes reclaimable cache.
        const hostTotal = osMem && osMem.total ? osMem.total : Math.round(os.totalmem() / 1024 / 1024);
        const hostFree = osMem ? osMem.free : Math.round(os.freemem() / 1024 / 1024);
        const hostAvailable = osMem ? osMem.available : hostFree;
        const hostUsed = Math.max(0, hostTotal - hostAvailable);
        const host = {
            total: hostTotal,
            available: hostAvailable,
            used: hostUsed,
            usagePercent: hostTotal ? Math.round((hostUsed / hostTotal) * 100) : null
        };

        // In a container with a memory limit, the limit is the real budget:
        // the OOM killer acts on it, not on the host's free memory.
        const scope = this.options.scope;
        const useContainerMemory = scope !== 'host' && container && container.memoryLimit !== null &&
            (scope === 'container' || container.memoryLimit < hostTotal);
        const total = useContainerMemory ? container.memoryLimit : hostTotal;
        const used = useContainerMemory ? container.memoryUsed : hostUsed;
        const available = useContainerMemory ? Math.max(0, total - used) : hostAvailable;
        const free = useContainerMemory ? Math.max(0, total - container.memoryUsage) : hostFree;

        const useContainerCpu = scope !== 'host' && container && container.cpuPercent !== null &&
            (scope === 'container' || container.cpuLimitCores !== null);
        const cpuPercent = useContainerCpu ? container.cpuPercent : hostCpuPercent;

        return {
            process: {
                uptime,
                uptimeFormatted: this.formatUptime(uptime),
                pid: process.pid,
                version: process.version,
                platform: process.platform,
                arch: process.arch,
                activeHandles: typeof process.getActiveResourcesInfo === 'function'
                    ? process.getActiveResourcesInfo().length
                    : null,
                eventLoopUtilization: { percent: elu.percent }
            },
            memory: {
                heapUsed: Math.round(memoryUsage.heapUsed / 1024 / 1024),
                heapTotal: Math.round(memoryUsage.heapTotal / 1024 / 1024),
                rss: Math.round(memoryUsage.rss / 1024 / 1024),
                systemTotal: total,
                systemFree: free,
                systemAvailable: available,
                systemUsed: used,
                usagePercent: total ? Math.round((used / total) * 100) : null,
                scope: useContainerMemory ? 'container' : 'host',
                host
            },
            system: {
                uptime: systemUptime,
                uptimeFormatted: this.formatUptime(systemUptime),
                loadAverage: os.loadavg(),
                cpuCount: cpus.length,
                cpuModel: (cpus[0] && cpus[0].model) || 'Unknown',
                cpuPercent,
                cpuScope: useContainerCpu ? 'container' : 'host',
                cpuLimitCores: container ? container.cpuLimitCores : null,
                hostCpuPercent,
                hostname: os.hostname(),
                platform: os.platform(),
                osInfo,
                gpu: osGpu
            },
            container: container && (container.memoryLimit !== null || container.cpuLimitCores !== null) ? container : null,
            requests: this.requests.takeWindow(now),
            checks,
            disk: diskUsage || [],
            network: {
                interfaces: this.formatNetworkInterfaces(os.networkInterfaces()),
                speed: this._networkSpeed(rawNetwork, now)
            }
        };
    }

    // Bytes per second since the previous sample, or null when the platform
    // cannot measure it. Counter resets and wraps are reported as 0.
    _networkSpeed(raw, now) {
        if (!raw) {
            this._lastNetwork = null;
            return null;
        }
        let speed = { rx_sec: 0, tx_sec: 0 };
        if (this._lastNetwork && this._lastNetworkTime !== null) {
            const seconds = (now - this._lastNetworkTime) / 1000;
            if (seconds > 0) {
                const rx = raw.rx - this._lastNetwork.rx;
                const tx = raw.tx - this._lastNetwork.tx;
                speed = {
                    rx_sec: rx >= 0 ? Math.round(rx / seconds) : 0,
                    tx_sec: tx >= 0 ? Math.round(tx / seconds) : 0
                };
            }
        }
        this._lastNetwork = raw;
        this._lastNetworkTime = now;
        return speed;
    }

    /**
     * Container (cgroup) memory and CPU on Linux. Returns null elsewhere or
     * when no cgroup files are readable. Memory in MB; CPU as a percentage of
     * the CPU limit (or of all available cores when there is no limit).
     */
    async sampleContainer() {
        if (process.platform !== 'linux') return null;
        if (this._cgroupLocation === undefined) this._cgroupLocation = await cgroup.locate();
        const loc = this._cgroupLocation;
        if (!loc) return null;

        const [mem, cpuLimitCores, usageMicros] = await Promise.all([
            cgroup.readMemory(loc),
            cgroup.readCpuLimit(loc),
            cgroup.readCpuUsageMicros(loc)
        ]);

        let cpuPercent = null;
        const nowMicros = Number(process.hrtime.bigint() / 1000n);
        if (usageMicros !== null) {
            const prev = this._prevCgroupCpu;
            if (prev && nowMicros > prev.wall && usageMicros >= prev.usage) {
                const cores = cpuLimitCores || (typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length) || 1;
                const pct = ((usageMicros - prev.usage) / ((nowMicros - prev.wall) * cores)) * 100;
                cpuPercent = Math.round(Math.min(100, Math.max(0, pct)) * 10) / 10;
            }
            this._prevCgroupCpu = { usage: usageMicros, wall: nowMicros };
        }

        const mb = (b) => Math.round(b / 1024 / 1024);
        if (mem && mem.oomKills !== null && this._oomBaseline === null) this._oomBaseline = mem.oomKills;
        return {
            cgroupVersion: loc.version,
            memoryLimit: mem && mem.limitBytes !== null ? mb(mem.limitBytes) : null,
            memoryUsed: mem ? mb(mem.workingSetBytes) : null,
            memoryUsage: mem ? mb(mem.usageBytes) : null,
            cpuLimitCores: cpuLimitCores !== null ? Math.round(cpuLimitCores * 100) / 100 : null,
            cpuPercent,
            oomKills: mem ? mem.oomKills : null,
            oomKillsSinceStart: mem && mem.oomKills !== null && this._oomBaseline !== null
                ? Math.max(0, mem.oomKills - this._oomBaseline)
                : null
        };
    }

    /**
     * Whole-system CPU usage (all cores, all processes) from os.cpus() tick
     * counters. Works the same on Linux, macOS and Windows without spawning
     * a process. The first call takes a short 200 ms sample.
     */
    async sampleSystemCpu() {
        let prev = this._prevCpu;
        if (!prev) {
            prev = cpuTotals();
            await delay(200);
        }
        const current = cpuTotals();
        const totalDelta = current.total - prev.total;
        const idleDelta = current.idle - prev.idle;
        // Two calls within one scheduler tick see no change: reuse the last
        // reading and keep the older baseline so the next delta is meaningful.
        if (totalDelta <= 0) return this._lastCpuPercent === undefined ? null : this._lastCpuPercent;
        this._prevCpu = current;
        const percent = (1 - idleDelta / totalDelta) * 100;
        this._lastCpuPercent = Math.round(Math.min(100, Math.max(0, percent)) * 10) / 10;
        return this._lastCpuPercent;
    }

    calculateEventLoopUtilization() {
        const elu = performance.eventLoopUtilization;
        if (typeof elu !== 'function') return { percent: null };
        if (!this._prevElu) {
            this._prevElu = elu();
            return { percent: null };
        }
        const current = elu();
        const delta = elu(current, this._prevElu);
        this._prevElu = current;
        return { percent: Math.round((delta.utilization || 0) * 10000) / 100 };
    }

    /**
     * CPU used by this Node.js process only (not the whole system).
     */
    async calculateCPUPercentAccurate() {
        const startTime = performance.now();
        const startUsage = process.cpuUsage();
        await delay(100);
        const elapsed = performance.now() - startTime;
        const usage = process.cpuUsage(startUsage);
        const percent = ((usage.user + usage.system) / 1000 / (elapsed * os.cpus().length)) * 100;
        return Math.round(percent * 100) / 100;
    }

    formatNetworkInterfaces(interfaces) {
        const formatted = {};
        for (const [name, addresses] of Object.entries(interfaces || {})) {
            if (!Array.isArray(addresses)) continue;
            formatted[name] = addresses
                .filter((addr) => !addr.internal)
                .map((addr) => ({ address: addr.address, family: addr.family, mac: addr.mac }));
        }
        return formatted;
    }

    formatUptime(seconds) {
        const days = Math.floor(seconds / 86400);
        const hours = Math.floor((seconds % 86400) / 3600);
        const minutes = Math.floor((seconds % 3600) / 60);
        return `${days}d ${hours}h ${minutes}m`;
    }

    checkHealthAlerts(metrics) {
        const alerts = [];
        const threshold = this.options.memoryAlertPercent;
        if (metrics.memory.usagePercent !== null && metrics.memory.usagePercent > threshold) {
            const where = metrics.memory.scope === 'container' ? 'container memory limit' : 'system memory';
            alerts.push({ type: 'memory', level: 'warning', message: `High ${where}: ${metrics.memory.usagePercent}%` });
        }
        const req = metrics.requests;
        if (req && req.count >= this.options.requestAlertMinCount) {
            if (this.options.requestErrorRatePercent !== null && req.errorRate > this.options.requestErrorRatePercent) {
                alerts.push({ type: 'requests', level: 'warning', message: `High server error rate: ${req.errorRate}% of ${req.count} requests returned 5xx` });
            }
            if (this.options.requestLatencyP95Ms !== null && req.latency && req.latency.p95Ms > this.options.requestLatencyP95Ms) {
                alerts.push({ type: 'latency', level: 'warning', message: `Slow responses: p95 ${req.latency.p95Ms} ms (limit ${this.options.requestLatencyP95Ms} ms)` });
            }
        }
        if (metrics.checks) {
            for (const [name, c] of Object.entries(metrics.checks.checks)) {
                if (c.status !== 'ok') {
                    alerts.push({ type: 'check', level: 'critical', message: `Health check "${name}" is failing${c.error ? `: ${c.error}` : ''}` });
                }
            }
        }
        const oom = metrics.container && metrics.container.oomKillsSinceStart;
        if (oom) {
            alerts.push({
                type: 'oom',
                level: 'critical',
                message: `Out-of-memory kills in this container since monitoring started: ${oom}`
            });
        }
        this.alerts = alerts;
    }

    _logDir() {
        const logging = this.options.logging;
        if (logging && typeof logging === 'object' && logging.dir) return path.resolve(logging.dir);
        return path.join(process.cwd(), 'logs', 'system-health');
    }

    async logHealthMetrics(timestamp, metrics) {
        if (!this.options.logging) return;
        const dir = this._logDir();
        const day = timestamp.slice(0, 10);
        try {
            await fsp.mkdir(dir, { recursive: true });
            await fsp.appendFile(path.join(dir, `health-${day}.log`), JSON.stringify({ timestamp, metrics }) + '\n', 'utf8');
            if (this._lastPruneDay !== day) {
                this._lastPruneDay = day;
                await this._pruneLogs(dir);
            }
        } catch (err) {
            this.lastError = { message: `logging failed: ${err.message}`, at: new Date().toISOString() };
        }
    }

    async _pruneLogs(dir) {
        const logging = this.options.logging;
        const days = (logging && typeof logging === 'object' && Number(logging.retentionDays)) || 7;
        const cutoff = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
        for (const name of await fsp.readdir(dir)) {
            const m = name.match(/^health-(\d{4}-\d{2}-\d{2})\.log$/);
            if (m && m[1] < cutoff) await fsp.unlink(path.join(dir, name)).catch(() => {});
        }
    }

    getDateString() {
        return new Date().toISOString().split('T')[0];
    }

    /**
     * Latest sample with status. Safe to call before the first sample exists:
     * returns { status: 'starting', alerts: [], data: null }.
     */
    getCurrentHealth() {
        const latest = this.healthHistory[this.healthHistory.length - 1];
        if (!latest) {
            return { status: 'starting', alerts: [], data: null };
        }
        return {
            status: this.alerts.length > 0 ? 'warning' : 'healthy',
            alerts: this.alerts,
            data: latest
        };
    }

    /**
     * @param {number} limit  maximum samples to return (default 50)
     * @param {string|number|Date} [since]  only samples newer than this time
     */
    getHealthHistory(limit = 50, since) {
        let list = this.healthHistory;
        const sinceMs = since === undefined || since === null || since === '' ? NaN : new Date(since).getTime();
        if (Number.isFinite(sinceMs)) {
            list = list.filter((h) => Date.parse(h.timestamp) > sinceMs);
        }
        return list.slice(-limit);
    }

    /**
     * Everything the dashboard needs in one object. Pass the request's
     * `since` query value so the client only downloads new samples:
     *
     *   app.get('/_system-health', (req, res) =>
     *       res.json(monitor.getHealthResponse({ since: req.query.since })));
     */
    getHealthResponse({ historyLimit = 50, since } = {}) {
        const current = this.getCurrentHealth();
        const latest = current.data;
        const staleAfter = Math.max(this.options.intervalMs * 3, 15000);
        const stale = Boolean(this._running && latest && Date.now() - Date.parse(latest.timestamp) > staleAfter);
        return {
            status: stale ? 'stale' : current.status,
            alerts: current.alerts,
            stale,
            intervalMs: this.options.intervalMs,
            serverTime: new Date().toISOString(),
            error: this.lastError,
            data: latest,
            history: this.getHealthHistory(historyLimit, since)
        };
    }

    /**
     * Request handler for Express, Connect or Node's http module that serves
     * the JSON endpoint and the dashboard, with authentication.
     *
     *   app.use(monitor.middleware({ auth: { username: 'admin', password: process.env.HEALTH_PASSWORD } }));
     *   // GET /_system-health            -> JSON
     *   // GET /_system-health/dashboard  -> dashboard page
     *
     * `auth` is required: { username, password } | { token } | (req) => boolean | false.
     * Starts the monitor if it is not running (autoStart: false to opt out).
     */
    middleware(options = {}) {
        return createMiddleware(this, options);
    }

    /**
     * Run the configured health checks now (or reuse a result younger than
     * maxAgeMs). Returns null when no checks are configured.
     */
    runChecks({ maxAgeMs = 0 } = {}) {
        return this.checkRunner.run({ maxAgeMs });
    }

    /**
     * Readiness switch. Call setReady(false) when shutting down so /readyz
     * returns 503 and load balancers stop sending traffic before you exit.
     */
    setReady(ready = true) {
        this.ready = Boolean(ready);
        return this;
    }

    /**
     * Readiness result: not ready while setReady(false), or when a check
     * fails, or when a configured threshold is exceeded.
     */
    async getReadiness({ maxAgeMs = 1000, thresholds = {} } = {}) {
        const reasons = [];
        if (!this.ready) reasons.push('shutting down');
        const checks = await this.runChecks({ maxAgeMs });
        if (checks && checks.status !== 'ok') reasons.push('checks failing');

        const latest = this.getCurrentHealth().data;
        if (latest) {
            if (thresholds.memoryPercent !== undefined && thresholds.memoryPercent !== null &&
                latest.memory.usagePercent !== null && latest.memory.usagePercent > thresholds.memoryPercent) {
                reasons.push(`memory ${latest.memory.usagePercent}% > ${thresholds.memoryPercent}%`);
            }
            if (thresholds.diskPercent !== undefined && thresholds.diskPercent !== null) {
                const full = (latest.disk || []).filter((d) => d.usagePercent > thresholds.diskPercent);
                if (full.length) reasons.push(`disk ${full.map((d) => `${d.mount} ${d.usagePercent}%`).join(', ')} > ${thresholds.diskPercent}%`);
            }
        }
        return {
            status: reasons.length ? 'fail' : 'ok',
            reasons,
            checks: checks ? checks.checks : {},
            checkedAt: checks ? checks.checkedAt : new Date().toISOString()
        };
    }

    /**
     * Drop-in replacement for express-status-monitor:
     *   app.use(monitor.statusMonitor());          // page at /status
     * Accepts express-status-monitor's config, plus `auth`.
     */
    statusMonitor(config = {}) {
        return createStatusMonitor(this, config);
    }

    /**
     * Fastify plugin: endpoint, dashboard and request timing.
     *   fastify.register(monitor.fastify({ auth: { username: 'admin', password } }));
     */
    fastify(options = {}) {
        return createFastifyPlugin(this, options);
    }

    /**
     * Koa middleware: endpoint, dashboard and request timing. Use before your router.
     *   app.use(monitor.koa({ auth: { token: process.env.HEALTH_TOKEN } }));
     */
    koa(options = {}) {
        return createKoaMiddleware(this, options);
    }

    /**
     * Request timing only, for apps that serve the metrics endpoint
     * themselves. Mount before your routes:
     *
     *   app.use(monitor.trackRequests());
     */
    trackRequests({ routeLabel } = {}) {
        const tracker = this.requests;
        tracker.enable();
        return function systemHealthRequestTracker(req, res, next) {
            trackRequest(tracker, req, res, routeLabel);
            if (typeof next === 'function') next();
        };
    }

    /**
     * A complete HTML page with the client embedded.
     * @param {string} apiEndpoint  where getHealthResponse() is served
     * @param {object} [clientOptions]  passed to SystemHealthClient.initMonitor
     */
    getSystemHealthUI(apiEndpoint = '/_system-health', clientOptions = {}) {
        if (this._clientScript === null) {
            try {
                this._clientScript = fs.readFileSync(path.join(__dirname, 'client/system-health-client.js'), 'utf8');
            } catch (e) {
                this._clientScript = '';
            }
        }
        // JSON-encode values placed inside <script>, and stop "</script" in any
        // string from closing the tag early.
        const safe = (value) => JSON.stringify(value).replace(/</g, '\\u003c');
        const config = safe({ ...clientOptions, apiEndpoint: String(apiEndpoint) });
        const script = this._clientScript.replace(/<\/script/gi, '<\\/script');

        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${escapeTitle(clientOptions.title || 'System Health Dashboard')}</title>
</head>
<body style="margin: 0; background: #f4f6f8; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
    <div style="max-width: 1400px; margin: 0 auto; padding: 20px;">
        <div id="health-dashboard-container"></div>
    </div>
    <script>
${script}
    </script>
    <script>
        window.addEventListener('load', function () {
            if (typeof SystemHealthClient !== 'undefined') {
                SystemHealthClient.initMonitor('health-dashboard-container', ${config});
            } else {
                document.body.textContent = 'Error: System Health Client failed to load.';
            }
        });
    </script>
</body>
</html>`;
    }
}

SystemHealthMonitor.DEFAULTS = DEFAULTS;
SystemHealthMonitor.CHART_JS_URL = CHART_JS_URL;
SystemHealthMonitor.CHART_JS_INTEGRITY = CHART_JS_INTEGRITY;

// Singleton export (unchanged public API). The class is also exposed for tests
// and for anyone who needs more than one monitor.
/**
 * Create an independent monitor (not started). Prefer this over the shared
 * default instance in libraries, tests and apps that need several monitors.
 *
 *   const { createMonitor } = require('system-health-checker');
 *   const monitor = createMonitor({ intervalMs: 2000 }).start();
 */
function createMonitor(options = {}) {
    return new SystemHealthMonitor().configure(options);
}

const monitor = new SystemHealthMonitor();
monitor.SystemHealthMonitor = SystemHealthMonitor;
monitor.createMonitor = createMonitor;
module.exports = monitor;
