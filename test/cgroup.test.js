'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cg = require('../lib/cgroup');

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

// Build a fake filesystem root: { 'proc/self/cgroup': '...', 'sys/fs/cgroup/memory.max': '...' }
function fakeRoot(files) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shc-cgroup-'));
    for (const [rel, content] of Object.entries(files)) {
        const file = path.join(root, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
    }
    return root;
}

const v2Mountinfo = '30 23 0:26 / /sys/fs/cgroup rw,nosuid - cgroup2 cgroup2 rw\n';

test('cgroup v2 inside a container with its own namespace (Docker --memory, --cpus)', async () => {
    const root = fakeRoot({
        'proc/self/cgroup': '0::/\n',
        'proc/self/mountinfo': v2Mountinfo,
        'sys/fs/cgroup/memory.max': `${512 * MiB}\n`,
        'sys/fs/cgroup/memory.current': `${300 * MiB}\n`,
        'sys/fs/cgroup/memory.stat': `anon ${150 * MiB}\nfile ${150 * MiB}\ninactive_file ${100 * MiB}\n`,
        'sys/fs/cgroup/memory.events': 'low 0\nhigh 0\nmax 4\noom 1\noom_kill 1\n',
        'sys/fs/cgroup/cpu.max': '150000 100000\n',
        'sys/fs/cgroup/cpu.stat': 'usage_usec 123456789\nuser_usec 1\nsystem_usec 1\n'
    });
    const loc = await cg.locate({ root });
    assert.equal(loc.version, 2);
    assert.deepEqual(await cg.readMemory(loc), {
        limitBytes: 512 * MiB,
        usageBytes: 300 * MiB,
        workingSetBytes: 200 * MiB,
        oomKills: 1
    });
    assert.equal(await cg.readCpuLimit(loc), 1.5);
    assert.equal(await cg.readCpuUsageMicros(loc), 123456789);
});

test('cgroup v2 Kubernetes: limit set on the pod (parent) cgroup is found', async () => {
    const pod = 'kubepods.slice/kubepods-burstable.slice/kubepods-burstable-pod1.slice';
    const ctr = `${pod}/cri-containerd-abc.scope`;
    const root = fakeRoot({
        'proc/self/cgroup': `0::/${ctr}\n`,
        'proc/self/mountinfo': v2Mountinfo,
        [`sys/fs/cgroup/${pod}/memory.max`]: `${1 * GiB}\n`,
        [`sys/fs/cgroup/${pod}/cpu.max`]: '50000 100000\n',
        [`sys/fs/cgroup/${ctr}/memory.max`]: 'max\n',
        [`sys/fs/cgroup/${ctr}/memory.current`]: `${600 * MiB}\n`,
        [`sys/fs/cgroup/${ctr}/memory.stat`]: 'inactive_file 0\n',
        [`sys/fs/cgroup/${ctr}/cpu.max`]: 'max 100000\n',
        [`sys/fs/cgroup/${ctr}/cpu.stat`]: 'usage_usec 42\n'
    });
    const loc = await cg.locate({ root });
    const mem = await cg.readMemory(loc);
    assert.equal(mem.limitBytes, 1 * GiB);
    assert.equal(mem.workingSetBytes, 600 * MiB);
    assert.equal(await cg.readCpuLimit(loc), 0.5);
});

test('cgroup v2 without limits reports null limits (memory.max = max)', async () => {
    const root = fakeRoot({
        'proc/self/cgroup': '0::/user.slice/session-1.scope\n',
        'proc/self/mountinfo': v2Mountinfo,
        'sys/fs/cgroup/user.slice/session-1.scope/memory.max': 'max\n',
        'sys/fs/cgroup/user.slice/session-1.scope/memory.current': `${2 * GiB}\n`,
        'sys/fs/cgroup/user.slice/session-1.scope/cpu.max': 'max 100000\n'
    });
    const loc = await cg.locate({ root });
    const mem = await cg.readMemory(loc);
    assert.equal(mem.limitBytes, null);
    assert.equal(mem.oomKills, null);
    assert.equal(await cg.readCpuLimit(loc), null);
});

