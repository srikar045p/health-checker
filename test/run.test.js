'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runCommand, withTimeout } = require('../lib/run');

const node = process.execPath;

test('runCommand kills a command that exceeds its timeout', async () => {
    const started = Date.now();
    const result = await runCommand(node, ['-e', 'setTimeout(() => {}, 30000)'], { timeoutMs: 300, key: 'slow' });
    assert.equal(result.ok, false);
    assert.match(result.error, /timed out/);
    assert.ok(Date.now() - started < 3000, 'resolved promptly');
});

test('runCommand never starts a second copy while the first is still running', async () => {
    const first = runCommand(node, ['-e', 'setTimeout(() => {}, 800)'], { timeoutMs: 5000, key: 'guarded' });
    const second = await runCommand(node, ['-e', '0'], { timeoutMs: 5000, key: 'guarded' });
    assert.equal(second.ok, false);
    assert.match(second.error, /in progress/);
    assert.equal((await first).ok, true);
});

test('runCommand returns stdout even when the command exits non-zero', async () => {
    const result = await runCommand(node, ['-e', 'console.log("partial"); process.exit(1)'], { timeoutMs: 5000, key: 'nonzero' });
    assert.equal(result.ok, false);
    assert.equal(result.code, 1);
    assert.equal(result.stdout.trim(), 'partial');
});

test('runCommand resolves (does not throw) for a missing command', async () => {
    const result = await runCommand('definitely-not-a-real-command-xyz', [], { timeoutMs: 2000 });
    assert.equal(result.ok, false);
    assert.ok(result.error);
});

test('withTimeout falls back when the promise is slow', async () => {
    // withTimeout's own timer is unref'd; keep the test's event loop alive.
    const keepAlive = setTimeout(() => {}, 1000);
    const value = await withTimeout(new Promise(() => {}), 50, 'fallback');
    clearTimeout(keepAlive);
    assert.equal(value, 'fallback');
    assert.equal(await withTimeout(Promise.resolve(1), 1000, 2), 1);
});
