import { tryFileSymlink } from '../fixtures/fileSymlink.js';
import {beforeEach,describe,expect,it} from 'vitest';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {inspectWorkspace,WorkspaceRegistry} from '../../src/dynamic/workspace/registry.js';
import {runBoundedProcess} from '../../src/dynamic/workspace/process.js';
import {redactOutput} from '../../src/dynamic/workspace/redaction.js';
function fixture(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'centinel-workspace-'));const workspace=path.join(root,'project');fs.mkdirSync(workspace);fs.writeFileSync(path.join(workspace,'package.json'),JSON.stringify({scripts:{setup:'node setup.cjs',cleanup:'node cleanup.cjs'},packageManager:'pnpm@10.33.0'}));fs.writeFileSync(path.join(workspace,'.env.example'),'TEST_PASSWORD=never_return_template_value\nexport API_TOKEN=hidden\n');return {root,workspace,registry:new WorkspaceRegistry(path.join(root,'registry')),clean(){fs.rmSync(root,{recursive:true,force:true});}};}
beforeEach(()=>{process.env.CENTINEL_TOKEN_ENCRYPTION_KEY='test-workspace-encryption';});
describe('Authorized workspace execution foundation',()=>{
 it('inspects prerequisite names without reading actual .env or returning template values',()=>{const test=fixture();try{fs.writeFileSync(path.join(test.workspace,'.env'),'PRIVATE_ACTUAL=must_not_read');const result=inspectWorkspace(test.workspace);expect(result.requiredVariables).toEqual(['API_TOKEN','TEST_PASSWORD']);expect(result.scriptNames).toEqual(['setup','cleanup']);expect(JSON.stringify(result)).not.toMatch(/never_return_template_value|hidden|must_not_read/);}finally{test.clean();}});
 it('requires explicit script authorization and refuses changed scripts/lockfiles',()=>{const test=fixture();try{const input={directory:test.workspace,packageManager:'pnpm' as const,runtimeBinDirectory:'',scripts:{setup:'setup'},allowScripts:true,expectedFingerprint:inspectWorkspace(test.workspace).fingerprint};expect(()=>test.registry.authorize('a','p','e',{...input,allowScripts:false})).toThrow();expect(()=>test.registry.authorize('a','p','e',{...input,expectedFingerprint:'stale-inspection'})).toThrow('changed after inspection');test.registry.authorize('a','p','e',input);expect(test.registry.verify('a','p','e','setup').script).toBe('setup');expect(test.registry.read('other','p','e')).toBeNull();expect(test.registry.read('a','other','e')).toBeNull();expect(test.registry.read('a','p','other')).toBeNull();fs.writeFileSync(path.join(test.workspace,'pnpm-lock.yaml'),'changed');expect(()=>test.registry.verify('a','p','e','setup')).toThrow('changed');}finally{test.clean();}});
 it('rejects escaping metadata symlinks',({skip})=>{const test=fixture();try{fs.writeFileSync(path.join(test.root,'private'),'PRIVATE_SECRET=x');fs.unlinkSync(path.join(test.workspace,'.env.example'));if(!tryFileSymlink(path.join(test.root,'private'),path.join(test.workspace,'.env.example')))skip('File symlinks are unavailable');expect(()=>inspectWorkspace(test.workspace)).toThrow('escapes');}finally{test.clean();}});
 it('rejects arbitrary script names',()=>{const test=fixture();try{expect(()=>test.registry.authorize('a','p','e',{directory:test.workspace,packageManager:'pnpm',scripts:{setup:'setup; echo unsafe'},allowScripts:true,expectedFingerprint:inspectWorkspace(test.workspace).fingerprint})).toThrow('present');}finally{test.clean();}});
 it('uses argv without a shell and excludes inherited app credentials',async()=>{
  const test=fixture();
  try {
   process.env.CENTINEL_SECRET_SENTINEL='parent-only';
   const value='literal; $(echo unsafe)';
   const result=await runBoundedProcess({
    executable:process.execPath,
    args:['-e','console.log(process.argv[1]);console.log(Boolean(process.env.CENTINEL_SECRET_SENTINEL))',value],
    cwd:test.workspace,
    home:path.join(test.root,'home'),
    timeoutMs:10_000,
   });
   expect(result.outcome).toBe('passed');
   expect(result.output).toContain(value);
   expect(result.output).toContain('false');
   expect(result.output).not.toContain('parent-only');
  } finally {
   delete process.env.CENTINEL_SECRET_SENTINEL;
   test.clean();
  }
 },15_000);
 it('redacts values spanning output chunks and partial truncation boundaries',async()=>{const test=fixture();try{const result=await runBoundedProcess({executable:process.execPath,args:['-e','process.stdout.write("seed-");setTimeout(()=>process.stdout.write("secret-987"),20)'],cwd:test.workspace,home:path.join(test.root,'home'),variables:{QA_TOKEN:'seed-secret-987'},timeoutMs:3500});expect(result.output).toBe('[REDACTED]');expect(redactOutput('prefix seed-sec',['seed-secret-987'],true)).toBe('prefix [REDACTED]');}finally{test.clean();}});
 it('bounds excessive output, timeouts and explicit cancellation',async()=>{const test=fixture();try{const base={executable:process.execPath,cwd:test.workspace,home:path.join(test.root,'home'),timeoutMs:100};const over=await runBoundedProcess({...base,args:['-e','process.stdout.write("x".repeat(10000))'],timeoutMs:3500,maxOutputBytes:100});expect(over.outcome).toBe('output_limit');expect(over.output.length).toBeLessThanOrEqual(100);const timed=await runBoundedProcess({...base,args:['-e','setInterval(()=>{},1000)']});expect(timed.outcome).toBe('timeout');const controller=new AbortController();setTimeout(()=>controller.abort(),50);const cancelled=await runBoundedProcess({...base,args:['-e','setInterval(()=>{},1000)'],timeoutMs:3500,signal:controller.signal});expect(cancelled.outcome).toBe('cancelled');}finally{test.clean();}});
 it('terminates a spawned process group on timeout instead of leaving its child alive',async()=>{
  if(process.platform==='win32')return;const test=fixture();try{
   const pidFile=path.join(test.root,'child.pid');
   const code='const cp=require("node:child_process");const fs=require("node:fs");const child=cp.spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});fs.writeFileSync(process.argv[1],String(child.pid));setInterval(()=>{},1000);';
   const result=await runBoundedProcess({executable:process.execPath,args:['-e',code,pidFile],cwd:test.workspace,home:path.join(test.root,'home'),timeoutMs:1500});expect(result.outcome).toBe('timeout');
   const pid=Number(fs.readFileSync(pidFile,'utf8'));let alive=true;for(let i=0;i<20;i++){try{process.kill(pid,0);await new Promise(resolve=>setTimeout(resolve,50));}catch{alive=false;break;}}expect(alive).toBe(false);
  }finally{test.clean();}
 });
 it('distinguishes missing executables and failing commands and rejects environment injection',async()=>{
  const test=fixture();
  try {
   const base={cwd:test.workspace,home:path.join(test.root,'home'),timeoutMs:10_000};
   expect((await runBoundedProcess({...base,executable:path.join(test.root,'missing.exe'),args:[]})).outcome).toBe('runner_error');
   expect((await runBoundedProcess({...base,executable:process.execPath,args:['-e','process.exit(3)']})).outcome).toBe('failed');
   await expect(runBoundedProcess({...base,executable:process.execPath,args:[],variables:{NODE_OPTIONS:'--eval=unsafe'}})).rejects.toThrow('Reserved');
  } finally {
   test.clean();
  }
 },15_000);
});
