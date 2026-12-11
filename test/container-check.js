'use strict';

// Run inside a container started with known limits, e.g.
//   docker run --memory=512m --cpus=1.5 -e EXPECT_MEMORY_MB=512 -e EXPECT_CPUS=1.5 ...
// Used by the "Container limits" CI job; not part of `npm test`.

const assert = require('assert');
const { createMonitor } = require('../index');

const expectMemory = Number(process.env.EXPECT_MEMORY_MB);
const expectCpus = Number(process.env.EXPECT_CPUS);

(async () => {
    const monitor = createMonitor();
    await monitor.collectHealthMetrics();
    // Burn some CPU so the second sample has something to measure.
    const until = Date.now() + 1500;
    while (Date.now() < until) Math.sqrt(Math.random());
    await monitor.collectHealthMetrics();

    const d = monitor.getCurrentHealth().data;
    console.log(JSON.stringify({
        memory: d.memory,
        system: { cpuPercent: d.system.cpuPercent, cpuScope: d.system.cpuScope, cpuLimitCores: d.system.cpuLimitCores, hostCpuPercent: d.system.hostCpuPercent },
        container: d.container,
        disk: d.disk,
        error: monitor.lastError
    }, null, 2));

    assert.equal(monitor.lastError, null);
    assert.equal(d.memory.scope, 'container', 'memory should be container-scoped');
    assert.equal(d.memory.systemTotal, expectMemory, 'memory total should equal the container limit');
    assert.ok(d.memory.systemUsed > 0 && d.memory.systemUsed < expectMemory, 'working set within the limit');
    assert.ok(d.memory.host.total > expectMemory, 'host memory still reported');
    assert.equal(d.system.cpuScope, 'container');
    assert.equal(d.system.cpuLimitCores, expectCpus);
    assert.ok(d.system.cpuPercent > 0 && d.system.cpuPercent <= 100, `cpu ${d.system.cpuPercent}`);
    assert.equal(d.container.cgroupVersion, 2);
    assert.ok(d.disk.length > 0, 'at least one disk');
    console.log('Container limits detected correctly.');
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
