// Types for system-health-checker (CommonJS entry).
import type { IncomingMessage, ServerResponse } from 'http';
import type SystemHealthClient = require('./client/system-health-client');

declare const monitor: monitor.SystemHealthMonitor;

declare namespace monitor {
    /** One disk or mounted filesystem. Sizes in GB. */
    interface DiskInfo {
        /** Mount point ("/", "/home") or drive ("C:"). */
        mount: string;
        total: number;
        used: number;
        available: number;
        usagePercent: number;
        /** Windows only: same as mount. */
        drive?: string;
        /** Windows only: same as available. */
        free?: number;
    }

    /** Bytes per second since the previous sample. */
    interface NetworkSpeed {
        rx_sec: number;
        tx_sec: number;
    }

    interface NetworkAddress {
        address: string;
        family: string | number;
        mac: string;
    }

    interface HealthSample {
        /** ISO 8601 time the sample was taken. */
        timestamp: string;
        process: {
            uptime: number;
            uptimeFormatted: string;
            pid: number;
            version: string;
            platform: NodeJS.Platform;
            arch: string;
            /** null when the Node.js version cannot report it. */
            activeHandles: number | null;
            /** null on the first sample. */
            eventLoopUtilization: { percent: number | null };
        };
        /**
         * All values in MB except usagePercent. In a container with a memory
         * limit (scope "container"), system* figures are relative to the limit
         * and "used" is the working set; host figures are in `host`.
         */
        memory: {
            heapUsed: number;
            heapTotal: number;
            rss: number;
            systemTotal: number;
            systemFree: number;
            /** Memory available to applications, including reclaimable cache. */
            systemAvailable: number;
            /** systemTotal - systemAvailable. */
            systemUsed: number;
            usagePercent: number | null;
            scope: MetricScope;
            /** The whole machine, regardless of scope. */
            host: { total: number; available: number; used: number; usagePercent: number | null };
        };
        system: {
            uptime: number;
            uptimeFormatted: string;
            loadAverage: number[];
            cpuCount: number;
            cpuModel: string;
            /** CPU usage 0-100: of the container's CPU limit when cpuScope is "container", else of the whole machine. */
            cpuPercent: number | null;
            cpuScope: MetricScope;
            /** CPU limit in cores (e.g. 1.5), or null when unlimited or not in a container. */
            cpuLimitCores: number | null;
            /** Whole-machine CPU usage 0-100, regardless of scope. */
            hostCpuPercent: number | null;
            hostname: string;
            platform: NodeJS.Platform;
            osInfo: { raw?: string; [key: string]: string | undefined };
            gpu: string[];
        };
        /** Linux container (cgroup) details; null when no memory or CPU limit applies. */
        container: ContainerInfo | null;
        /** HTTP requests since the previous sample; null when request tracking is not in use. */
        requests: RequestWindow | null;
        /** Health check results; null when no checks are configured. */
        checks: CheckResults | null;
        disk: DiskInfo[];
        network: {
            interfaces: Record<string, NetworkAddress[]>;
            /** null when the platform cannot measure traffic. */
            speed: NetworkSpeed | null;
        };
    }

    type MetricScope = 'host' | 'container';

    interface ContainerInfo {
        cgroupVersion: 1 | 2;
        /** MB, or null when there is no memory limit. */
        memoryLimit: number | null;
        /** Working set in MB (usage minus reclaimable file cache). */
        memoryUsed: number | null;
        /** Raw cgroup memory usage in MB, including cache. */
        memoryUsage: number | null;
        cpuLimitCores: number | null;
        /** CPU usage 0-100 of the limit (or of all cores when unlimited). */
        cpuPercent: number | null;
        /** OOM kills recorded by the kernel for this cgroup. */
        oomKills: number | null;
        oomKillsSinceStart: number | null;
    }

    interface RouteStats {
        method: string;
        /** Route template such as "/users/:id", "(unmatched)" or "(other)". */
        route: string;
        count: number;
        errors4xx: number;
        errors5xx: number;
        avgMs: number | null;
        p95Ms: number | null;
        maxMs: number | null;
    }

    interface RequestWindow {
        windowSeconds: number;
        count: number;
        perSecond: number;
        inFlight: number;
        aborted: number;
        status: { '2xx': number; '3xx': number; '4xx': number; '5xx': number; other: number };
        /** Share of requests answered with 5xx, in percent. */
        errorRate: number;
        latency: { avgMs: number | null; p50Ms: number | null; p95Ms: number | null; p99Ms: number | null; maxMs: number | null } | null;
        /** Busiest routes in this window. */
        routes: RouteStats[];
        totalSinceStart: number;
    }

    interface CheckResult {
        status: 'ok' | 'fail';
        durationMs: number;
        error?: string;
    }

