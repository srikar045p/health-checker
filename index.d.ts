// Types for @srikarp/system-health-monitor (CommonJS entry).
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
            activeHandles: number;
            eventLoopUtilization: { percent: number };
        };
        /** All values in MB except usagePercent. */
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
        };
        system: {
            uptime: number;
            uptimeFormatted: string;
            loadAverage: number[];
            cpuCount: number;
            cpuModel: string;
            /** Whole-system CPU usage, 0-100. */
            cpuPercent: number | null;
            hostname: string;
            platform: NodeJS.Platform;
            osInfo: { raw?: string; [key: string]: string | undefined };
            gpu: string[];
        };
        disk: DiskInfo[];
        network: {
            interfaces: Record<string, NetworkAddress[]>;
            /** null when the platform cannot measure traffic. */
            speed: NetworkSpeed | null;
        };
    }

    interface HealthAlert {
        type: 'memory';
        level: 'warning';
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
    }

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
        /** A complete HTML dashboard page. */
        getSystemHealthUI(apiEndpoint?: string, clientOptions?: SystemHealthClient.ClientOptions): string;
    }
}

export = monitor;
