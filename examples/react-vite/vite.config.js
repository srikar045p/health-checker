import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
    plugins: [react()],
    server: {
        port: 5173,
        // Forward API calls to the example server (../server) on port 3000.
        proxy: { '/_system-health': 'http://localhost:3000' }
    }
});
