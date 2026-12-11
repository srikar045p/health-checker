// ES module entry. The monitor itself is the same singleton the CommonJS
// entry exports, so `import` and `require` users share one instance.
import monitor from './index.js';

export default monitor;
export const SystemHealthMonitor = monitor.SystemHealthMonitor;
export const createMonitor = monitor.createMonitor;
