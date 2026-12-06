import crypto from 'node:crypto';
import type {Locator, Page} from 'playwright';
import type {AgentAction, ElementBinding} from './actions.js';
import {allowedBrowserUrl} from './policy.js';
import {DynamicContractError} from '../types.js';
import {MAX_UPLOAD_BYTES,MAX_DOWNLOAD_BYTES,publicDownloadUrl,type UploadGrant,type DownloadGrant} from './fileTypes.js';
import type {PrivateInputGrant} from './privateInputs.js';

export const INTERACTION_ACTIONS=['click','type','select_option','set_checked'] as const;
export type InteractionAction=typeof INTERACTION_ACTIONS[number];
export type BrowserActionPolicy={schemaVersion:1;interactions:Array<{selector:string;actions:InteractionAction[];repeatable?:boolean}>;allowCoordinates:boolean;uploads?:UploadGrant[];downloads?:DownloadGrant[];privateInputs?:PrivateInputGrant[]};
export class BrowserPolicyBlocked extends Error {}
/** The chosen control is on the page but not approved for this test. Nothing was pressed, so the
 * runner may let the model choose again (30 Nov 2026, DEF-12: a model gave the reference of the
 * "Remember me" checkbox while describing the approved Sign In button). */
export class BrowserPolicyUnapprovedTarget extends BrowserPolicyBlocked {}
/** The target is missing or not unique right now: nothing was dispatched, so the step fails and the run may continue
 * (three such failures in a row still stop it). 6 Dec 2026, alpha: a page still loading stopped whole runs. */
export class BrowserPolicyTargetMissing extends Error {}
/** Environment settings are authoritative. Page/model content cannot add grants. */
export function normalizeActionPolicy(value?:unknown):BrowserActionPolicy {
 const fail=():never=>{throw new DynamicContractError(400,'Action permissions need at most 20 unique selectors, supported actions and an explicit coordinate setting.');};
 if(value===undefined)return {schemaVersion:1,interactions:[],allowCoordinates:false};
 if(!value||typeof value!=='object'||Array.isArray(value))return fail();
 const input=value as Record<string,unknown>;
 if(Object.keys(input).some(key=>!['schemaVersion','interactions','allowCoordinates','uploads','downloads','privateInputs'].includes(key))||input.schemaVersion!==1||typeof input.allowCoordinates!=='boolean'||!Array.isArray(input.interactions)||input.interactions.length>20)return fail();
 const seen=new Set<string>();const interactions=input.interactions.map((raw:unknown)=>{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return fail();const row=raw as Record<string,unknown>;
  if(Object.keys(row).some(key=>!['selector','actions','repeatable'].includes(key))||typeof row.selector!=='string'||!row.selector.trim()||row.selector.length>500||!Array.isArray(row.actions)||!row.actions.length||row.actions.length>4||new Set(row.actions).size!==row.actions.length||row.actions.some(action=>!INTERACTION_ACTIONS.includes(action as InteractionAction)))return fail();
  if(row.repeatable!==undefined&&(typeof row.repeatable!=='boolean'||!row.actions.includes('click')))return fail();
  const selector=row.selector.trim();if(seen.has(selector))return fail();seen.add(selector);return {selector,actions:[...row.actions] as InteractionAction[],...(row.repeatable!==undefined?{repeatable:row.repeatable as boolean}:{})};
 });
 let uploads:UploadGrant[]|undefined;
 if(input.uploads!==undefined){
  if(!Array.isArray(input.uploads)||input.uploads.length>10)return fail();const targets=new Set<string>();
  uploads=input.uploads.map((value:unknown)=>{if(!value||typeof value!=='object'||Array.isArray(value))return fail();const row=value as Record<string,unknown>;
   if(Object.keys(row).some(key=>!['selector','id','sha256','bytes','mimeType'].includes(key))||typeof row.selector!=='string'||!row.selector.trim()||row.selector.length>500||typeof row.id!=='string'||!(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/).test(row.id)||typeof row.sha256!=='string'||!(/^[a-f0-9]{64}$/).test(row.sha256)||typeof row.bytes!=='number'||!Number.isInteger(row.bytes)||row.bytes<1||row.bytes>MAX_UPLOAD_BYTES||typeof row.mimeType!=='string'||row.mimeType.length>100||!(/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/).test(row.mimeType))return fail();
   const selector=row.selector.trim();if(targets.has(selector))return fail();targets.add(selector);return {selector,id:row.id,sha256:row.sha256,bytes:row.bytes,mimeType:row.mimeType};
  });
 }
 let downloads:DownloadGrant[]|undefined;if(input.downloads!==undefined){if(!Array.isArray(input.downloads)||input.downloads.length>10)return fail();const selectors=new Set<string>();downloads=input.downloads.map((value:unknown)=>{if(!value||typeof value!=='object'||Array.isArray(value))return fail();const row=value as Record<string,unknown>;if(Object.keys(row).some(key=>!['selector','url','maxBytes','mimeType','publicTestData'].includes(key))||typeof row.selector!=='string'||!row.selector.trim()||row.selector.length>500||!publicDownloadUrl(row.url)||typeof row.maxBytes!=='number'||!Number.isInteger(row.maxBytes)||row.maxBytes<1||row.maxBytes>MAX_DOWNLOAD_BYTES||typeof row.mimeType!=='string'||row.mimeType.length>100||!(/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/).test(row.mimeType)||row.publicTestData!==true)return fail();const selector=row.selector.trim();if(selectors.has(selector))return fail();selectors.add(selector);return {selector,url:row.url,maxBytes:row.maxBytes,mimeType:row.mimeType,publicTestData:true};});}
 let privateInputs:PrivateInputGrant[]|undefined;if(input.privateInputs!==undefined){if(!Array.isArray(input.privateInputs)||input.privateInputs.length>10)return fail();const seen=new Set<string>();privateInputs=input.privateInputs.map((value:unknown)=>{if(!value||typeof value!=='object'||Array.isArray(value))return fail();const row=value as Record<string,unknown>;if(Object.keys(row).some(key=>!['selector','variable','origin'].includes(key))||typeof row.selector!=='string'||!row.selector.trim()||row.selector.length>500||typeof row.variable!=='string'||!/^[A-Z][A-Z0-9_]{0,63}$/.test(row.variable)||typeof row.origin!=='string')return fail();try{const url=new URL(row.origin);if(!['http:','https:'].includes(url.protocol)||url.origin!==row.origin)return fail();}catch{return fail();}const selector=row.selector.trim();const key=row.origin+'\n'+selector;if(seen.has(key))return fail();seen.add(key);return {selector,variable:row.variable,origin:row.origin};});}
 return {schemaVersion:1,interactions,allowCoordinates:input.allowCoordinates,...(uploads?{uploads}:{}),...(downloads?{downloads}:{}),...(privateInputs?{privateInputs}:{})};
}
const checkStopped=(signal?:AbortSignal)=>{if(signal?.aborted)throw new DOMException('Policy check stopped','AbortError');};
/** Authorize the actual resolved target, never its model-supplied description.
 * Allowed origins do not promise that the target server is read-only. */
