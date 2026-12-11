import { Component } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { HealthDashboardComponent } from './app/health-dashboard.component';

@Component({
    selector: 'app-root',
    imports: [HealthDashboardComponent],
    template: `
        <main style="max-width: 1400px; margin: 0 auto; padding: 20px;">
            <app-health-dashboard apiEndpoint="/_system-health" />
        </main>
    `
})
class AppComponent {}

bootstrapApplication(AppComponent).catch((err) => console.error(err));
