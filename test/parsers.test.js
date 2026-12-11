'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const p = require('../lib/parsers');

test('linux df: drops tmpfs, snaps and zero-size mounts, keeps paths with spaces, dedupes the container root', () => {
    const df = [
        'Filesystem     1024-blocks      Used Available Capacity Mounted on',
        'overlay          102626232  53413768  44053264      55% /',
        'overlay          102626232  53413768  44053264      55% /rom/overlay',
        'tmpfs              8023000         0   8023000       0% /dev/shm',
        '/dev/loop3           56960     56960         0     100% /snap/core20/2318',
        '/dev/sdb1        976285652 312000000 664285652      32% /mnt/My Backup Drive',
        'nfs:/export              0         0         0       0% /mnt/empty'
    ].join('\n');
    const mounts = [
        'overlay / overlay rw 0 0',
        'overlay /rom/overlay overlay rw 0 0',
        'tmpfs /dev/shm tmpfs rw 0 0',
        '/dev/loop3 /snap/core20/2318 squashfs ro 0 0',
        '/dev/sdb1 /mnt/My\\040Backup\\040Drive ext4 rw 0 0'
    ].join('\n');
    const disks = p.linuxDisks(df, mounts);
    assert.deepEqual(disks.map((d) => d.mount), ['/', '/mnt/My Backup Drive']);
    assert.equal(disks[0].usagePercent, 55);
    assert.equal(typeof disks[0].total, 'number');
    assert.equal(disks[1].total, 931.06);
});

test('linux df: busybox output without a mounts table still filters tmpfs', () => {
    const df = [
        'Filesystem           1024-blocks    Used Available Capacity Mounted on',
        'overlay                 61255492  9183900  48930268  16% /',
        'tmpfs                      65536        0     65536   0% /dev',
        'shm                        65536        0     65536   0% /dev/shm'
    ].join('\n');
    assert.deepEqual(p.linuxDisks(df, null).map((d) => d.mount), ['/']);
});

test('linux df: a failed mount line does not discard the rest', () => {
    const df = 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 1000 500 500 50% /\ndf: /mnt/nfs: Stale file handle';
    assert.equal(p.parseDfPosix(df).length, 1);
});

test('meminfo: usage excludes reclaimable page cache (MemAvailable)', () => {
    const text = 'MemTotal:        8216284 kB\nMemFree:         5145600 kB\nMemAvailable:    7806000 kB\nBuffers:            1000 kB\nCached:          2900000 kB\n';
    const mem = p.parseMeminfo(text);
    assert.equal(mem.total, 8024);
    assert.equal(mem.available, 7623);
    assert.equal(mem.used, 8024 - 7623);
    // 2.2.1 computed (total - free) / total = 37%; the correct figure is 5%.
    assert.equal(Math.round((mem.used / mem.total) * 100), 5);
});

test('meminfo: old kernels without MemAvailable get an estimate', () => {
    const mem = p.parseMeminfo('MemTotal: 2048000 kB\nMemFree: 512000 kB\nBuffers: 102400 kB\nCached: 409600 kB\nSReclaimable: 51200 kB\n');
    assert.equal(mem.available, Math.round((512000 + 102400 + 409600 + 51200) / 1024));
});

test('meminfo: garbage returns null', () => {
    assert.equal(p.parseMeminfo('nothing here'), null);
});

test('/proc/net/dev: excludes loopback and container interfaces', () => {
    const text = [
        'Inter-|   Receive                                                |  Transmit',
        ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed',
        '    lo: 9000000   100    0    0    0     0          0         0  9000000   100    0    0    0     0       0          0',
        '  eth0: 1000      10    0    0    0     0          0         0     2000      20    0    0    0     0       0          0',
        'docker0: 500      5    0    0    0     0          0         0      600       6    0    0    0     0       0          0',
        'veth12ab: 500     5    0    0    0     0          0         0      600       6    0    0    0     0       0          0',
        ' wlan0: 30        1    0    0    0     0          0         0       40       1    0    0    0     0       0          0'
    ].join('\n');
    const net = p.parseProcNetDev(text);
    assert.deepEqual(net, { rx: 1030, tx: 2040, interfaces: ['eth0', 'wlan0'] });
});

