import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import HealthDashboard from './HealthDashboard.jsx';

createRoot(document.getElementById('root')).render(
    <StrictMode>
        <main style={{ maxWidth: 1400, margin: '0 auto', padding: 20 }}>
            <HealthDashboard apiEndpoint="/_system-health" />
        </main>
    </StrictMode>
);
