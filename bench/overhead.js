// Per-request cost of monitor.middleware() and request tracking, measured
// with fake requests so the result is not drowned by network noise.
// Run: npm run bench
const { EventEmitter } = require('events');
const { createMonitor } = require('..');
const m = createMonitor();
const mw = m.middleware({ auth: false, autoStart: false });
const mwNoTrack = createMonitor().middleware({ auth: false, autoStart: false, trackRequests: false });
function fake(i) {
  const req = { method: 'GET', url: `/api/users/${i}?x=1`, headers: {}, baseUrl: '/api', route: { path: '/users/:id' } };
  const res = new EventEmitter(); res.statusCode = 200; res.writableFinished = true;
  return { req, res };
}
function bench(name, handler, n = 300000) {
  for (let i = 0; i < 20000; i++) { const { req, res } = fake(i); handler(req, res, () => {}); res.emit('finish'); res.emit('close'); }
  const t = process.hrtime.bigint();
  for (let i = 0; i < n; i++) { const { req, res } = fake(i); handler(req, res, () => {}); res.emit('finish'); res.emit('close'); }
  const ns = Number(process.hrtime.bigint() - t) / n;
  console.log(name.padEnd(28), (ns / 1000).toFixed(2), 'µs per request');
  return ns;
}
const base = bench('fake req/res only', (req, res, next) => next());
const nt = bench('middleware, no tracking', mwNoTrack);
const full = bench('middleware + tracking', mw);
console.log('cost of middleware:', ((nt - base) / 1000).toFixed(2), 'µs; cost of tracking:', ((full - nt) / 1000).toFixed(2), 'µs');
