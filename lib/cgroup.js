'use strict';

/**
 * Container (cgroup) limits and usage for Linux, cgroup v1 and v2.
 *
 * Inside Docker or Kubernetes, /proc/meminfo and os.cpus() describe the host,
 * not the container. The real budget is in the cgroup: memory.max (v2) or
 * memory.limit_in_bytes (v1), and cpu.max (v2) or cpu.cfs_quota_us (v1).
 *
 * Paths are resolved from /proc/self/cgroup and /proc/self/mountinfo, so this
 * works with and without cgroup namespaces, on hybrid v1/v2 hosts, and for
 * systemd services with MemoryMax=. `root` lets tests point at a fake tree.
 */

const fs = require('fs').promises;
const path = require('path');

// cgroup v1 reports "no limit" as a page-aligned value near 2^63.
const UNLIMITED_THRESHOLD = 2 ** 60;

async function readText(file) {
    try {
        return await fs.readFile(file, 'utf8');
    } catch (_) {
        return null;
    }
}

async function readNumber(file) {
    const text = await readText(file);
    if (text === null) return null;
    const value = text.trim();
    if (value === 'max') return Infinity;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

function parseKeyValues(text) {
    const out = {};
    for (const line of String(text || '').split('\n')) {
        const [key, value] = line.trim().split(/\s+/);
        if (key && value !== undefined && Number.isFinite(Number(value))) out[key] = Number(value);
    }
    return out;
}

/** Parse /proc/self/cgroup into { v2Path, v1: { controller: path } }. */
function parseProcCgroup(text) {
    const result = { v2Path: null, v1: {} };
    for (const line of String(text || '').split('\n')) {
        const first = line.indexOf(':');
        const second = line.indexOf(':', first + 1);
        if (first === -1 || second === -1) continue;
        const hierarchyId = line.slice(0, first);
        const controllers = line.slice(first + 1, second);
        const cgPath = line.slice(second + 1).trim();
        if (hierarchyId === '0' && controllers === '') {
            result.v2Path = cgPath;
        } else {
            for (const c of controllers.split(',')) if (c) result.v1[c] = cgPath;
        }
    }
    return result;
}

/** Parse /proc/self/mountinfo into a list of cgroup mounts. */
function parseMountinfo(text) {
    const mounts = [];
    for (const line of String(text || '').split('\n')) {
        const sep = line.indexOf(' - ');
        if (sep === -1) continue;
        const left = line.slice(0, sep).split(' ');
        const right = line.slice(sep + 3).split(' ');
        const fsType = right[0];
        if (fsType !== 'cgroup' && fsType !== 'cgroup2') continue;
        const superOptions = (right[2] || '').split(',');
        mounts.push({
            root: left[3],
            mountPoint: left[4],
            version: fsType === 'cgroup2' ? 2 : 1,
            controllers: fsType === 'cgroup' ? superOptions : []
        });
    }
    return mounts;
}

// The directory for a cgroup path under a mount, allowing for the mount
// exposing a sub-tree (root) of the hierarchy.
function resolveDir(rootDir, mount, cgPath) {
    let rel = cgPath;
    if (mount.root !== '/' && (cgPath === mount.root || cgPath.startsWith(`${mount.root}/`))) {
        rel = cgPath.slice(mount.root.length);
    }
    return path.resolve(path.join(rootDir, mount.mountPoint, rel || '/'));
}

async function exists(file) {
    try {
        await fs.access(file);
        return true;
    } catch (_) {
        return false;
    }
}

// From `dir` up to `stopDir` (inclusive), smallest of a per-level value.
async function minUpTree(dir, stopDir, readLevel) {
    const stop = path.resolve(stopDir);
    let best = Infinity;
    let current = path.resolve(dir);
    for (let i = 0; i < 64; i++) {
        // Never read above the cgroup mount point.
        if (current !== stop && !current.startsWith(`${stop}${path.sep}`)) break;
        const value = await readLevel(current);
        if (value !== null && value < best) best = value;
        if (current === stop) break;
        current = path.dirname(current);
    }
    return best;
}

/**
 * Locate this process's cgroup directories.
 * Returns null when cgroups are not available (not Linux, or no access).
 */
async function locate({ root = '/' } = {}) {
    const [procCgroup, mountinfo] = await Promise.all([
        readText(path.join(root, 'proc/self/cgroup')),
        readText(path.join(root, 'proc/self/mountinfo'))
    ]);
    if (!procCgroup || !mountinfo) return null;

    const cg = parseProcCgroup(procCgroup);
    const mounts = parseMountinfo(mountinfo);

    // Prefer v2 when its memory controller is usable (pure v2 hosts, modern
    // Docker and Kubernetes). Hybrid hosts mount v2 without controllers.
    const v2Mount = mounts.find((m) => m.version === 2);
    if (v2Mount && cg.v2Path !== null) {
        const dir = resolveDir(root, v2Mount, cg.v2Path);
        if (await exists(path.join(dir, 'memory.current'))) {
            return { version: 2, memoryDir: dir, cpuDir: dir, memoryStop: path.join(root, v2Mount.mountPoint), cpuStop: path.join(root, v2Mount.mountPoint) };
        }
    }

    const v1For = (controller) => {
        const mount = mounts.find((m) => m.version === 1 && m.controllers.includes(controller));
        const cgPath = cg.v1[controller];
        if (!mount || cgPath === undefined) return null;
        return { dir: resolveDir(root, mount, cgPath), stop: path.join(root, mount.mountPoint) };
    };
    const memory = v1For('memory');
    const cpu = v1For('cpu');
    const cpuacct = v1For('cpuacct');
    if (!memory && !cpu) return null;
    return {
        version: 1,
        memoryDir: memory && memory.dir,
        memoryStop: memory && memory.stop,
        cpuDir: cpu && cpu.dir,
        cpuStop: cpu && cpu.stop,
        cpuacctDir: cpuacct && cpuacct.dir
    };
}

async function readMemory(loc) {
    if (!loc || !loc.memoryDir) return null;
    if (loc.version === 2) {
        const limit = await minUpTree(loc.memoryDir, loc.memoryStop, (d) => readNumber(path.join(d, 'memory.max')));
        const usage = await readNumber(path.join(loc.memoryDir, 'memory.current'));
        if (usage === null) return null;
        const stat = parseKeyValues(await readText(path.join(loc.memoryDir, 'memory.stat')));
        const events = parseKeyValues(await readText(path.join(loc.memoryDir, 'memory.events')));
        return finishMemory(limit, usage, stat.inactive_file || 0, events.oom_kill);
    }
    const usage = await readNumber(path.join(loc.memoryDir, 'memory.usage_in_bytes'));
    if (usage === null) return null;
    const stat = parseKeyValues(await readText(path.join(loc.memoryDir, 'memory.stat')));
    let limit = await readNumber(path.join(loc.memoryDir, 'memory.limit_in_bytes'));
    // hierarchical_memory_limit already accounts for ancestors.
    if (stat.hierarchical_memory_limit !== undefined) limit = Math.min(limit ?? Infinity, stat.hierarchical_memory_limit);
    const oom = parseKeyValues(await readText(path.join(loc.memoryDir, 'memory.oom_control')));
    const inactive = stat.total_inactive_file !== undefined ? stat.total_inactive_file : (stat.inactive_file || 0);
    return finishMemory(limit, usage, inactive, oom.oom_kill);
}

function finishMemory(limit, usage, inactiveFile, oomKills) {
    const hasLimit = limit !== null && Number.isFinite(limit) && limit < UNLIMITED_THRESHOLD;
    // Working set: what `docker stats` and `kubectl top` report, and what the
    // OOM killer acts on. Inactive file cache can be reclaimed.
    const workingSet = Math.max(0, usage - Math.min(inactiveFile, usage));
    return {
        limitBytes: hasLimit ? limit : null,
        usageBytes: usage,
        workingSetBytes: workingSet,
        oomKills: Number.isFinite(oomKills) ? oomKills : null
    };
}

async function readCpuLimit(loc) {
    if (!loc || !loc.cpuDir) return null;
    if (loc.version === 2) {
        const cores = await minUpTree(loc.cpuDir, loc.cpuStop, async (d) => {
            const text = await readText(path.join(d, 'cpu.max'));
            if (!text) return null;
            const [quota, period] = text.trim().split(/\s+/);
            if (quota === 'max') return null;
            const q = Number(quota);
            const p = Number(period);
            return q > 0 && p > 0 ? q / p : null;
        });
        return Number.isFinite(cores) ? cores : null;
    }
    const cores = await minUpTree(loc.cpuDir, loc.cpuStop, async (d) => {
        const quota = await readNumber(path.join(d, 'cpu.cfs_quota_us'));
        const period = await readNumber(path.join(d, 'cpu.cfs_period_us'));
        return quota > 0 && period > 0 ? quota / period : null;
    });
    return Number.isFinite(cores) ? cores : null;
}

/** Total CPU time used by the cgroup, in microseconds. */
async function readCpuUsageMicros(loc) {
    if (!loc) return null;
    if (loc.version === 2) {
        const stat = parseKeyValues(await readText(path.join(loc.cpuDir, 'cpu.stat')));
        return Number.isFinite(stat.usage_usec) ? stat.usage_usec : null;
    }
    if (!loc.cpuacctDir) return null;
    const ns = await readNumber(path.join(loc.cpuacctDir, 'cpuacct.usage'));
    return ns === null ? null : ns / 1000;
}

module.exports = {
    UNLIMITED_THRESHOLD,
    parseProcCgroup,
    parseMountinfo,
    locate,
    readMemory,
    readCpuLimit,
    readCpuUsageMicros
};
