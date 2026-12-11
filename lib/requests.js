'use strict';

/**
 * HTTP request metrics: counts, status classes and latency per collection
 * window, plus per-route figures.
 *
 * Routes are labelled by their template ("/users/:id"), never the raw URL, so
 * IDs and query strings never become separate entries. The number of distinct
 * routes is capped; extra ones are counted under "(other)".
 */

const UNMATCHED = '(unmatched)';
const OTHER = '(other)';

function percentile(sorted, p) {
    if (!sorted.length) return null;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[idx];
}

const round1 = (n) => (n === null ? null : Math.round(n * 10) / 10);

function statusClass(status) {
    if (status >= 500) return '5xx';
    if (status >= 400) return '4xx';
    if (status >= 300) return '3xx';
    if (status >= 200) return '2xx';
    return 'other';
}

// Uniform random sample of a stream (Algorithm R), so percentiles stay
// accurate at any request rate with bounded memory.
class Reservoir {
    constructor(size) {
        this.size = size;
        this.values = [];
        this.seen = 0;
    }

    add(value) {
        this.seen += 1;
        if (this.values.length < this.size) {
            this.values.push(value);
        } else {
            const j = Math.floor(Math.random() * this.seen);
            if (j < this.size) this.values[j] = value;
        }
    }

    sorted() {
        return this.values.slice().sort((a, b) => a - b);
    }
}

function emptyWindow(reservoirSize) {
    return {
        count: 0,
        aborted: 0,
        status: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0, other: 0 },
        totalMs: 0,
        maxMs: 0,
        latency: new Reservoir(reservoirSize),
        routes: new Map()
    };
}

class RequestTracker {
    constructor({ maxRoutes = 200, reservoirSize = 2000, routeReservoirSize = 200, topRoutes = 20 } = {}) {
        this.maxRoutes = maxRoutes;
        this.reservoirSize = reservoirSize;
        this.routeReservoirSize = routeReservoirSize;
        this.topRoutes = topRoutes;
        this.active = false;
        this.inFlight = 0;
        this.totalSinceStart = 0;
        this.knownRoutes = new Set();
        this._window = emptyWindow(reservoirSize);
        this._windowStart = Date.now();
    }

    /** Mark tracking as in use, so samples include a requests block. */
    enable() {
        this.active = true;
    }

    begin() {
        this.active = true;
        this.inFlight += 1;
        return process.hrtime.bigint();
    }

    /**
     * Record one finished request.
     * @param {object} r { method, route, status, startedAt (from begin()) or durationMs, aborted }
     */
    end({ method = 'GET', route, status = 0, startedAt, durationMs, aborted = false }) {
        this.inFlight = Math.max(0, this.inFlight - 1);
        const ms = durationMs !== undefined
            ? Number(durationMs)
            : Number(process.hrtime.bigint() - startedAt) / 1e6;
        this.record({ method, route, status, durationMs: ms, aborted });
    }

    record({ method = 'GET', route, status = 0, durationMs = 0, aborted = false }) {
        this.active = true;
        this.totalSinceStart += 1;
        const w = this._window;
        w.count += 1;
        if (aborted) {
            w.aborted += 1;
        } else {
            w.status[statusClass(status)] += 1;
        }
        w.totalMs += durationMs;
        if (durationMs > w.maxMs) w.maxMs = durationMs;
        w.latency.add(durationMs);

        const verb = typeof method === 'string' ? method.toUpperCase() : String(method).toUpperCase();
        let label = route || UNMATCHED;
        let key = `${verb} ${label}`;
        if (!this.knownRoutes.has(key)) {
            if (this.knownRoutes.size >= this.maxRoutes) {
                label = OTHER;
                key = `${verb} ${OTHER}`;
            } else {
                this.knownRoutes.add(key);
            }
        }
        let r = w.routes.get(key);
        if (!r) {
            r = { method: verb, route: label, count: 0, errors4xx: 0, errors5xx: 0, totalMs: 0, maxMs: 0, latency: new Reservoir(this.routeReservoirSize) };
            w.routes.set(key, r);
        }
        r.count += 1;
        if (!aborted && status >= 500) r.errors5xx += 1;
        else if (!aborted && status >= 400) r.errors4xx += 1;
        r.totalMs += durationMs;
        if (durationMs > r.maxMs) r.maxMs = durationMs;
        r.latency.add(durationMs);
    }

    /**
     * Figures for the window since the previous call, then start a new
     * window. Returns null if request tracking has never been used.
     */
    takeWindow(now = Date.now()) {
        if (!this.active) return null;
        const w = this._window;
        const seconds = Math.max(0.001, (now - this._windowStart) / 1000);
        this._window = emptyWindow(this.reservoirSize);
        this._windowStart = now;

        const sorted = w.latency.sorted();
        const routes = [...w.routes.values()]
            .sort((a, b) => b.count - a.count)
            .slice(0, this.topRoutes)
            .map((r) => {
                const rs = r.latency.sorted();
                return {
                    method: r.method,
                    route: r.route,
                    count: r.count,
                    errors4xx: r.errors4xx,
                    errors5xx: r.errors5xx,
                    avgMs: round1(r.totalMs / r.count),
                    p95Ms: round1(percentile(rs, 95)),
                    maxMs: round1(r.maxMs)
                };
            });

        return {
            windowSeconds: Math.round(seconds * 100) / 100,
            count: w.count,
            perSecond: round1(w.count / seconds),
            inFlight: this.inFlight,
            aborted: w.aborted,
            status: w.status,
            errorRate: w.count ? round1((w.status['5xx'] / w.count) * 100) : 0,
            latency: w.count
                ? {
                    avgMs: round1(w.totalMs / w.count),
                    p50Ms: round1(percentile(sorted, 50)),
                    p95Ms: round1(percentile(sorted, 95)),
                    p99Ms: round1(percentile(sorted, 99)),
                    maxMs: round1(w.maxMs)
                }
                : null,
            routes,
            totalSinceStart: this.totalSinceStart
        };
    }
}

/**
 * Route template for an Express request, read after the response finished
 * (req.route is set by the router). Returns null when no route matched.
 */
function expressRoute(req) {
    if (!req.route || req.route.path === undefined) return null;
    const p = req.route.path;
    const pathText = Array.isArray(p) ? p.join('|') : String(p);
    return `${req.baseUrl || ''}${pathText}` || '/';
}

module.exports = { RequestTracker, expressRoute, percentile, UNMATCHED, OTHER };
