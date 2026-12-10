'use strict';

const { spawn } = require('child_process');

const IS_WINDOWS = process.platform === 'win32';
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

// Commands whose child process has not exited yet, keyed by command name.
// A command that hangs (for example `df` on a stale NFS mount) can sit in
// uninterruptible sleep and ignore SIGKILL. While it is still alive we never
// start another copy, so hung commands cannot pile up one per interval.
const running = new Map();

/**
 * Run a command without a shell, with a hard timeout.
 *
 * Always resolves (never rejects) with:
 *   { ok: boolean, stdout: string, stderr: string, code: number|null, error?: string }
 *
 * `ok` is false on timeout, spawn failure, or non-zero exit. `stdout` is still
 * returned on non-zero exit because tools such as `df` print usable rows and
 * exit 1 when a single mount point cannot be read.
 */
function runCommand(file, args = [], { timeoutMs = 2500, key = file } = {}) {
    if (running.has(key)) {
        return Promise.resolve({ ok: false, stdout: '', stderr: '', code: null, error: 'previous run still in progress' });
    }

    return new Promise((resolve) => {
        let settled = false;
        let stdout = '';
        let stderr = '';
        let child;

        const finish = (result) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ stdout, stderr, ...result });
        };

        try {
            child = spawn(file, args, {
                windowsHide: true,
                // Own process group on POSIX so a timeout kills the command and
                // anything it started, not just the first process.
                detached: !IS_WINDOWS,
                stdio: ['ignore', 'pipe', 'pipe'],
                env: { ...process.env, LC_ALL: 'C', LANG: 'C' }
            });
        } catch (err) {
            resolve({ ok: false, stdout: '', stderr: '', code: null, error: err.message });
            return;
        }

        running.set(key, child);

        const timer = setTimeout(() => {
            kill(child);
            // A process stuck in the kernel may never exit. Drop our handles to
            // it so it cannot keep the host application's event loop alive.
            try { child.stdout.destroy(); child.stderr.destroy(); child.unref(); } catch (_) { /* ignore */ }
            finish({ ok: false, code: null, error: `timed out after ${timeoutMs}ms` });
        }, timeoutMs);
        if (timer.unref) timer.unref();

        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
            if (stdout.length < MAX_OUTPUT_BYTES) stdout += chunk;
        });
        child.stderr.on('data', (chunk) => {
            if (stderr.length < MAX_OUTPUT_BYTES) stderr += chunk;
        });

        child.on('error', (err) => {
            running.delete(key);
            finish({ ok: false, code: null, error: err.message });
        });

        // 'exit' fires when the process ends even if a grandchild still holds
        // the pipes open, so the in-progress guard is released promptly.
        child.on('exit', () => {
            running.delete(key);
        });

        child.on('close', (code) => {
            running.delete(key);
            finish({ ok: code === 0, code });
        });
    });
}

function kill(child) {
    try {
        if (!IS_WINDOWS && child.pid) {
            process.kill(-child.pid, 'SIGKILL');
        } else {
            child.kill('SIGKILL');
        }
    } catch (_) {
        try { child.kill('SIGKILL'); } catch (__) { /* already gone */ }
    }
}

/**
 * Resolve `promise`, or `fallback` if it takes longer than `ms`.
 */
function withTimeout(promise, ms, fallback) {
    let timer;
    const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
        if (timer.unref) timer.unref();
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

module.exports = { runCommand, withTimeout, _running: running };
