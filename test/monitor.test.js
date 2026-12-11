'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ENTRY = JSON.stringify(path.join(ROOT, 'index.js'));
const { SystemHealthMonitor } = require('../index');

const IS_WINDOWS = process.platform === 'win32';

// Run a script in a fresh Node process (the package exports a singleton).
function runNode(script, { cwd = ROOT, env = process.env, timeoutMs = 30000 } = {}) {
    return new Promise((resolve) => {
        const started = Date.now();
        const child = spawn(process.execPath, ['-e', script], { cwd, env });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d) => { stdout += d; });
        child.stderr.on('data', (d) => { stderr += d; });
        const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
        child.on('close', (code, signal) => {
            clearTimeout(timer);
            resolve({ code, signal, stdout, stderr, elapsed: Date.now() - started });
        });
    });
}

test('getCurrentHealth() before the first sample does not throw (2.2.1 crashed the demo server)', async () => {
    const r = await runNode(`
        const m = require(${ENTRY});
        m.start();
        const cur = m.getCurrentHealth();
        const res = m.getHealthResponse();
        console.log(JSON.stringify({ status: cur.status, data: cur.data, resStatus: res.status, history: res.history.length }));
        m.stop();
    `);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout.trim()), { status: 'starting', data: null, resStatus: 'starting', history: 0 });
});

test('start() does not keep a script running forever', async () => {
    const r = await runNode(`require(${ENTRY}).start(); console.log('done');`, { timeoutMs: 25000 });
    assert.equal(r.signal, null, 'process had to be killed');
    assert.equal(r.code, 0, r.stderr);
});

test('collects a complete, sane sample on this OS', async () => {
    const r = await runNode(`
        const m = require(${ENTRY});
        m.configure({ intervalMs: 1000 });
        (async () => {
            await m.collectHealthMetrics();
            await m.collectHealthMetrics();
            const d = m.getCurrentHealth().data;
            console.log(JSON.stringify({
                cpu: d.system.cpuPercent,
                memTotal: d.memory.systemTotal,
                memUsed: d.memory.systemUsed,
                memPct: d.memory.usagePercent,
                disks: d.disk,
                net: d.network.speed,
                os: d.system.osInfo,
                gpu: d.system.gpu,
                error: m.lastError
            }));
        })();
    `, { timeoutMs: 60000 });
    assert.equal(r.code, 0, r.stderr);
    const s = JSON.parse(r.stdout.trim());
    console.log(`  sample on ${process.platform}:`, JSON.stringify(s));
    assert.equal(s.error, null);
    assert.ok(typeof s.cpu === 'number' && s.cpu >= 0 && s.cpu <= 100, `cpu ${s.cpu}`);
    assert.ok(s.memTotal > 0);
    assert.ok(s.memUsed >= 0 && s.memUsed <= s.memTotal);
    assert.ok(s.memPct >= 0 && s.memPct <= 100);
    assert.ok(Array.isArray(s.disks) && s.disks.length > 0, 'at least one disk');
    for (const d of s.disks) {
        assert.equal(typeof d.total, 'number', `numeric total for ${d.mount}`);
        assert.ok(d.usagePercent >= 0 && d.usagePercent <= 100);
    }
    if (process.platform === 'darwin') assert.equal(s.net, null);
    else assert.ok(s.net && s.net.rx_sec >= 0 && s.net.tx_sec >= 0);
});

test('Linux host memory usage matches MemAvailable, not MemFree', { skip: process.platform !== 'linux' }, async () => {
    const m = new SystemHealthMonitor().configure({ scope: 'host' });
    const sample = await m.getDetailedHealthMetrics();
    assert.equal(sample.memory.scope, 'host');
    const info = fs.readFileSync('/proc/meminfo', 'utf8');
    const kb = (k) => Number(info.match(new RegExp(`${k}:\\s+(\\d+)`))[1]);
    const expected = Math.round((1 - kb('MemAvailable') / kb('MemTotal')) * 100);
    assert.ok(Math.abs(sample.memory.usagePercent - expected) <= 2, `${sample.memory.usagePercent} vs ${expected}`);
});

