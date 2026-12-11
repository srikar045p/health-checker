// Types for system-health-checker/client (browser dashboard).

declare const SystemHealthClient: SystemHealthClient.Client;

declare namespace SystemHealthClient {
    interface ChartColors {
        cpu?: string;
        memory?: string;
        network?: string;
        gpu?: string;
    }

    interface ClientOptions {
        /** URL of the metrics endpoint. Default "/_system-health". */
        apiEndpoint?: string;
        /** Polling interval in ms. Default 4000. */
        refreshInterval?: number;
        /** Samples shown in the charts. Default 50. */
        historySize?: number;
        /** Abort a request after this many ms. Default 10000. */
        requestTimeout?: number;
        /** Extra request headers, e.g. { Authorization: 'Bearer <token>' }. */
        headers?: Record<string, string> | null;
        /** fetch() credentials mode. Default "same-origin". */
        credentials?: 'omit' | 'same-origin' | 'include';
        /** Self-hosted Chart.js 4 URL, or null if the page already loads Chart.js. */
        chartJsUrl?: string | null;
        chartJsIntegrity?: string | null;
        /** Hex colors. */
        chartColors?: ChartColors;
        /** Dashboard heading. Default "System Health". */
        title?: string;
        /** Hide panels by setting them to false. */
        panels?: Partial<Record<'cpu' | 'memory' | 'network' | 'info' | 'requests' | 'checks' | 'disk', boolean>>;
    }

    interface DashboardController {
        /** Stop polling and remove the charts. */
        stop(): void;
        destroy(): void;
    }

    interface Client {
        readonly config: Readonly<ClientOptions>;
        /**
         * Render a dashboard into a container (element id or element).
         * Returns undefined if the container does not exist.
         */
        initMonitor(target: string | HTMLElement, options?: ClientOptions): DashboardController | undefined;
        /** Stop every dashboard on the page. */
        stop(): void;
        addAlpha(color: string, opacity: number): string;
    }
}

export = SystemHealthClient;
export as namespace SystemHealthClient;