test('/proc/net/dev: custom exclude pattern', () => {
    const text = '  eth0: 10 0 0 0 0 0 0 0 20 0 0 0 0 0 0 0\n  eth1: 1 0 0 0 0 0 0 0 2 0 0 0 0 0 0 0';
    assert.deepEqual(p.parseProcNetDev(text, /^eth1$/).interfaces, ['eth0']);
});

test('os-release: values containing "=" and quotes', () => {
    const info = p.parseOsRelease('PRETTY_NAME="Ubuntu 24.04.3 LTS"\nNAME="Ubuntu"\nX=a=b\n');
    assert.equal(info.raw, 'Ubuntu 24.04.3 LTS');
    assert.equal(info.X, 'a=b');
});

test('macOS df -kP: numeric GB, system volumes and map entries removed', () => {
    const df = [
        'Filesystem     1024-blocks      Used Available Capacity  Mounted on',
        '/dev/disk3s1s1   482797652  10154212 257093324     4%    /',
        'devfs                  207       207         0   100%    /dev',
        '/dev/disk3s6     482797652   2097172 257093324     1%    /System/Volumes/VM',
        '/dev/disk3s5     482797652 212026292 257093324    46%    /System/Volumes/Data',
        'map auto_home            0         0         0   100%    /System/Volumes/Data/home',
        // Seen on GitHub's macos-latest runner:
        '/dev/disk7s1          532480    503808     27628    95%    /System/Library/AssetsV2/com_apple_MobileAsset_UAF_Siri_Understanding/purpose_auto/c10e.asset/.AssetData',
        '/dev/disk9s1        18000000  17000000   1000000    95%    /Library/Developer/CoreSimulator/Volumes/iOS_22A3351',
        '/dev/disk5s1      15625000   7812500   7812500    50%    /Volumes/USB Stick'
    ].join('\n');
    const disks = p.macDisks(df);
    assert.deepEqual(disks.map((d) => d.mount), ['/', '/System/Volumes/Data', '/Volumes/USB Stick']);
    assert.equal(typeof disks[0].total, 'number');
    assert.equal(disks[0].total, 460.43);
});

test('macOS vm_stat: available counts free + inactive + speculative pages', () => {
    const text = [
        'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
        'Pages free:                               10000.',
        'Pages active:                            400000.',
        'Pages inactive:                          300000.',
        'Pages speculative:                         5000.',
        'Pages wired down:                        150000.'
    ].join('\n');
    const vm = p.parseVmStat(text);
    assert.equal(vm.freeBytes, 10000 * 16384);
    assert.equal(vm.availableBytes, (10000 + 300000 + 5000) * 16384);
    assert.equal(p.parseVmStat(''), null);
});

test('Windows PowerShell disks: single object, array, and bad input', () => {
    const one = '{"DeviceID":"C:","Size":511101161472,"FreeSpace":102220232294}';
    const many = '[{"DeviceID":"C:","Size":511101161472,"FreeSpace":102220232294},{"DeviceID":"D:","Size":1000204886016,"FreeSpace":500102443008}]';
    const single = p.parseWindowsDisks(one);
    assert.equal(single.length, 1);
    assert.equal(single[0].mount, 'C:');
    assert.equal(single[0].drive, 'C:');
    assert.equal(single[0].usagePercent, 80);
    assert.equal(p.parseWindowsDisks(many).length, 2);
    assert.deepEqual(p.parseWindowsDisks('not json'), []);
    assert.deepEqual(p.parseWindowsDisks(''), []);
});

test('Windows wmic fallback handles CRLF output and empty drives', () => {
    const out = 'Caption  FreeSpace     Size\r\r\nC:       102220232294  511101161472\r\r\nE:\r\r\n\r\r\n';
    const disks = p.parseWmicDisks(out);
    assert.equal(disks.length, 1);
    assert.equal(disks[0].drive, 'C:');
});

test('Windows netstat -e', () => {
    const out = 'Interface Statistics\r\n\r\n                           Received            Sent\r\n\r\nBytes                    1234567890        987654321\r\nUnicast packets              123              456\r\n';
    assert.deepEqual(p.parseNetstatE(out), { rx: 1234567890, tx: 987654321 });
    assert.equal(p.parseNetstatE('garbage'), null);
});