test('a hung df neither blocks collection nor piles up processes', { skip: IS_WINDOWS }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shm-fakedf-'));
    const marker = 'sleep 37';
    fs.writeFileSync(path.join(dir, 'df'), `#!/bin/sh\n${marker}\n`, { mode: 0o755 });
    try {
        const r = await runNode(`
            const m = require(${ENTRY});
            m.start({ intervalMs: 300, commandTimeoutMs: 300, diskRefreshMs: 0 });
            setTimeout(() => {
                console.log(JSON.stringify({ samples: m.getHealthHistory(1000).length }));
                m.stop();
            }, 4000);
        `, { env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` } });
        assert.equal(r.code, 0, r.stderr);
        const { samples } = JSON.parse(r.stdout.trim());
        assert.ok(samples >= 3, `only ${samples} samples collected`);
        let stuck = 0;
        try { stuck = Number(execFileSync('pgrep', ['-fc', marker]).toString().trim()); } catch (_) { stuck = 0; }
        assert.ok(stuck <= 1, `${stuck} df processes left running`);
    } finally {
        try { execFileSync('pkill', ['-f', marker]); } catch (_) { /* none left */ }
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('logging is off by default and never writes into the package folder', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'shm-cwd-'));
    try {
        const r = await runNode(`
            const m = require(${ENTRY});
            m.collectHealthMetrics().then(() => console.log('ok'));
        `, { cwd });
        assert.equal(r.code, 0, r.stderr);
        assert.equal(fs.existsSync(path.join(cwd, 'logs')), false);
        assert.equal(fs.existsSync(path.join(ROOT, 'logs')), false);
    } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
    }
});

test('logging, when enabled, writes to the chosen folder and prunes old files', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shm-logs-'));
    fs.writeFileSync(path.join(dir, 'health-2000-01-01.log'), 'old\n');
    fs.writeFileSync(path.join(dir, 'unrelated.txt'), 'keep\n');
    try {
        const m = new SystemHealthMonitor().configure({ logging: { dir, retentionDays: 7 } });
        await m.collectHealthMetrics();
        const files = fs.readdirSync(dir).sort();
        assert.ok(files.some((f) => /^health-\d{4}-\d{2}-\d{2}\.log$/.test(f) && f !== 'health-2000-01-01.log'));
        assert.ok(!files.includes('health-2000-01-01.log'), 'old log pruned');
        assert.ok(files.includes('unrelated.txt'), 'other files untouched');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('collection survives a platform collector that throws', async () => {
    const m = new SystemHealthMonitor();
    m.platformMonitor = {
        getDiskUsage: () => { throw new Error('boom'); },
        getMemoryInfo: async () => { throw new Error('boom'); },
        getGPUInfo: async () => [],
        getOSInfo: async () => ({}),
        getNetworkStats: async () => null
    };
    await m.collectHealthMetrics();
    const d = m.getCurrentHealth().data;
    assert.ok(d, 'a sample was still recorded');
    assert.deepEqual(d.disk, []);
    assert.ok(d.memory.systemTotal > 0, 'falls back to os.totalmem()');
});

test('getHealthHistory and getHealthResponse honour since', () => {
    const m = new SystemHealthMonitor();
    m.healthHistory = [1, 2, 3].map((s) => ({ timestamp: `2026-01-01T00:00:0${s}.000Z` }));
    assert.equal(m.getHealthHistory(50).length, 3);
    assert.deepEqual(m.getHealthHistory(50, '2026-01-01T00:00:02.000Z').map((h) => h.timestamp.slice(17, 19)), ['03']);
    assert.equal(m.getHealthHistory(50, 'not a date').length, 3);
    assert.equal(m.getHealthResponse({ since: '2026-01-01T00:00:03.000Z' }).history.length, 0);
});

test('getHealthResponse reports stale data when collection stops producing samples', () => {
    const m = new SystemHealthMonitor();
    m._running = true;
    m.healthHistory = [{ timestamp: new Date(Date.now() - 60000).toISOString() }];
    const res = m.getHealthResponse();
    assert.equal(res.stale, true);
    assert.equal(res.status, 'stale');
});

test('network speed: counter reset gives 0, unsupported platform gives null', () => {
    const m = new SystemHealthMonitor();
    assert.deepEqual(m._networkSpeed({ rx: 1000, tx: 1000 }, 0), { rx_sec: 0, tx_sec: 0 });
    assert.deepEqual(m._networkSpeed({ rx: 10, tx: 3000 }, 1000), { rx_sec: 0, tx_sec: 2000 });
    assert.equal(m._networkSpeed(null, 2000), null);
});

test('getSystemHealthUI escapes the endpoint and options', () => {
    const m = new SystemHealthMonitor();
    const html = m.getSystemHealthUI('/x\'</script><script>alert(1)</script>', { refreshInterval: 5000 });
    assert.ok(!html.includes('</script><script>alert(1)'));
    assert.ok(html.includes('\\u003c/script>'));
    assert.ok(html.includes('"refreshInterval":5000'));
});

test('memory alert fires only above the configured threshold', () => {
    const m = new SystemHealthMonitor().configure({ memoryAlertPercent: 80 });
    m.checkHealthAlerts({ memory: { usagePercent: 79 } });
    assert.equal(m.alerts.length, 0);
    m.checkHealthAlerts({ memory: { usagePercent: 81 } });
    assert.equal(m.alerts.length, 1);
});

test('createMonitor returns an independent, configured, stopped monitor', () => {
    const { createMonitor } = require('../index');
    const a = createMonitor({ intervalMs: 1234 });
    const b = createMonitor();
    assert.notEqual(a, b);
    assert.equal(a.options.intervalMs, 1234);
    assert.equal(b.options.intervalMs, 4000);
    assert.equal(a.monitoringInterval, null);
});

function fakeContainer(overrides = {}) {
    return {
        cgroupVersion: 2, memoryLimit: 512, memoryUsed: 480, memoryUsage: 500,
        cpuLimitCores: 1.5, cpuPercent: 40, oomKills: 0, oomKillsSinceStart: 0, ...overrides
    };
}

test('scope auto: a container memory limit below host RAM becomes the memory total', async () => {
    const m = new SystemHealthMonitor();
    m.sampleContainer = async () => fakeContainer();
    const d = await m.getDetailedHealthMetrics();
    assert.equal(d.memory.scope, 'container');
    assert.equal(d.memory.systemTotal, 512);
    assert.equal(d.memory.systemUsed, 480);
    assert.equal(d.memory.usagePercent, 94);
    assert.ok(d.memory.host.total > 0);
    assert.equal(d.system.cpuScope, 'container');
    assert.equal(d.system.cpuPercent, 40);
    assert.equal(d.system.cpuLimitCores, 1.5);
    assert.equal(d.container.memoryLimit, 512);
    m.checkHealthAlerts(d);
    assert.match(m.alerts[0].message, /container memory limit: 94%/);
});

test('scope host ignores container limits; no limits means no container block', async () => {
    const m = new SystemHealthMonitor().configure({ scope: 'host' });
    m.sampleContainer = async () => fakeContainer();
    const d = await m.getDetailedHealthMetrics();
    assert.equal(d.memory.scope, 'host');
    assert.equal(d.system.cpuScope, 'host');

    const n = new SystemHealthMonitor();
    n.sampleContainer = async () => fakeContainer({ memoryLimit: null, cpuLimitCores: null });
    const e = await n.getDetailedHealthMetrics();
    assert.equal(e.memory.scope, 'host');
    assert.equal(e.container, null);
});

test('OOM kills since start raise a critical alert', async () => {
    const m = new SystemHealthMonitor();
    m.sampleContainer = async () => fakeContainer({ memoryUsed: 100, oomKills: 5, oomKillsSinceStart: 2 });
    const d = await m.getDetailedHealthMetrics();
    m.checkHealthAlerts(d);
    assert.deepEqual(m.alerts.map((a) => [a.type, a.level]), [['oom', 'critical']]);
});

test('unmeasurable values are null, not 0', async () => {
    const m = new SystemHealthMonitor();
    const d = await m.getDetailedHealthMetrics();
    assert.equal(d.process.eventLoopUtilization.percent, null, 'first sample has no ELU yet');
});
