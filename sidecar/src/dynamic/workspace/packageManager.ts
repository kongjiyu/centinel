import fs from 'node:fs';import path from 'node:path';import {execFileSync} from 'node:child_process';import {createHash} from 'node:crypto';
/** Run only an already installed CLI. Windows Corepack shims delegate to a downloader. */
export function installedPackageManager(program:'pnpm'|'yarn'|'npm', folder?: string):string {
 const configured=process.env[program==='pnpm'?'CENTINEL_PNPM_BIN':program==='yarn'?'CENTINEL_YARN_BIN':'CENTINEL_NPM_BIN'];const candidates:string[]=[];
 if(configured)candidates.push(configured);
 if(program==='pnpm'&&process.env.npm_execpath&&/pnpm\.(c|m)?js$/.test(process.env.npm_execpath))candidates.push(process.env.npm_execpath);
 if(process.platform==='win32'){
  const bins=[path.dirname(process.execPath),...(process.env.PATH??'').split(path.delimiter)].filter(dir=>path.isAbsolute(dir));
  const entry=program==='npm'?'npm/bin/npm-cli.js':program==='pnpm'?'pnpm/bin/pnpm.cjs':'yarn/bin/yarn.js';
  for(const directory of bins)candidates.push(path.join(directory,program+'.exe'),path.join(directory,'node_modules',entry));
 }
 else try{candidates.push(...execFileSync('/usr/bin/which',['-a',program],{timeout:2000,env:{PATH:process.env.PATH},stdio:['ignore','pipe','ignore']}).toString().trim().split('\n'));}catch{}
 for(const candidate of [...new Set(candidates)]){try{const file=fs.realpathSync(candidate);if(!path.isAbsolute(file)||!fs.statSync(file).isFile())continue;const fd=fs.openSync(file,'r');let text:string;try{const buffer=Buffer.alloc(4096);text=buffer.subarray(0,fs.readSync(fd,buffer,0,4096,0)).toString();}finally{fs.closeSync(fd);}if(/corepack/i.test(text)||/[/\\]corepack[/\\]/i.test(file))continue;if(process.platform==='win32'&&!/\.(exe|[cm]?js)$/i.test(file))continue;return file;}catch{}}
 if(program==='yarn'&&folder&&process.platform==='win32'){
  const cached=cachedWindowsYarnClassic(folder);
  if(cached)return cached;
 }
 throw new Error('Install the required package manager manually or configure CENTINEL_PNPM_BIN / CENTINEL_YARN_BIN / CENTINEL_NPM_BIN.');
}

function cachedWindowsYarnClassic(folder: string): string | undefined {
  const cache = process.env.COREPACK_HOME ?? (process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'node', 'corepack'));
  if (!cache || !path.isAbsolute(cache)) return;
  try {
    const manifestPath = path.join(folder, 'package.json');
    if (fs.statSync(manifestPath).size > 1024 * 1024) return;
    const { packageManager } = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const version = typeof packageManager === 'string' && /^yarn@(1\.\d+\.\d+)(?:\+sha(?:224|256|384|512)\.[a-f\d]+)?$/i.exec(packageManager)?.[1];
    if (!version) return;
    const installed = fs.realpathSync(path.join(cache, 'v1', 'yarn', version));
    const cacheRoot = fs.realpathSync(cache);
    if (!installed.startsWith(cacheRoot + path.sep)) return;
    const marker = JSON.parse(fs.readFileSync(path.join(installed, '.corepack'), 'utf8'));
    if (marker.locator?.name !== 'yarn' || marker.locator?.reference?.split('+')[0] !== version
      || packageManager.includes('+') && marker.hash !== packageManager.split('+')[1]) return;
    const entry = fs.realpathSync(path.join(installed, 'bin', 'yarn.js'));
    if (entry.startsWith(installed + path.sep) && fs.statSync(entry).isFile()) return entry;
  } catch { /* Yarn is not installed in the local cache. */ }
}

