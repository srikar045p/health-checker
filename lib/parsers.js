'use strict';

/**
 * Pure parsers for command and /proc output. No I/O here, so every platform's
 * parsing can be tested on any OS against recorded output.
 */

const KB_PER_GB = 1024 * 1024;

const round2 = (n) => Math.round(n * 100) / 100;
const kbToGB = (kb) => round2(kb / KB_PER_GB);

// Pseudo, in-memory and read-only image filesystems that are never useful in a
// disk-usage panel. squashfs covers snap packages, which always show 100%.
const IGNORED_FS_TYPES = new Set([
    'tmpfs', 'devtmpfs', 'squashfs', 'proc', 'sysfs', 'devpts', 'mqueue', 'cgroup', 'cgroup2',
    'ramfs', 'efivarfs', 'nsfs', 'tracefs', 'securityfs', 'debugfs', 'autofs', 'binfmt_misc',
    'hugetlbfs', 'rpc_pipefs', 'configfs', 'pstore', 'bpf', 'fusectl', 'fuse.snapfuse',
    'fuse.lxcfs', 'iso9660', 'devfs', 'shm', 'none'
]);

// Interfaces whose traffic is either local or a duplicate of traffic already
// counted on a physical interface (Docker, Kubernetes CNI, libvirt, VPN tunnels).
const DEFAULT_NETWORK_EXCLUDE = /^(lo|docker\d*|veth|br-|virbr|cni|flannel|cali|vxlan|kube-|tunl|weave|cilium|lxc|lxd|podman|genev)/;

/**
 * Parse `df -kP` output (GNU coreutils, busybox and macOS all support -kP).
 * Locates the "NN%" capacity column so mount points containing spaces survive.
 */
function parseDfPosix(stdout) {
    const rows = [];
    const lines = String(stdout || '').trim().split(/\r?\n/).slice(1);
    for (const line of lines) {
        const parts = line.trim().split(/\s+/);
        const pctIndex = parts.findIndex((p, i) => i >= 4 && /^\d+%$/.test(p));
        if (pctIndex < 4) continue;
        const totalKB = Number(parts[pctIndex - 3]);
        const usedKB = Number(parts[pctIndex - 2]);
        const availKB = Number(parts[pctIndex - 1]);
        if (![totalKB, usedKB, availKB].every(Number.isFinite)) continue;
        rows.push({
            source: parts.slice(0, pctIndex - 3).join(' '),
            mount: parts.slice(pctIndex + 1).join(' '),
            totalKB,
            usedKB,
            availKB,
            usagePercent: parseInt(parts[pctIndex], 10)
        });
    }
    return rows;
}

/**
 * Parse /proc/self/mounts into Map(mountPoint -> fsType).
 * The kernel escapes spaces, tabs, newlines and backslashes as octal.
 */
function parseProcMounts(text) {
    const map = new Map();
    const decode = (s) => s.replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
    for (const line of String(text || '').split('\n')) {
        const parts = line.split(' ');
        if (parts.length < 3) continue;
        map.set(decode(parts[1]), parts[2]);
    }
    return map;
}

// Remote filesystems. fs.statfs() on a hung remote mount blocks a libuv
// worker thread with no way to cancel it, so these are skipped by default and,
// when requested, read with a killable `df` process instead.
const NETWORK_FS_TYPES = new Set([
    'nfs', 'nfs4', 'cifs', 'smb3', 'smbfs', 'sshfs', 'fuse.sshfs', '9p', 'ceph', 'fuse.ceph',
    'glusterfs', 'fuse.glusterfs', 'fuse.rclone', 'fuse.s3fs', 's3fs', 'davfs', 'fuse.davfs',
    'afs', 'lustre', 'gpfs', 'beegfs', 'fuse.juicefs', 'fuse.gcsfuse', 'fuse.mountpoint-s3', 'fuse.goofys'
]);

/** Parse /proc/self/mounts into [{ source, mount, type }]. */
function parseMountEntries(text) {
    const decode = (s) => s.replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
    const entries = [];
    for (const line of String(text || '').split('\n')) {
        const parts = line.split(' ');
        if (parts.length < 3) continue;
        entries.push({ source: decode(parts[0]), mount: decode(parts[1]), type: parts[2] });
    }
    return entries;
}

/**
 * Mounts worth showing in a disk panel, split into local and network.
 */
