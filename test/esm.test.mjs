import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import monitor, { SystemHealthMonitor, createMonitor } from 'system-health-checker';
import client from 'system-health-checker/client';
import legacyClient from 'system-health-checker/client/system-health-client';

const require = createRequire(import.meta.url);

test('ESM default export is the same singleton as require()', () => {
    assert.equal(monitor, require('system-health-checker'));
    assert.equal(typeof monitor.middleware, 'function');
});

test('ESM named export SystemHealthMonitor creates independent monitors', () => {
    const m = new SystemHealthMonitor();
    assert.notEqual(m, monitor);
    assert.equal(m.getCurrentHealth().status, 'starting');
});

test('client is importable by its short and its old path', () => {
    assert.equal(typeof client.initMonitor, 'function');
    assert.equal(client, legacyClient);
});

test('package.json stays importable', () => {
    assert.match(require('system-health-checker/package.json').version, /^\d+\.\d+\.\d+$/);
});

test('ESM createMonitor export', () => {
    const m = createMonitor({ intervalMs: 999 });
    assert.equal(m.options.intervalMs, 999);
    assert.notEqual(m, monitor);
});
