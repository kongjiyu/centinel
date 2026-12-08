import { execFile } from 'node:child_process';

/**
 * TCP ports an app that Centinel started is listening on (26 Nov 2026, user decision).
 * Apps such as the Cypress Real World App serve their API on a second local port. The test browser
 * may reach those ports as localhost origins, because the process group belongs to the app Centinel
 * launched itself. Ports of any other process are never added.
 *
 * Reads the process group with the fixed `lsof` program (no shell text). Returns [] when lsof is
 * unavailable, on Windows (no POSIX process groups) or on any error.
 */
// Environments allow at most 10 origins: the app's own plus two (localhost, 127.0.0.1) per extra port.
export const MAX_EXTRA_PORTS = 4;

export function parseLsofListeningPorts(output: string): number[] {
  const ports = new Set<number>();
  for (const line of output.split(/\r?\n/)) {
    if (!line.startsWith('n')) continue;
    const match = /:(\d{1,5})$/.exec(line.trim());
    if (!match) continue;
    const port = Number(match[1]);
    if (port >= 1024 && port <= 65535) ports.add(port);
  }
  return [...ports].sort((a, b) => a - b).slice(0, MAX_EXTRA_PORTS);
}

export function listeningPortsOfGroup(groupPid: number, options: { platform?: NodeJS.Platform; run?: typeof execFile } = {}): Promise<number[]> {
  const platform = options.platform ?? process.platform;
  if (platform === 'win32' || !Number.isInteger(groupPid) || groupPid <= 1) return Promise.resolve([]);
  const run = options.run ?? execFile;
  return new Promise(resolve => {
    run('lsof', ['-nP', '-a', '-g', String(groupPid), '-iTCP', '-sTCP:LISTEN', '-Fn'], { timeout: 3000, maxBuffer: 256 * 1024 }, (error, stdout) => {
      // lsof exits 1 when nothing matches; its output is still valid.
      const text = typeof stdout === 'string' ? stdout : String(stdout ?? '');
      resolve(error && !text ? [] : parseLsofListeningPorts(text));
    });
  });
}

/** localhost origins for the extra ports, excluding the app's own port. */
export function appPortOrigins(ports: readonly number[], ownPort: number): string[] {
  return ports.filter(port => port !== ownPort).flatMap(port => [`http://localhost:${port}`, `http://127.0.0.1:${port}`]);
}
