import { acquireProcessLease, releaseUnstartedLease, PROCESS_GUARDIAN } from './processLease.js';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { spawnWindowsJob, WINDOWS_RUNTIME_VARIABLE, windowsRuntimeEnvironment } from './windowsJob.js';
import { redactOutput } from './redaction.js';
export type ProcessResult = {
    outcome: 'passed' | 'failed' | 'cancelled' | 'timeout' | 'output_limit' | 'runner_error';
    exitCode: number | null;
    signal: string | null;
    output: string;
    truncated: boolean;
    durationMs: number;
};
/** Executes an already authorized argv. No shell, inherited app credentials or installation. */
export async function runBoundedProcess(input: {
    executable: string;
    args: string[];
    cwd: string;
    home: string;
    runtimeBinDirectory?: string;
    variables?: Record<string, string>;
    timeoutMs: number;
    maxOutputBytes?: number;
    signal?: AbortSignal;
    onOutput?(redacted: string): void;
    /** Only the autonomous dependency install sets this; every other command stays offline. */
    allowNetwork?: boolean;
}): Promise<ProcessResult> {
    const windows = process.platform === 'win32';
    const start = performance.now();
    const maximum = input.maxOutputBytes ?? 256000;
    if (!path.isAbsolute(input.cwd) || !path.isAbsolute(input.home) || !Number.isInteger(input.timeoutMs) || input.timeoutMs < 10 || input.timeoutMs > 300000 || maximum < 1 || maximum > 1000000)
        throw new Error('Bounded process configuration required.');
    const variables = input.variables ?? {};
    const forbidden = /^(PATH|HOME|SHELL|NODE_OPTIONS|BASH_ENV|ENV|LD_.*|DYLD_.*|NPM_CONFIG_.*|npm_config_.*|COREPACK_.*|GIT_.*)$/;
    if (Object.keys(variables).some(name => !/^[A-Z][A-Z0-9_]{0,63}$/.test(name) || forbidden.test(name) || (windows && WINDOWS_RUNTIME_VARIABLE.test(name))))
        throw new Error('Reserved process environment names are not permitted.');
    fs.mkdirSync(input.home, { recursive: true, mode: 0o700 });
    if (input.signal?.aborted)
        return { outcome: 'cancelled', exitCode: null, signal: null, output: '', truncated: false, durationMs: 0 };
    const lease = acquireProcessLease(input.cwd);
    if (!lease)
        return { outcome: 'runner_error', exitCode: null, signal: null, output: 'Another repository command is active in this local workspace. Wait for termination or inspect a leftover execution lease before reuse.', truncated: false, durationMs: 0 };
    return new Promise(resolve => {
        let reason: ProcessResult['outcome'] | undefined;
        let total = 0;
        const chunks: Buffer[] = [];
        let ended = false;
        let outputTruncated = false;
        const launch = () => (windows ? spawnWindowsJob : spawn)(input.executable, input.args, { cwd: input.cwd, detached: process.platform !== 'win32', shell: false, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: [input.runtimeBinDirectory, process.env.PATH].filter(Boolean).join(path.delimiter), HOME: input.home, TMPDIR: process.env.TMPDIR, LANG: process.env.LANG ?? 'en_US.UTF-8', CI: '1', COREPACK_HOME: path.join(input.home, 'corepack'), COREPACK_ENABLE_NETWORK: input.allowNetwork ? '1' : '0', YARN_ENABLE_TELEMETRY: '0', COREPACK_ENABLE_AUTO_PIN: '0', COREPACK_ENABLE_PROJECT_SPEC: '0', npm_config_manage_package_manager_versions: 'false', ...(input.allowNetwork ? {} : { npm_config_offline: 'true' }), ...variables, ...(windows ? windowsRuntimeEnvironment(input.home) : {}) } });
        let child: ReturnType<typeof launch>;
        try {
            child = launch();
        }
        catch {
            releaseUnstartedLease(lease);
            resolve({ outcome: 'runner_error', exitCode: null, signal: null, output: 'Repository command could not be launched.', truncated: false, durationMs: Math.round(performance.now() - start) });
            return;
        }
        // The guardian alone releases the workspace lock after the whole group ends.
        const guardian = !windows && child.pid ? spawn(process.execPath, ['-e', PROCESS_GUARDIAN, JSON.stringify({ groupPid: child.pid, timeoutMs: input.timeoutMs, ...lease })], { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: { PATH: process.env.PATH } }) : null;
        let leaseReleased = false;
        let guardianEnded = false;
        let acknowledgement: () => void = () => { };
        guardian?.on('message', message => { if (message && typeof message === 'object' && 'released' in message && message.released === lease.nonce) {
            leaseReleased = true;
            acknowledgement();
        } });
        guardian?.on('exit', () => { guardianEnded = true; acknowledgement(); });
        guardian?.unref();
        const kill = () => {
            if (windows) { child.stdin?.end(); child.kill(); return; }
            try {
            if (process.platform !== 'win32' && child.pid)
                process.kill(-child.pid, 'SIGTERM');
            else
                child.kill('SIGTERM');
        }
        catch { } const force = setTimeout(() => { try {
            if (process.platform !== 'win32' && child.pid)
                process.kill(-child.pid, 'SIGKILL');
            else
                child.kill('SIGKILL');
        }
        catch { } }, 500); force.unref(); };
        const abort = () => { reason = 'cancelled'; kill(); };
        input.signal?.addEventListener('abort', abort, { once: true });
        const timer = setTimeout(() => { reason = 'timeout'; kill(); }, input.timeoutMs);
        timer.unref();
        let lastOutput = 0;
        const collect = (chunk: Buffer) => { const room = maximum - total; if (room > 0) {
            chunks.push(chunk.subarray(0, room));
            total += Math.min(chunk.length, room);
        } if (input.onOutput && performance.now() - lastOutput > 100) {
            lastOutput = performance.now();
            try {
                input.onOutput(redactOutput(Buffer.concat(chunks).toString('utf8'), Object.values(variables), true));
            }
            catch {
                reason = 'runner_error';
                kill();
            }
        } if (chunk.length > room) {
            outputTruncated = true;
            if (!reason) {
                reason = 'output_limit';
                kill();
            }
        } };
        child.stdout?.on('data', collect);
        child.stderr?.on('data', collect);
        const finish = async (exitCode: number | null, signal: string | null) => {
            if (ended)
                return;
            ended = true;
            clearTimeout(timer);
            input.signal?.removeEventListener('abort', abort);
            if (windows || !child.pid) {
                releaseUnstartedLease(lease);
                leaseReleased = true;
            }
            else if (guardian && !leaseReleased && !guardianEnded) {
                await new Promise<void>(done => { const timeout = setTimeout(done, 3000); acknowledgement = () => { clearTimeout(timeout); done(); }; try {
                    if (guardian.connected)
                        guardian.send({ stop: lease.nonce }, error => { if (error)
                            acknowledgement(); });
                    else
                        acknowledgement();
                }
                catch {
                    acknowledgement();
                } if (leaseReleased || guardianEnded)
                    acknowledgement(); });
            }
            if (!leaseReleased)
                reason = 'runner_error';
            if (guardian?.connected)
                guardian.disconnect();
            const truncated = outputTruncated;
            resolve({ outcome: reason ?? (exitCode === 0 ? 'passed' : 'failed'), exitCode, signal, output: redactOutput(Buffer.concat(chunks).toString('utf8'), Object.values(variables), truncated) + (leaseReleased ? '' : '\nWorkspace execution lease could not be released safely; inspect stopped processes before reuse.'), truncated, durationMs: Math.round(performance.now() - start) });
        };
        guardian?.on('error', () => { if (!ended) {
            reason = 'runner_error';
            kill();
        } });
        child.on('error', () => { reason = 'runner_error'; finish(null, null); });
        child.on('close', finish);
        if (input.signal?.aborted)
            abort();
    });
}
