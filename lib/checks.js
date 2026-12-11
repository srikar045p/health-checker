'use strict';

/**
 * Health checks (database, cache, upstream URL, anything async) with a
 * timeout each. Used by readiness probes, the dashboard and alerts.
 *
 * A check is either a function (sync or async) that throws or returns false
 * on failure, or { url, expectStatus?, method?, headers?, timeoutMs? } for an
 * HTTP check.
 */

function withDeadline(promise, ms) {
    let timer;
    const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
        if (timer.unref) timer.unref();
    });
    return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

function httpCheck(spec, timeoutMs) {
    return async () => {
        if (typeof fetch !== 'function') throw new Error('fetch() is not available in this Node.js version');
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const res = await fetch(spec.url, {
                method: spec.method || 'GET',
                headers: spec.headers,
                signal: controller.signal,
                redirect: 'manual'
            });
            // Drain the body so the connection can be reused.
            try { await res.arrayBuffer(); } catch (_) { /* ignore */ }
            const ok = spec.expectStatus !== undefined
                ? (Array.isArray(spec.expectStatus) ? spec.expectStatus.includes(res.status) : res.status === spec.expectStatus)
                : res.status >= 200 && res.status < 300;
            if (!ok) throw new Error(`HTTP ${res.status}`);
            return true;
        } finally {
            clearTimeout(timer);
        }
    };
}

function normaliseChecks(checks, defaultTimeoutMs) {
    const list = [];
    for (const [name, spec] of Object.entries(checks || {})) {
        if (typeof spec === 'function') {
            list.push({ name, run: spec, timeoutMs: defaultTimeoutMs });
        } else if (spec && typeof spec === 'object' && spec.url) {
            const timeoutMs = spec.timeoutMs || defaultTimeoutMs;
            list.push({ name, run: httpCheck(spec, timeoutMs), timeoutMs });
        } else if (spec && typeof spec === 'object' && typeof spec.check === 'function') {
            list.push({ name, run: spec.check, timeoutMs: spec.timeoutMs || defaultTimeoutMs });
        } else {
            throw new TypeError(`Health check "${name}" must be a function, { url } or { check }`);
        }
    }
    return list;
}

class CheckRunner {
    constructor() {
        this.checks = [];
        this._last = null;
        this._inFlight = null;
    }

    configure(checks, timeoutMs) {
        this.checks = normaliseChecks(checks, timeoutMs);
        this._last = null;
    }

    get size() {
        return this.checks.length;
    }

    /**
     * Run every check, or reuse a result younger than maxAgeMs. Concurrent
     * callers share one run.
     */
    async run({ maxAgeMs = 0 } = {}) {
        if (!this.checks.length) return null;
        if (this._last && maxAgeMs > 0 && Date.now() - this._last.at < maxAgeMs) return this._last.result;
        if (this._inFlight) return this._inFlight;

        this._inFlight = (async () => {
            const entries = await Promise.all(this.checks.map(async (c) => {
                const started = process.hrtime.bigint();
                let status = 'ok';
                let error;
                try {
                    const value = await withDeadline(Promise.resolve().then(() => c.run()), c.timeoutMs);
                    if (value === false) {
                        status = 'fail';
                        error = 'check returned false';
                    }
                } catch (err) {
                    status = 'fail';
                    error = err && err.message ? err.message : String(err);
                }
                const durationMs = Math.round(Number(process.hrtime.bigint() - started) / 1e5) / 10;
                return [c.name, error ? { status, durationMs, error } : { status, durationMs }];
            }));
            const checks = Object.fromEntries(entries);
            const result = {
                status: Object.values(checks).every((c) => c.status === 'ok') ? 'ok' : 'fail',
                checkedAt: new Date().toISOString(),
                checks
            };
            this._last = { at: Date.now(), result };
            return result;
        })();

        try {
            return await this._inFlight;
        } finally {
            this._inFlight = null;
        }
    }
}

module.exports = { CheckRunner, normaliseChecks };
