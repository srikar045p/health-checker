'use strict';

const fsCallback = require('fs');
const fs = fsCallback.promises;
const { runCommand, withTimeout } = require('../run');
const parsers = require('../parsers');

async function readText(file) {
    try {
        return await fs.readFile(file, 'utf8');
    } catch (_) {
        return null;
    }
}

class LinuxMonitor {
    constructor() {
        this._osInfo = null;
        this._gpu = null;
        this._stuckMounts = new Set();
    }

    async getDiskUsage({ timeoutMs, includeNetworkMounts = false } = {}) {
        const mountsText = await readText('/proc/self/mounts');

        // Node < 18.15 has no fs.statfs: fall back to `df -kP` (GNU and busybox).
        if (typeof fsCallback.statfs !== 'function' || !mountsText) {
            const result = await runCommand('df', ['-kP'], { timeoutMs, key: 'df' });
            if (!result.stdout) return [];
            return parsers.linuxDisks(result.stdout, mountsText);
        }

        const { local, network } = parsers.selectMounts(parsers.parseMountEntries(mountsText), { includeNetworkMounts });

        // Local filesystems: read directly, no child process. A mount that
        // ever fails to answer within the timeout is not asked again, so a
        // misbehaving device cannot tie up more than one worker thread.
        const localRows = await Promise.all(local
            .filter((e) => !this._stuckMounts.has(e.mount))
            .map(async (e) => {
                // Docker bind-mounts single files (/etc/hosts, /etc/hostname,
                // /etc/resolv.conf); they are not disks.
                const info = await withTimeout(fs.stat(e.mount).catch(() => null), timeoutMs || 2500, 'timeout');
                if (info === 'timeout') {
                    this._stuckMounts.add(e.mount);
                    return null;
                }
                if (!info || !info.isDirectory()) return null;
                const st = await withTimeout(fs.statfs(e.mount).catch(() => null), timeoutMs || 2500, 'timeout');
                if (st === 'timeout') {
                    this._stuckMounts.add(e.mount);
                    return null;
                }
                return st ? parsers.statfsToRow(e, st) : null;
            }));

        // Network filesystems (opt-in): a killable `df` with a timeout.
        let networkRows = [];
        if (network.length) {
            const result = await runCommand('df', ['-kP', ...network.map((e) => e.mount)], { timeoutMs, key: 'df-network' });
            const byMount = new Map(network.map((e) => [e.mount, e]));
            networkRows = parsers.parseDfPosix(result.stdout).filter((r) => byMount.has(r.mount));
        }

        return parsers.rowsToDisks([...localRows.filter(Boolean), ...networkRows]);
    }

    // CPU is sampled from os.cpus() by the monitor on every platform.
    async getCPUInfo() {
        return null;
    }

    async getMemoryInfo() {
        const text = await readText('/proc/meminfo');
        return text ? parsers.parseMeminfo(text) : null;
    }

    async getGPUInfo({ timeoutMs } = {}) {
        // Hardware does not change while the process runs: look it up once.
        if (this._gpu) return this._gpu;
        const result = await runCommand('lspci', [], { timeoutMs, key: 'lspci' });
        this._gpu = result.stdout
            .split('\n')
            .filter((l) => /VGA compatible|3D controller|Display controller/i.test(l))
            .map((l) => l.replace(/^\S+\s+/, '').trim());
        return this._gpu;
    }

    async getOSInfo() {
        if (this._osInfo) return this._osInfo;
        const text = await readText('/etc/os-release');
        this._osInfo = text ? parsers.parseOsRelease(text) : {};
        return this._osInfo;
    }

    async getNetworkStats({ networkExclude } = {}) {
        const text = await readText('/proc/net/dev');
        return text ? parsers.parseProcNetDev(text, networkExclude) : null;
    }
}

module.exports = new LinuxMonitor();
module.exports.LinuxMonitor = LinuxMonitor;