test('selectMounts: local disks kept; pseudo, snap and network mounts dropped unless asked', () => {
    const entries = p.parseMountEntries([
        '/dev/sda1 / ext4 rw 0 0',
        'proc /proc proc rw 0 0',
        'tmpfs /run tmpfs rw 0 0',
        '/dev/loop0 /snap/core/1 squashfs ro 0 0',
        'server:/export /mnt/nfs nfs4 rw 0 0',
        'remote: /mnt/cloud fuse.rclone rw 0 0',
        '/dev/sdb1 /mnt/My\\040Data xfs rw 0 0',
        'cgroup2 /sys/fs/cgroup cgroup2 rw 0 0'
    ].join('\n'));
    const def = p.selectMounts(entries);
    assert.deepEqual(def.local.map((e) => e.mount), ['/', '/mnt/My Data']);
    assert.deepEqual(def.network, []);
    const all = p.selectMounts(entries, { includeNetworkMounts: true });
    assert.deepEqual(all.network.map((e) => e.mount), ['/mnt/nfs', '/mnt/cloud']);
});

test('statfsToRow matches df arithmetic (Use% rounds up)', () => {
    const row = p.statfsToRow({ source: '/dev/sda1', mount: '/' }, { bsize: 4096, blocks: 1000, bfree: 300, bavail: 250 });
    assert.equal(row.totalKB, 4000);
    assert.equal(row.usedKB, 2800);
    assert.equal(row.availKB, 1000);
    assert.equal(row.usagePercent, Math.ceil((2800 * 100) / 3800));
    assert.deepEqual(p.rowsToDisks([row, { ...row, mount: '/etc/hosts' }]).map((d) => d.mount), ['/']);
});

test('statfs disks agree with df on this machine', { skip: process.platform !== 'linux' }, async () => {
    const fsMod = require('fs');
    if (typeof fsMod.statfs !== 'function') return;
    const { execFileSync } = require('child_process');
    const linux = new (require('../lib/platform/linux').LinuxMonitor)();
    const viaStatfs = await linux.getDiskUsage({ timeoutMs: 2500 });
    const viaDf = p.linuxDisks(execFileSync('df', ['-kP']).toString(), fsMod.readFileSync('/proc/self/mounts', 'utf8'));
    // The two lists can legitimately differ in which duplicate path they keep
    // (for example inside Docker), so compare the mounts both report.
    const common = viaStatfs.filter((d) => viaDf.some((x) => x.mount === d.mount));
    assert.ok(common.length > 0, 'statfs and df share at least one mount');
    for (const d of common) {
        const match = viaDf.find((x) => x.mount === d.mount);
        assert.ok(Math.abs(match.total - d.total) <= Math.max(0.01, d.total * 0.01), `${d.mount} total ${d.total} vs ${match.total}`);
    }
    assert.ok(!viaStatfs.some((d) => ['/etc/hosts', '/etc/hostname', '/etc/resolv.conf'].includes(d.mount)), 'file bind mounts are not disks');
});

test('dedupe: Docker overlay root and a bind mount on the same host disk show once', () => {
    const rows = [
        { source: 'overlay', mount: '/', totalKB: 151363000, usedKB: 58650000, availKB: 92696000, usagePercent: 39 },
        { source: '/dev/root', mount: '/app', totalKB: 151363000, usedKB: 58650000, availKB: 92696000, usagePercent: 39 },
        { source: '/dev/sdb1', mount: '/data', totalKB: 1000, usedKB: 10, availKB: 990, usagePercent: 1 }
    ];
    assert.deepEqual(p.rowsToDisks(rows).map((d) => d.mount), ['/', '/data']);
});

test('dedupe: same disk read a moment apart (a few writes in between) shows once', () => {
    const rows = [
        { source: 'overlay', mount: '/', totalKB: 151363000, usedKB: 58650000, availKB: 92696000, usagePercent: 39 },
        { source: '/dev/root', mount: '/etc/hosts', totalKB: 151363000, usedKB: 58652048, availKB: 92693952, usagePercent: 39 }
    ];
    assert.deepEqual(p.rowsToDisks(rows).map((d) => d.mount), ['/']);
});

test('dedupe: two different disks of the same size stay separate', () => {
    const rows = [
        { source: '/dev/sdb1', mount: '/data1', totalKB: 976000000, usedKB: 100000000, availKB: 876000000, usagePercent: 11 },
        { source: '/dev/sdc1', mount: '/data2', totalKB: 976000000, usedKB: 500000000, availKB: 476000000, usagePercent: 52 }
    ];
    assert.deepEqual(p.rowsToDisks(rows).map((d) => d.mount), ['/data1', '/data2']);
});