export function packageManagerCommand(executable: string, args: string[], nativeRuntime = process.execPath) {
  const runtimeBinDirectory = path.dirname(nativeRuntime);
  if (process.platform === 'win32' && /\.[cm]?js$/i.test(executable)) {
    return { executable: nativeRuntime, args: [executable, ...args], runtimeBinDirectory };
  }
  return { executable, args, runtimeBinDirectory };
}

/**
 * Yarn 2+ ("Berry") pinned by the project's `packageManager` field. Yarn Classic refuses to run in
 * these projects, so the install step fetches this exact release through Corepack (which checks the
 * pinned hash on download) into the private app home, and the start step runs that cached file.
 */
export type BerryYarnSpec = { version: string; hash?: string; spec: string };
const BERRY_SPEC = /^yarn@((?:[2-9]|[1-9]\d+)\.\d+\.\d+(?:-[\w.]+)?)(?:\+(sha(?:1|224|256|384|512)\.[a-f\d]+))?$/i;

export function berryYarnSpec(folder: string): BerryYarnSpec | undefined {
  try {
    const manifestPath = path.join(folder, 'package.json');
    if (fs.statSync(manifestPath).size > 1024 * 1024) return;
    const { packageManager } = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (typeof packageManager !== 'string') return;
    const match = BERRY_SPEC.exec(packageManager.trim());
    if (!match) return;
    return { version: match[1], hash: match[2], spec: `yarn@${match[1]}${match[2] ? `+${match[2]}` : ''}` };
  } catch { return; }
}

/** Corepack's cache inside the private app home (set as COREPACK_HOME for bounded processes). */
export const corepackHome = (home: string) => path.join(home, 'corepack');

/** The Corepack CLI file, run with Centinel's own Node. Corepack ships with Node up to v24. */
export function corepackCli(): string {
  const candidates: string[] = [];
  if (process.env.CENTINEL_COREPACK_BIN) candidates.push(process.env.CENTINEL_COREPACK_BIN);
  const prefix = path.dirname(path.dirname(process.execPath));
  candidates.push(path.join(prefix, 'lib', 'node_modules', 'corepack', 'dist', 'corepack.js'), path.join(path.dirname(process.execPath), 'node_modules', 'corepack', 'dist', 'corepack.js'));
  if (process.platform !== 'win32') {
    try { candidates.push(...execFileSync('/usr/bin/which', ['-a', 'corepack'], { timeout: 2000, env: { PATH: process.env.PATH }, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split('\n')); } catch { /* not on PATH */ }
  }
  for (const candidate of [...new Set(candidates)]) {
    try {
      const file = fs.realpathSync(candidate);
      if (path.isAbsolute(file) && /[/\\]corepack[/\\]dist[/\\]corepack\.c?js$/i.test(file) && fs.statSync(file).isFile()) return file;
    } catch { /* try the next one */ }
  }
  throw new Error(`This project needs Yarn 2 or later, which Centinel installs through Corepack, but Corepack was not found. Install Corepack (npm install -g corepack) or configure CENTINEL_COREPACK_BIN.`);
}

/** The cached Yarn release for `spec`, verified against Corepack's marker; undefined when absent. */
export function cachedBerryYarn(home: string, spec: BerryYarnSpec): string | undefined {
  try {
    const root = fs.realpathSync(corepackHome(home));
    const installed = fs.realpathSync(path.join(root, 'v1', 'yarn', spec.version));
    if (!installed.startsWith(root + path.sep)) return;
    const marker = JSON.parse(fs.readFileSync(path.join(installed, '.corepack'), 'utf8'));
    if (marker.locator?.name !== 'yarn' || String(marker.locator?.reference ?? '').split('+')[0] !== spec.version) return;
    if (spec.hash && marker.hash !== spec.hash) return;
    const entry = fs.realpathSync(path.join(installed, 'yarn.js'));
    if (!entry.startsWith(installed + path.sep) || !fs.statSync(entry).isFile()) return;
    if (spec.hash) {
      const [algorithm, expected] = spec.hash.split('.');
      if (createHash(algorithm).update(fs.readFileSync(entry)).digest('hex') !== expected.toLowerCase()) return;
    }
    return entry;
  } catch { return; }
}
