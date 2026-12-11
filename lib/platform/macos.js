'use strict';

const os = require('os');
const { runCommand } = require('../run');
const parsers = require('../parsers');

class MacOSMonitor {
    constructor() {
        this._osInfo = null;
        this._gpu = null;
    }

    async getDiskUsage({ timeoutMs } = {}) {
        // -kP gives numeric 1K blocks (the old `df -h` returned strings like "460Gi").
        const result = await runCommand('df', ['-kP'], { timeoutMs, key: 'df' });
        if (!result.stdout) return [];
        return parsers.macDisks(result.stdout);
    }

    // CPU is sampled from os.cpus() by the monitor on every platform.
    async getCPUInfo() {
        return null;
    }

    async getMemoryInfo({ timeoutMs } = {}) {
        // os.freemem() on macOS counts only completely free pages, so memory
        // looks almost full. vm_stat adds inactive and speculative pages.
        const result = await runCommand('vm_stat', [], { timeoutMs, key: 'vm_stat' });
        const vm = parsers.parseVmStat(result.stdout);
        if (!vm) return null;
        const total = Math.round(os.totalmem() / 1024 / 1024);
        const available = Math.min(total, Math.round(vm.availableBytes / 1024 / 1024));
        return {
            total,
            free: Math.round(vm.freeBytes / 1024 / 1024),
            available,
            used: total - available
        };
    }

    async getGPUInfo() {
        // system_profiler takes 1-2 seconds: look it up once.
        if (this._gpu) return this._gpu;
        const result = await runCommand('system_profiler', ['SPDisplaysDataType'], { timeoutMs: 15000, key: 'system_profiler' });
        this._gpu = [...result.stdout.matchAll(/Chipset Model:\s*(.+)/g)].map((m) => m[1].trim());
        return this._gpu;
    }

    async getOSInfo({ timeoutMs } = {}) {
        if (this._osInfo) return this._osInfo;
        const result = await runCommand('sw_vers', [], { timeoutMs, key: 'sw_vers' });
        const info = {};
        for (const line of result.stdout.split('\n')) {
            const idx = line.indexOf(':');
            if (idx > 0) info[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
        }
        const raw = `${info.ProductName || 'macOS'} ${info.ProductVersion || os.release()}`.trim();
        this._osInfo = { raw };
        return this._osInfo;
    }

    // Not implemented on macOS yet. Returning null tells the dashboard to say
    // so, instead of drawing a flat zero line.
    async getNetworkStats() {
        return null;
    }
}

module.exports = new MacOSMonitor();
module.exports.MacOSMonitor = MacOSMonitor;