export async function authorizeBrowserAction(page:Page,action:AgentAction,options:{policy:BrowserActionPolicy;origins:readonly string[];bindings?:ReadonlyMap<string,ElementBinding>;signal?:AbortSignal}):Promise<{targetKey?:string;repeatable:boolean}>{
 checkStopped(options.signal);
 if(action.action==='navigate'){if(!allowedBrowserUrl(action.url,options.origins))throw new BrowserPolicyBlocked('Navigation is outside the frozen allowed origins.');return {repeatable:true};}
 if(action.action==='press_key'){
  if(!['Tab','Shift+Tab','Escape','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','PageUp','PageDown'].includes(action.key))throw new BrowserPolicyBlocked('This key can activate or submit a control. Use an explicitly approved target interaction.');return {repeatable:true};
 }
 if(!INTERACTION_ACTIONS.includes(action.action as InteractionAction))return {repeatable:true};
 const proposal=action as Extract<AgentAction,{action:'click'|'type'|'select_option'|'set_checked'}>;
 const binding=proposal.elementRef?options.bindings?.get(proposal.elementRef):proposal.selector;
 // A reference that is not in the current observation pressed nothing; the run may choose again (6 Dec 2026).
 if(proposal.elementRef&&!binding)throw new BrowserPolicyUnapprovedTarget('The element reference is unavailable in the current observation.');
 let target:Locator;
 if(binding)target=typeof binding==='string'?page.locator(binding):page.getByRole(binding.role,{name:binding.name,exact:true});
 else {
  if((proposal.action!=='click'&&proposal.action!=='type')||!options.policy.allowCoordinates||proposal.x===undefined||proposal.y===undefined)throw new BrowserPolicyBlocked('Coordinate actions are not enabled for this environment.');
  // Do not mutate page attributes to create a selector or authorize an iframe.
  const at=await page.evaluate(({x,y})=>{const element=document.elementFromPoint(x,y);return element?{tag:element.tagName.toLowerCase()}:null;},{x:proposal.x,y:proposal.y});
  if(!at||at.tag==='iframe')throw new BrowserPolicyBlocked('The coordinate target cannot be authorized in the current document.');
  const approved=options.policy.interactions.filter(row=>row.actions.includes(action.action as InteractionAction));
  const match=await page.evaluate(({x,y,selectors})=>{const element=document.elementFromPoint(x,y);return selectors.filter(selector=>{try{return !!element?.matches(selector)&&document.querySelectorAll(selector).length===1;}catch{return false;}});},{x:proposal.x,y:proposal.y,selectors:approved.map(row=>row.selector)});
  if(match.length!==1)throw new BrowserPolicyBlocked('Coordinates must resolve to one explicitly approved control.');target=page.locator(match[0]);
 }
 const matches=await target.count();if(matches===0)throw new BrowserPolicyTargetMissing('The interaction target is not on the page.');if(matches!==1)throw new BrowserPolicyTargetMissing('The approved interaction target must be unique.');
 const grants=options.policy.interactions.filter(row=>row.actions.includes(action.action as InteractionAction)).map(row=>row.selector);
 const permitted=await target.evaluate((element,selectors)=>{
  const forbidden=element.closest('input[type="file"],a[download]')||element.closest('label')?.control?.matches('input[type="file"]');
  if(forbidden)return null;
  return selectors.filter(selector=>{try{return element.matches(selector)&&document.querySelectorAll(selector).length===1;}catch{return false;}});
 },grants);
 checkStopped(options.signal);
 if(permitted===null)throw new BrowserPolicyBlocked('File controls and downloads require their own approval.');
 if(!Array.isArray(permitted)||!permitted.length){
  const actionLabel={click:'Clicking',type:'Typing into',select_option:'Selecting an option in',set_checked:'Changing the checked state of'}[proposal.action];
  throw new BrowserPolicyUnapprovedTarget(`${actionLabel} this control was not approved in this run’s saved interaction permissions.`);
 }
 const location=new URL(page.url());const targetKey=crypto.createHash('sha256').update(location.origin+location.pathname+'\n'+permitted.slice().sort().join('\n')).digest('hex');
 return {targetKey,repeatable:options.policy.interactions.filter(row=>permitted.includes(row.selector)).every(row=>row.repeatable===true)};
}
