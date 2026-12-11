// ES module entry for the browser client. The classic script registers
// itself on globalThis (and window), so bundlers that treat the .js file as
// plain ESM, as Vite does for linked packages, still get a working default export.
import './system-health-client.js';

const SystemHealthClient = globalThis.SystemHealthClient;

export default SystemHealthClient;
