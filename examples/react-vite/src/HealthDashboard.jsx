import { useEffect, useRef } from 'react';
import SystemHealthClient from '@srikarp/system-health-monitor/client';

/**
 * Renders the System Health dashboard. Safe under StrictMode: the effect's
 * cleanup destroys the dashboard, so no second poller is left running.
 */
export default function HealthDashboard({ apiEndpoint = '/_system-health', refreshInterval = 4000 }) {
    const containerRef = useRef(null);

    useEffect(() => {
        const dashboard = SystemHealthClient.initMonitor(containerRef.current, { apiEndpoint, refreshInterval });
        return () => dashboard?.destroy();
    }, [apiEndpoint, refreshInterval]);

    return <div ref={containerRef} />;
}