function selectMounts(entries, { includeNetworkMounts = false } = {}) {
    const local = [];
    const network = [];
    const seen = new Set();
    for (const e of entries) {
        if (seen.has(e.mount)) continue;
        seen.add(e.mount);
        if (IGNORED_FS_TYPES.has(e.type)) continue;
        if (e.type.startsWith('cgroup') || e.mount.startsWith('/snap/') || e.mount.startsWith('/proc/') || e.mount.startsWith('/sys/')) continue;
        if (NETWORK_FS_TYPES.has(e.type)) {
            if (includeNetworkMounts) network.push(e);
            continue;
        }
        local.push(e);
    }
    return { local, network };
}

/**
 * Convert an fs.statfs() result to the same row shape as parseDfPosix().
 * usagePercent is computed like df: used / (used + available), rounded up.
 */
function statfsToRow(entry, st) {
    const bsize = Number(st.bsize);
    const totalKB = (Number(st.blocks) * bsize) / 1024;
    const usedKB = ((Number(st.blocks) - Number(st.bfree)) * bsize) / 1024;
    const availKB = (Number(st.bavail) * bsize) / 1024;
    const denominator = usedKB + availKB;
    return {
        source: entry.source,
        mount: entry.mount,
        totalKB,
        usedKB,
        availKB,
        usagePercent: denominator > 0 ? Math.ceil((usedKB * 100) / denominator) : 0
    };
}

/** Rows from statfs/df -> disk list (drops empty filesystems and duplicates). */
function rowsToDisks(rows) {
    return dedupe(rows.filter((r) => r.totalKB > 0)).map(toDisk);
}

function toDisk(row) {
    return {
        mount: row.mount,
        total: kbToGB(row.totalKB),
        used: kbToGB(row.usedKB),
        available: kbToGB(row.availKB),
        usagePercent: row.usagePercent
    };
}

// The same storage can appear at several paths: bind mounts, the container
// root seen twice, or a Docker bind mount next to an overlay root that lives
// on the same host disk (different source names). Rows with the same total
// size whose used space differs by under 0.1% of it are the same storage
// (two reads a moment apart can see a few writes in between); keep the
// shortest path.
function dedupe(rows) {
    const kept = [];
    for (const row of rows) {
        const tolerance = Math.max(1024, row.totalKB * 0.001);
        const idx = kept.findIndex((k) => k.totalKB === row.totalKB && Math.abs(k.usedKB - row.usedKB) <= tolerance);
        if (idx === -1) kept.push(row);
        else if (row.mount.length < kept[idx].mount.length) kept[idx] = row;
    }
    return kept;
}

function linuxDisks(dfStdout, mountsText) {
    const fsTypes = parseProcMounts(mountsText);
    const rows = parseDfPosix(dfStdout).filter((row) => {
        if (row.totalKB === 0) return false;
        const type = fsTypes.get(row.mount);
        if (type && IGNORED_FS_TYPES.has(type)) return false;
        if (!type && IGNORED_FS_TYPES.has(row.source)) return false; // busybox, no mounts table
        if (row.mount.startsWith('/snap/')) return false;
        return true;
    });
    return dedupe(rows).map(toDisk);
}

function macDisks(dfStdout) {
    const rows = parseDfPosix(dfStdout).filter((row) => {
        if (row.totalKB === 0) return false;
        if (row.source === 'devfs' || row.source.startsWith('map ')) return false;
        // APFS system volumes share space with "/" and the Data volume, and
        // macOS mounts internal asset and simulator images under /System and
        // /Library/Developer. None of them are disks a user manages.
        if (row.mount.startsWith('/System/') && row.mount !== '/System/Volumes/Data') return false;
        if (row.mount.startsWith('/Library/Developer/CoreSimulator/')) return false;
        if (row.mount.startsWith('/private/var/vm')) return false;
        return true;
    });
    return dedupe(rows).map(toDisk);
}

/**
 * Parse /proc/meminfo into megabytes. Uses MemAvailable (Linux 3.14+), which
 * counts reclaimable page cache as available; older kernels get an estimate.
 */
function parseMeminfo(text) {
    const kb = {};
    for (const line of String(text || '').split('\n')) {
        const m = line.match(/^(\w+):\s+(\d+)/);
        if (m) kb[m[1]] = Number(m[2]);
    }
    if (!kb.MemTotal) return null;
    const availableKB = kb.MemAvailable !== undefined
        ? kb.MemAvailable
        : (kb.MemFree || 0) + (kb.Buffers || 0) + (kb.Cached || 0) + (kb.SReclaimable || 0);
    const total = Math.round(kb.MemTotal / 1024);
    const free = Math.round((kb.MemFree || 0) / 1024);
    const available = Math.min(total, Math.round(availableKB / 1024));
    return { total, free, available, used: total - available };
}

/**
 * Sum received/transmitted bytes from /proc/net/dev, skipping loopback and
 * virtual interfaces that would double-count traffic.
 */
