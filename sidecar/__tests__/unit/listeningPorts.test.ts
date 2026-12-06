import { describe, expect, it } from 'vitest';
import { appPortOrigins, listeningPortsOfGroup, parseLsofListeningPorts } from '../../src/dynamic/workspace/listeningPorts.js';

describe('ports of the app Centinel started', () => {
  it('reads listening ports from lsof field output, keeping only unprivileged ports', () => {
    expect(parseLsofListeningPorts('p4123\nf23\nn*:3101\np4124\nf18\nn127.0.0.1:3001\nn[::1]:3001\nn*:80\n')).toEqual([3001, 3101]);
    expect(parseLsofListeningPorts('')).toEqual([]);
  });
  it('caps the extra ports so the environment stays within its origin limit', () => {
    expect(parseLsofListeningPorts([3001, 3002, 3003, 3004, 3005, 3006].map(port => `n*:${port}`).join('\n'))).toHaveLength(4);
  });
  it('turns the other ports into localhost origins and leaves out the app\'s own port', () => {
    expect(appPortOrigins([3001, 3101], 3001)).toEqual(['http://localhost:3101', 'http://127.0.0.1:3101']);
  });
  it('asks lsof only about the started process group, without a shell', async () => {
    const calls: unknown[][] = [];
    const run = ((file: string, args: string[], _options: unknown, callback: (error: Error | null, stdout: string) => void) => { calls.push([file, args]); callback(null, 'n*:3101\n'); }) as never;
    expect(await listeningPortsOfGroup(4123, { platform: 'darwin', run })).toEqual([3101]);
    expect(calls).toEqual([['lsof', ['-nP', '-a', '-g', '4123', '-iTCP', '-sTCP:LISTEN', '-Fn']]]);
  });
  it('returns nothing on Windows, for invalid groups and when lsof fails', async () => {
    const failing = ((_f: string, _a: string[], _o: unknown, callback: (error: Error | null, stdout: string) => void) => callback(new Error('missing'), '')) as never;
    expect(await listeningPortsOfGroup(4123, { platform: 'win32' })).toEqual([]);
    expect(await listeningPortsOfGroup(1, { platform: 'darwin', run: failing })).toEqual([]);
    expect(await listeningPortsOfGroup(4123, { platform: 'darwin', run: failing })).toEqual([]);
  });
});
