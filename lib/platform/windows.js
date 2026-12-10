'use strict';

const os = require('os');
const { runCommand } = require('../run');
const parsers = require('../parsers');

// WMIC has been removed from current Windows 11 releases. PowerShell's
// Get-CimInstance reads the same WMI classes and ships with every supported
// Windows version. WMIC is kept only as a fallback for very old systems.
const PS_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'];

function powershell(script, timeoutMs, key) {
    // PowerShell can take a second or two to start on a cold machine.
    return runCommand('powershell.exe', [...PS_ARGS, script], { timeoutMs: Math.max(timeoutMs || 0, 8000), key });
}

class WindowsMonitor {
    constructor() {
        this._osInfo = null;
        this._gpu = null;
    }

    async getDiskUsage({ timeoutMs } = {}) {
        const ps = await powershell(
            "Get-CimInstance -ClassName Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,Size,FreeSpace | ConvertTo-Json -Compress",
            timeoutMs,
            'ps-disk'
        );
        const disks = parsers.parseWindowsDisks(ps.stdout);
        if (disks.length) return disks;

        const wmic = await runCommand('wmic', ['logicaldisk', 'where', 'drivetype=3', 'get', 'caption,freespace,size'], { timeoutMs, key: 'wmic-disk' });
        return parsers.parseWmicDisks(wmic.stdout);
    }

    // CPU is sampled from os.cpus() by the monitor on every platform.
    async getCPUInfo() {
        return null;
    }

    async getMemoryInfo() {
        // On Windows, os.freemem() is the available physical memory reported
        // by GlobalMemoryStatusEx, which already counts standby cache as free.
        const total = Math.round(os.totalmem() / 1024 / 1024);
        const available = Math.round(os.freemem() / 1024 / 1024);
        return { total, free: available, available, used: total - available };
    }

    async getGPUInfo({ timeoutMs } = {}) {
        if (this._gpu) return this._gpu;
        const ps = await powershell(
            'Get-CimInstance -ClassName Win32_VideoController | Select-Object -ExpandProperty Name',
            timeoutMs,
            'ps-gpu'
        );
        this._gpu = ps.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        return this._gpu;
    }

    async getOSInfo() {
        if (this._osInfo) return this._osInfo;
        const version = typeof os.version === 'function' ? os.version() : 'Windows';
        this._osInfo = { raw: `${version} ${os.release()}`.trim() };
        return this._osInfo;
    }

    async getNetworkStats({ timeoutMs } = {}) {
        const result = await runCommand('netstat', ['-e'], { timeoutMs, key: 'netstat' });
        return parsers.parseNetstatE(result.stdout);
    }
}

module.exports = new WindowsMonitor();
module.exports.WindowsMonitor = WindowsMonitor;