function parseProcNetDev(text, exclude = DEFAULT_NETWORK_EXCLUDE) {
    let rx = 0;
    let tx = 0;
    const interfaces = [];
    for (const line of String(text || '').split('\n')) {
        const colon = line.indexOf(':');
        if (colon === -1) continue;
        const name = line.slice(0, colon).trim();
        if (!name || name.includes('|') || exclude.test(name)) continue;
        const fields = line.slice(colon + 1).trim().split(/\s+/).map(Number);
        if (fields.length < 9 || !Number.isFinite(fields[0]) || !Number.isFinite(fields[8])) continue;
        rx += fields[0];
        tx += fields[8];
        interfaces.push(name);
    }
    return { rx, tx, interfaces };
}

function parseOsRelease(text) {
    const info = {};
    for (const line of String(text || '').split('\n')) {
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        info[line.slice(0, eq).trim()] = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    }
    if (info.PRETTY_NAME) info.raw = info.PRETTY_NAME;
    return info;
}

/**
 * Parse macOS `vm_stat` into available bytes: free + inactive + speculative
 * pages, the memory the OS can hand to applications without swapping.
 */
function parseVmStat(text) {
    const str = String(text || '');
    const sizeMatch = str.match(/page size of (\d+) bytes/);
    const pageSize = sizeMatch ? Number(sizeMatch[1]) : 4096;
    const pages = (label) => {
        const m = str.match(new RegExp(`${label}:\\s+(\\d+)`));
        return m ? Number(m[1]) : 0;
    };
    const free = pages('Pages free');
    const inactive = pages('Pages inactive');
    const speculative = pages('Pages speculative');
    if (!free && !inactive) return null;
    return {
        freeBytes: free * pageSize,
        availableBytes: (free + inactive + speculative) * pageSize
    };
}

/**
 * Parse the JSON from PowerShell `Get-CimInstance Win32_LogicalDisk | ConvertTo-Json`.
 * PowerShell emits a bare object when there is one disk and an array otherwise.
 */
function parseWindowsDisks(jsonText) {
    let data;
    try {
        data = JSON.parse(String(jsonText || '').trim() || 'null');
    } catch (_) {
        return [];
    }
    const list = Array.isArray(data) ? data : data ? [data] : [];
    return list
        .map((d) => {
            const size = Number(d.Size);
            const free = Number(d.FreeSpace);
            if (!d.DeviceID || !Number.isFinite(size) || size <= 0 || !Number.isFinite(free)) return null;
            return windowsDisk(d.DeviceID, size, free);
        })
        .filter(Boolean);
}

/**
 * Parse legacy `wmic logicaldisk get caption,freespace,size` output, kept as a
 * fallback for older Windows where PowerShell is unavailable.
 */
function parseWmicDisks(stdout) {
    return String(stdout || '').trim().split(/\r?\n/).slice(1)
        .map((line) => line.trim().split(/\s+/))
        .filter((parts) => parts.length >= 3)
        .map(([caption, free, size]) => {
            const s = Number(size);
            const f = Number(free);
            if (!Number.isFinite(s) || s <= 0 || !Number.isFinite(f)) return null;
            return windowsDisk(caption, s, f);
        })
        .filter(Boolean);
}

function windowsDisk(drive, sizeBytes, freeBytes) {
    const gb = (b) => round2(b / 1024 / 1024 / 1024);
    return {
        mount: drive,
        drive,
        total: gb(sizeBytes),
        used: gb(sizeBytes - freeBytes),
        available: gb(freeBytes),
        free: gb(freeBytes),
        usagePercent: Math.round(((sizeBytes - freeBytes) / sizeBytes) * 100)
    };
}

/** Parse Windows `netstat -e` interface statistics. */
function parseNetstatE(stdout) {
    const line = String(stdout || '').split(/\r?\n/).find((l) => /^\s*Bytes\s/.test(l));
    if (!line) return null;
    const parts = line.trim().split(/\s+/);
    const rx = Number(parts[1]);
    const tx = Number(parts[2]);
    if (!Number.isFinite(rx) || !Number.isFinite(tx)) return null;
    return { rx, tx };
}

module.exports = {
    DEFAULT_NETWORK_EXCLUDE,
    IGNORED_FS_TYPES,
    NETWORK_FS_TYPES,
    parseMountEntries,
    selectMounts,
    statfsToRow,
    rowsToDisks,
    parseDfPosix,
    parseProcMounts,
    linuxDisks,
    macDisks,
    parseMeminfo,
    parseProcNetDev,
    parseOsRelease,
    parseVmStat,
    parseWindowsDisks,
    parseWmicDisks,
    parseNetstatE
};
