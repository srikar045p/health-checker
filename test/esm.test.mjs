import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import monitor, { SystemHealthMonitor } from '@srikarp/system-health-monitor';
import client from '@srikarp/system-health-monitor/client';
import legacyClient from '@srikarp/system-health-monitor/client/system-health-client';

const require = createRequire(import.meta.url);

test('ESM default export is the same singleton as require()', () => {
    assert.equal(monitor, require('@srikarp/system-health-monitor'));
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
    assert.match(require('@srikarp/system-health-monitor/package.json').version, /^\d+\.\d+\.\d+$/);
});