test('cgroup v1 without namespace: mount root is the container path (older Docker)', async () => {
    const id = '/docker/0123abcd';
    const root = fakeRoot({
        'proc/self/cgroup': `12:memory:${id}\n11:cpu,cpuacct:${id}\n0::/\n`,
        'proc/self/mountinfo': [
            `40 30 0:35 ${id} /sys/fs/cgroup/memory ro,nosuid - cgroup cgroup rw,memory`,
            `41 30 0:36 ${id} /sys/fs/cgroup/cpu,cpuacct ro,nosuid - cgroup cgroup rw,cpu,cpuacct`,
            '42 30 0:37 / /sys/fs/cgroup/unified rw - cgroup2 cgroup2 rw'
        ].join('\n'),
        'sys/fs/cgroup/memory/memory.limit_in_bytes': `${256 * MiB}\n`,
        'sys/fs/cgroup/memory/memory.usage_in_bytes': `${200 * MiB}\n`,
        'sys/fs/cgroup/memory/memory.stat': `total_inactive_file ${50 * MiB}\nhierarchical_memory_limit 9223372036854771712\n`,
        'sys/fs/cgroup/memory/memory.oom_control': 'oom_kill_disable 0\nunder_oom 0\noom_kill 3\n',
        'sys/fs/cgroup/cpu,cpuacct/cpu.cfs_quota_us': '200000\n',
        'sys/fs/cgroup/cpu,cpuacct/cpu.cfs_period_us': '100000\n',
        'sys/fs/cgroup/cpu,cpuacct/cpuacct.usage': '5000000000\n'
    });
    const loc = await cg.locate({ root });
    assert.equal(loc.version, 1, 'hybrid host: v2 mount without memory files is skipped');
    assert.deepEqual(await cg.readMemory(loc), {
        limitBytes: 256 * MiB,
        usageBytes: 200 * MiB,
        workingSetBytes: 150 * MiB,
        oomKills: 3
    });
    assert.equal(await cg.readCpuLimit(loc), 2);
    assert.equal(await cg.readCpuUsageMicros(loc), 5000000);
});

test('cgroup v1 unlimited quota (-1) and "unlimited" memory value give null', async () => {
    const root = fakeRoot({
        'proc/self/cgroup': '4:memory:/\n3:cpu:/\n',
        'proc/self/mountinfo': [
            '39 38 0:30 / /sys/fs/cgroup/cpu rw - cgroup cgroup rw,cpu',
            '45 38 0:36 / /sys/fs/cgroup/memory rw - cgroup cgroup rw,memory'
        ].join('\n'),
        'sys/fs/cgroup/memory/memory.limit_in_bytes': '9223372036854771712\n',
        'sys/fs/cgroup/memory/memory.usage_in_bytes': `${100 * MiB}\n`,
        'sys/fs/cgroup/cpu/cpu.cfs_quota_us': '-1\n',
        'sys/fs/cgroup/cpu/cpu.cfs_period_us': '100000\n'
    });
    const loc = await cg.locate({ root });
    assert.equal((await cg.readMemory(loc)).limitBytes, null);
    assert.equal(await cg.readCpuLimit(loc), null);
});

test('no cgroup files at all (macOS, Windows, locked-down sandboxes) returns null', async () => {
    const root = fakeRoot({ 'etc/hostname': 'x' });
    assert.equal(await cg.locate({ root }), null);
    assert.equal(await cg.readMemory(null), null);
});

test('limit search never reads above the cgroup mount point', async () => {
    const root = fakeRoot({
        'proc/self/cgroup': '0::/app\n',
        'proc/self/mountinfo': v2Mountinfo,
        // A stray file above the mount must be ignored.
        'sys/fs/memory.max': '1\n',
        'sys/fs/cgroup/app/memory.max': 'max\n',
        'sys/fs/cgroup/app/memory.current': '10\n'
    });
    const loc = await cg.locate({ root });
    assert.equal((await cg.readMemory(loc)).limitBytes, null);
});

test('live: limit agrees with Node\'s own cgroup reading', { skip: process.platform !== 'linux' || typeof process.constrainedMemory !== 'function' }, async () => {
    const loc = await cg.locate();
    const mem = await cg.readMemory(loc);
    const nodeLimit = process.constrainedMemory();
    const nodeHasLimit = nodeLimit > 0 && nodeLimit < cg.UNLIMITED_THRESHOLD && nodeLimit < os.totalmem();
    if (!mem) {
        assert.ok(!nodeHasLimit, 'Node sees a limit we could not read');
        return;
    }
    if (nodeHasLimit) assert.equal(mem.limitBytes, nodeLimit);
    else assert.ok(mem.limitBytes === null || mem.limitBytes >= os.totalmem() || mem.limitBytes === nodeLimit);
});
