'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const client = require('../client/system-health-client');

const { escapeHtml, mergeHistory, buildUrl, CHART_JS_URL } = client._internals;

test('client loads outside a browser without throwing (SSR safety)', () => {
    assert.equal(typeof client.initMonitor, 'function');
});

test('escapeHtml neutralises markup from hostnames, mount points and GPU names', () => {
    assert.equal(escapeHtml('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    assert.equal(escapeHtml(null), '');
    assert.equal(escapeHtml(4), '4');
});

test('mergeHistory dedupes by timestamp, sorts, and keeps the newest N', () => {
    const a = [{ timestamp: '2026-01-01T00:00:01Z' }, { timestamp: '2026-01-01T00:00:02Z' }];
    const b = [{ timestamp: '2026-01-01T00:00:02Z' }, { timestamp: '2026-01-01T00:00:03Z' }, { timestamp: '2026-01-01T00:00:00Z' }];
    const merged = mergeHistory(a, b, 3);
    assert.deepEqual(merged.map((h) => h.timestamp.slice(-3)), ['01Z', '02Z', '03Z']);
});

test('buildUrl adds since correctly with and without an existing query string', () => {
    assert.equal(buildUrl('/_system-health', null), '/_system-health');
    assert.equal(buildUrl('/_system-health', '2026-01-01T00:00:00.000Z'), '/_system-health?since=2026-01-01T00%3A00%3A00.000Z');
    assert.equal(buildUrl('/api?x=1', 'a'), '/api?x=1&since=a');
});

test('Chart.js is pinned to an exact version', () => {
    assert.match(CHART_JS_URL, /chart\.js@\d+\.\d+\.\d+\//);
});

test('aggregateRoutes merges windows: sums counts, weighted average, worst p95', () => {
    const { aggregateRoutes } = client._internals;
    const history = [
        { requests: { routes: [{ method: 'GET', route: '/a', count: 10, errors4xx: 1, errors5xx: 0, avgMs: 10, p95Ms: 20, maxMs: 30 }] } },
        { requests: null },
        { requests: { routes: [{ method: 'GET', route: '/a', count: 30, errors4xx: 0, errors5xx: 2, avgMs: 20, p95Ms: 50, maxMs: 60 }] } }
    ];
    const [a] = aggregateRoutes(history);
    assert.equal(a.count, 40);
    assert.equal(a.errors4xx, 1);
    assert.equal(a.errors5xx, 2);
    assert.equal(a.totalMs / a.count, 17.5);
    assert.equal(a.worstP95, 50);
    assert.equal(a.maxMs, 60);
});
