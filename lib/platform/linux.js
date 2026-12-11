'use strict';

const fs = require('fs').promises;
const { runCommand } = require('../run');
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
    }

    async getDiskUsage({ timeoutMs } = {}) {
        // -kP is understood by GNU coreutils and busybox (Alpine). Filtering by
        // filesystem type uses /proc/self/mounts instead of GNU-only flags.
        const [result, mounts] = await Promise.all([
            runCommand('df', ['-kP'], { timeoutMs, key: 'df' }),
            readText('/proc/self/mounts')
        ]);
        if (!result.stdout) return [];
        return parsers.linuxDisks(result.stdout, mounts);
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
