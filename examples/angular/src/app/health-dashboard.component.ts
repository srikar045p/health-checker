import { AfterViewInit, Component, ElementRef, OnDestroy, input, viewChild } from '@angular/core';
import SystemHealthClient from '@srikarp/system-health-monitor/client';

type Dashboard = ReturnType<typeof SystemHealthClient.initMonitor>;

/**
 * Renders the System Health dashboard and stops polling when the component
 * is destroyed (for example on route change).
 */
@Component({
    selector: 'app-health-dashboard',
    template: '<div #host></div>'
})
export class HealthDashboardComponent implements AfterViewInit, OnDestroy {
    readonly apiEndpoint = input('/_system-health');
    readonly refreshInterval = input(4000);

    private readonly host = viewChild.required<ElementRef<HTMLDivElement>>('host');
    private dashboard: Dashboard;

    ngAfterViewInit(): void {
        this.dashboard = SystemHealthClient.initMonitor(this.host().nativeElement, {
            apiEndpoint: this.apiEndpoint(),
            refreshInterval: this.refreshInterval()
        });
    }

    ngOnDestroy(): void {
        this.dashboard?.destroy();
    }
}