    interface CheckResults {
        status: 'ok' | 'fail';
        checkedAt: string;
        checks: Record<string, CheckResult>;
    }

    interface Readiness {
        status: 'ok' | 'fail';
        reasons: string[];
        checks: Record<string, CheckResult>;
        checkedAt: string;
    }

    /** A health check: throw or return false to fail. */
    type CheckFunction = () => unknown | Promise<unknown>;

    interface HttpCheck {
        url: string;
        /** Status code(s) that count as healthy. Default: any 2xx. */
        expectStatus?: number | number[];
        method?: string;
        headers?: Record<string, string>;
        timeoutMs?: number;
    }

    type HealthCheck = CheckFunction | HttpCheck | { check: CheckFunction; timeoutMs?: number };

    interface HealthAlert {
        type: 'memory' | 'oom' | 'requests' | 'latency' | 'check';
        level: 'warning' | 'critical';
        message: string;
    }

    type HealthStatus = 'starting' | 'healthy' | 'warning' | 'stale';

    interface CurrentHealth {
        status: Exclude<HealthStatus, 'stale'>;
        alerts: HealthAlert[];
        /** null until the first sample has been collected. */
        data: HealthSample | null;
    }

    interface HealthResponse {
        status: HealthStatus;
        alerts: HealthAlert[];
        stale: boolean;
        intervalMs: number;
        serverTime: string;
        error: { message: string; at: string } | null;
        data: HealthSample | null;
        history: HealthSample[];
    }

    interface LoggingOptions {
        /** Folder for health-YYYY-MM-DD.log files. Default ./logs/system-health */
        dir?: string;
        /** Delete log files older than this many days. Default 7. */
        retentionDays?: number;
    }

    interface MonitorOptions {
        /** Time between samples in ms. Default 4000. */
        intervalMs?: number;
        /** Timeout for each OS command in ms. Default 2500. */
        commandTimeoutMs?: number;
        /** How often disk usage is re-read, in ms. Default 10000. */
        diskRefreshMs?: number;
        /** Include NFS, SMB and other remote mounts in the disk list (Linux). Default false. */
        includeNetworkMounts?: boolean;
        /** "auto" (default) uses container limits when present; "host" always reports the machine; "container" prefers cgroup figures. */
        scope?: 'auto' | 'host' | 'container';
        /** Alert when more than this percent of requests return 5xx. Default 5; null disables. */
        requestErrorRatePercent?: number | null;
        /** Alert when the 95th-percentile response time exceeds this, in ms. Default null (off). */
        requestLatencyP95Ms?: number | null;
        /** Minimum requests in a window before request alerts apply. Default 20. */
        requestAlertMinCount?: number;
        /** Health checks, run on every sample and by the readiness probe. */
        checks?: Record<string, HealthCheck> | null;
        /** Timeout for each health check, in ms. Default 2000. */
        checkTimeoutMs?: number;
        /** Samples kept in memory. Default 1000. */
        historySize?: number;
        /** Memory usage percent that raises a warning. Default 90. */
        memoryAlertPercent?: number;
        /** Interface names to leave out of network traffic. */
        networkExclude?: RegExp;
        /** File logging. Default false. */
        logging?: false | LoggingOptions;
    }

    type AuthFunction = (req: IncomingMessage) => boolean | Promise<boolean>;

    type AuthOption =
        | false
        | { username: string; password: string; realm?: string }
        | { token: string }
        | AuthFunction;

    interface MiddlewareOptions {
        /**
         * Required. { username, password } for browsers, { token } for scripts,
         * a function to reuse your own session check, or false to allow everyone.
         */
        auth: AuthOption;
        /** JSON endpoint path. Default "/_system-health". The dashboard is served at "{path}/dashboard". */
        path?: string;
        /** Serve the dashboard page. Default true. */
        dashboard?: boolean;
        /** Allowed origins for cross-origin dashboards: one, a list, or true for any. */
        cors?: boolean | string | string[];
        /** Samples returned on the first request. Default 50. */
        historyLimit?: number;
        /** Options passed to the dashboard client. */
        clientOptions?: SystemHealthClient.ClientOptions;
        /** Start the monitor if it is not running. Default true. */
        autoStart?: boolean;
        /** Time every request passed on to your routes. Default true. */
        trackRequests?: boolean;
        /** Label requests yourself; return a route template, never the raw URL. */
        routeLabel?: (req: IncomingMessage, res: ServerResponse) => string | null | undefined;
        /** Liveness and readiness endpoints (/healthz, /readyz). */
        probes?: boolean | ProbeOptions;
    }

    interface ProbeOptions {
        /** Default "/healthz". */
        livenessPath?: string;
        /** Default "/readyz". */
        readinessPath?: string;
        /** Probes are open by default (Kubernetes sends no credentials). */
        auth?: AuthOption;
        /** Include check error messages in the readiness response. Default false. */
        verbose?: boolean;
        /** Fail readiness above these levels. */
        thresholds?: { memoryPercent?: number | null; diskPercent?: number | null };
        /** Reuse check results younger than this, in ms. Default 1000. */
        cacheMs?: number;
    }

    /** express-status-monitor compatible configuration. */
    interface StatusMonitorConfig {
        title?: string;
        /** Page path. Default "/status"; "" serves no page (use pageRoute). */
        path?: string;
        /** Requests whose path starts with this are not tracked. Default "/admin". */
        ignoreStartsWith?: string;
        healthChecks?: Array<{ protocol?: string; host: string; path?: string; port?: string | number }>;
        chartVisibility?: Partial<Record<'cpu' | 'mem' | 'load' | 'heap' | 'eventLoop' | 'responseTime' | 'rps' | 'statusCodes', boolean>>;
        /** Optional authentication for the page and its data. */
        auth?: AuthOption;
        /** Accepted for compatibility and ignored. */
        theme?: string;
        socketPath?: string;
        websocket?: unknown;
        port?: number | null;
        spans?: unknown[];
        iframe?: boolean;
    }

    interface StatusMonitorMiddleware extends Middleware {
        middleware: Middleware;
        pageRoute: Middleware;
    }

    /** Fastify plugin (kept loose so Fastify's types are not required). */
    type FastifyPlugin = (instance: any) => Promise<void>;

    /** Koa middleware (kept loose so Koa's types are not required). */
    type KoaMiddleware = (ctx: any, next: () => Promise<unknown>) => Promise<void>;

    type Middleware = (
        req: IncomingMessage & { query?: Record<string, unknown>; baseUrl?: string },
        res: ServerResponse,
        next?: (err?: unknown) => void
    ) => void;

    interface HealthResponseOptions {
        historyLimit?: number;
        /** Only include samples newer than this time. */
        since?: string | number | Date;
    }

    interface SystemHealthMonitorConstructor {
        new (): SystemHealthMonitor;
        readonly DEFAULTS: Readonly<Required<MonitorOptions>>;
        readonly CHART_JS_URL: string;
        readonly CHART_JS_INTEGRITY: string;
    }

    interface SystemHealthMonitor {
        /** The class, for creating more than one monitor. */
        SystemHealthMonitor: SystemHealthMonitorConstructor;
        /** Create an independent monitor (not started). */
        createMonitor(options?: MonitorOptions): SystemHealthMonitor;
        readonly options: Required<MonitorOptions>;
        readonly healthHistory: HealthSample[];
        readonly alerts: HealthAlert[];
        readonly lastError: { message: string; at: string } | null;

        /** Start collecting. `start()`, `start(2000)`, `start(2000, opts)` or `start(opts)`. */
        start(intervalMs?: number, options?: MonitorOptions): this;
        start(options: MonitorOptions): this;
        stop(): this;
        configure(options: MonitorOptions): this;

        /** Collect one sample now. Never rejects. */
        collectHealthMetrics(): Promise<void>;
        getDetailedHealthMetrics(): Promise<Omit<HealthSample, 'timestamp'>>;

        getCurrentHealth(): CurrentHealth;
        getHealthHistory(limit?: number, since?: string | number | Date): HealthSample[];
        getHealthResponse(options?: HealthResponseOptions): HealthResponse;

        /** Express, Connect or http handler for the JSON endpoint and dashboard. */
        middleware(options: MiddlewareOptions): Middleware;
        /** Request timing only, for apps that serve the endpoint themselves. */
        trackRequests(options?: { routeLabel?: MiddlewareOptions['routeLabel'] }): Middleware;
        /** Fastify plugin: endpoint, dashboard, probes and request timing. */
        fastify(options: MiddlewareOptions): FastifyPlugin;
        /** Koa middleware: endpoint, dashboard, probes and request timing. */
        koa(options: MiddlewareOptions): KoaMiddleware;
        /** Drop-in replacement for express-status-monitor. */
        statusMonitor(config?: StatusMonitorConfig): StatusMonitorMiddleware;
        /** Run health checks now (or reuse a result younger than maxAgeMs). */
        runChecks(options?: { maxAgeMs?: number }): Promise<CheckResults | null>;
        /** Set to false while shutting down so readiness probes fail. */
        setReady(ready?: boolean): this;
        readonly ready: boolean;
        getReadiness(options?: { maxAgeMs?: number; thresholds?: ProbeOptions['thresholds'] }): Promise<Readiness>;
        /** A complete HTML dashboard page. */
        getSystemHealthUI(apiEndpoint?: string, clientOptions?: SystemHealthClient.ClientOptions): string;
    }
}

export = monitor;
