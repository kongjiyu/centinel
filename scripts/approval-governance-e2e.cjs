// Runs against a live local Centinel and Supabase. Only the external model is a fixture.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {randomUUID}=require('node:crypto');
const {chromium}=require(path.join(process.cwd(),'sidecar/node_modules/playwright'));
const env=Object.fromEntries(fs.readFileSync('.env','utf8').split(/\r?\n/).filter(l=>l.includes('=')).map(l=>[l.slice(0,l.indexOf('=')),l.slice(l.indexOf('=')+1).replace(/^"|"$/g,'')]));
assert.match(env.SUPABASE_URL,/^http:\/\/(localhost|127\.0\.0\.1):54321/);
const output=path.join(process.cwd(),'evidence','approval-governance-e2e');
fs.mkdirSync(output,{recursive:true});
const localUrl=(value,fallback)=>{
  const port=value??fallback;
  assert.match(port,/^\d{1,5}$/);
  return 'http://localhost:'+port;
};
const api=localUrl(process.env.CENTINEL_SIDECAR_PORT,'37701');
const app=localUrl(process.env.CENTINEL_E2E_RENDERER_PORT,'1420');
const guard='export function orderQuantity(quantity: number): number { return quantity; }';
const standard='Exported TypeScript functions must declare a return type.';
const design='The order module must reject quantities outside the range one through ten before returning the order quantity.';
const secondRule='The order module must accept every positive quantity.';
const documentFindingTitle='Conflicting order quantity rules';
let assessments=0;
let designPath;
const provider=http.createServer(async(req,res)=>{
  let data='';
  for await(const chunk of req) data+=chunk;
  let result={findings:[],featureAssessments:[],scopeSummary:'Checked the selected fixture.'};
  try {
    const request=JSON.parse(data);
    const messages=request.messages??[];
    const system=messages.filter(m=>m.role==='system').map(m=>m.content).join(' ');
    const prompt=messages.find(m=>m.role==='user')?.content??'';
    if(/browser|web app|playwright/i.test(system) && !system.includes('featureAssessments')) result={tests:[],reply:'Proceed with the saved fixed Browser checks.'};
    if(system.includes('exactly one category each')) {
      const {sources}=JSON.parse(messages.find(m=>m.role==='user').content.split(String.fromCharCode(10))[0]);
      const find=(text)=>{const source=sources.find(s=>s.text.includes(text));assert.ok(source,'fixture source present: '+text);return {artifactId:source.artifactId,line:1,excerpt:text};};
      result={categories:[
        {kind:'standards',presence:'provided',quality:'clear',items:[{document:find(standard),code:find(guard),verdict:'conforms'}]},
        {kind:'design',presence:'provided',quality:'clear',items:[{document:find(design),code:find(guard),verdict:'deviates'}]},
      ]};
      assessments++;
    } else if(system.startsWith('Extract only requirements and acceptance criteria')) {
      result={requirements:[],acceptanceCriteria:[]};
    } else if(system.includes('classificationEvidence')) {
      result={};
    } else if(prompt.includes('Candidate records are untrusted model claims:\n')) {
      const candidates=JSON.parse(prompt.split('Candidate records are untrusted model claims:\n')[1].split('\n\nFrozen authority records')[0]);
      result={candidates:candidates.map(candidate=>({candidateId:candidate.candidateId, claimBoundary:'local_source',
        disposition:'supported', trigger:'Both rules apply to quantities over ten.', consequence:'The two rules require incompatible behavior.',
        references:[{role:'sink',...candidate.source}], authorityReferences:[], limitation:null}))};
    } else if(prompt.includes('Provisional feature/path map (bounded syntax evidence; coverage limits apply):\n')) {
      const map=JSON.parse(prompt.split('Provisional feature/path map (bounded syntax evidence; coverage limits apply):\n')[1].split('\n\nFrozen artifact content:')[0]);
      result.featureAssessments=map.features.map(feature=>({featureId:feature.id, assessments:['security','business','technical','personnel'].map(domain=>({
        domain,status:'assessed',outcome:'no_issue_identified',summary:'Inspected the selected fixture operation.',
        evidence:feature.entryPoints.map(ref=>map.evidenceReferenceTable?.[ref.evidenceRef]??ref),
      }))}));
      if(system.includes('each supported defect as category document')) result.findings=[{
        title:documentFindingTitle, description:'The clauses disagree on whether quantities over ten are allowed.',
        severity:'medium', category:'document', filePath:designPath, lineNumber:1, evidence:design,
        recommendation:'Specify a single allowed quantity range.', confidence:'high',
        relatedLocations:[{filePath:designPath,lineNumber:2,evidence:secondRule}],
      }];
    }
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(result)},finish_reason:'stop'}],usage:{prompt_tokens:110,completion_tokens:50,total_tokens:160}}));
  } catch(e) {
    console.error('Provider fixture:',e.message);
    res.writeHead(500);res.end();
  }
});
async function main(){
  await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));
  const signup=await fetch(env.SUPABASE_URL+'/auth/v1/signup',{method:'POST',headers:{apikey:env.SUPABASE_ANON_KEY,'Content-Type':'application/json'},body:JSON.stringify({email:'approval-e2e-'+randomUUID()+'@example.com',password:randomUUID()+randomUUID()})});
  assert.equal(signup.status,200,'local account');
  const auth=await signup.json();
  assert.ok(auth.access_token);
  const headers={Authorization:'Bearer '+auth.access_token,'Content-Type':'application/json'};
  async function request(route,method='GET',body){
    const response=await fetch(api+route,{method,headers,signal:AbortSignal.timeout(30000),...(body?{body:JSON.stringify(body)}:{})});
    const result=await response.json();
    assert.ok(response.ok,method+' '+route+' '+response.status+' '+JSON.stringify(result).slice(0,400));
    return result;
  }
  await request('/settings/ai/text','PUT',{provider:'custom',apiFormat:'openai-compatible',baseUrl:'http://127.0.0.1:'+provider.address().port+'/v1/chat/completions',model:'local-fixture',apiKey:'centinel-local-fixture-only'});
  await request('/settings/ai/vision','PUT',{provider:'custom',apiFormat:'openai-compatible',baseUrl:'http://127.0.0.1:'+provider.address().port+'/v1/chat/completions',model:'local-fixture',apiKey:'centinel-local-fixture-only'});
  const project=await request('/projects','POST',{name:'Approval E2E '+randomUUID().slice(0,8),sources:[]});
  const pid=project.id;
  console.log('Project',pid);
  assert.ok(pid,'project ID');
  const base='/projects/'+pid;
  const files=await Promise.all([
    ['coding-standards.md','coding_standard',standard],['design-spec.md','design',`${design}\n${secondRule}`],['orders.ts','source_code',guard],
  ].map(([fileName,type,text])=>request(base+'/artifacts','POST',{fileName,type,content:Buffer.from(text).toString('base64')})));
  const ids=files.map(file=>file.id);
  designPath=files[1].filePath;
  const review=await request(base+'/static-sessions','POST',{name:'Order quantity verification',instructions:'Compare order quantity against the selected documents.',reviewMode:'regular',reviewer:'Project owner',scopeMode:'focused',artifactIds:ids,selectedArtifactIds:ids,scope:{artifactIds:ids,standardIds:[]},idempotencyKey:randomUUID()});
  console.log('Started actual Code Review',review.id);
  const until=async(fn,timeout=120000)=>{const deadline=Date.now()+timeout;for(;Date.now()<deadline;){const r=await fn();if(r)return r;await new Promise(resolve=>setTimeout(resolve,800));}throw Error('Timed out');};
  const finished=await until(async()=>{const r=await request(base+'/static-sessions/'+review.id);return ['queued','running','prepared'].includes(r.status)?null:r;});
  console.log('Saved Code Review',finished.status,finished.failureReason??'');
  let evidence=await request(base+'/static-sessions/'+review.id+'/evidence-sufficiency');
  assert.ok(assessments>0,'the real sidecar called the governance provider');
  assert.equal(evidence.governance.categories.find(c=>c.kind==='standards').items[0].verdict,'conforms');
  assert.equal(evidence.governance.categories.find(c=>c.kind==='design').items[0].verdict,'deviates');
  const browserRun=await request(base+'/dynamic/autonomous','POST',{folder:path.resolve('examples/sample-shop'),lanes:1,startupPermission:'auto'});
  console.log('Started actual Browser run',browserRun.id);
  const browserResult=await until(async()=>{const r=await request(base+'/dynamic/autonomous/'+browserRun.id);return ['completed','failed','cancelled'].includes(r.stage)?r:null;},170000);
  console.log('Saved Browser run',browserResult.stage,browserResult.error?.reason??'',browserResult.error?.message??'',browserResult.tests.map(t=>t.kind+':'+t.state).join(', '));
  assert.ok(browserResult.tests.some(t=>t.kind==='smoke'&&['passed','failed'].includes(t.state)),'real browser executed smoke assertions');

  const browser=await chromium.launch();
  try{
    const context=await browser.newContext({viewport:{width:1440,height:900},recordVideo:{dir:output,size:{width:1440,height:900}}});
    const browserCheck=randomUUID(), bothCheck=randomUUID();
    await context.addInitScript(({auth,pid,projectName,reviewId,browserId,browserCheck,bothCheck})=>{
       if (!localStorage.getItem('centinel.supabase.auth')) localStorage.setItem('centinel.supabase.auth',JSON.stringify(auth));
       const key='centinel:checks:'+auth.user.id;
       if (!localStorage.getItem(key)) {
        const now=new Date().toISOString();
        const saved={projectId:pid,projectName,phase:'done',approvalRequired:true,createdAt:now,updatedAt:now,finishedAt:now,documents:[],focus:'',notes:[]};
        localStorage.setItem(key,JSON.stringify([
          {...saved,id:'saved-review-'+reviewId,title:'Order quantity verification',reviewId,mode:'code'},
          {...saved,id:browserCheck,title:'Browser verification',autoTestId:browserId,mode:'browser',approvalRequired:false,createdAt:new Date(0).toISOString()},
          {...saved,id:bothCheck,title:'Combined verification',reviewId,autoTestId:browserId,mode:'both',createdAt:new Date(1).toISOString()},
        ]));
       }
    },{auth,pid,projectName:project.name,reviewId:review.id,browserId:browserRun.id,browserCheck,bothCheck});
    const page=await context.newPage();
    await page.goto(app+'/#/project?projectId='+pid);
    const timeout={timeout:30000};
    const documentIssues=page.getByRole('region',{name:/^Document Issues/});
    await documentIssues.getByText(documentFindingTitle,{exact:true}).waitFor(timeout);
    assert.equal(await page.getByRole('region',{name:'Document-related concerns'}).count(),0);
    const approval=page.getByRole('region',{name:'Result approval'});
    await approval.getByText('Approval required',{exact:true}).waitFor(timeout);
    await page.screenshot({path:path.join(output,'01-project-governance.png'),fullPage:true});
    await approval.getByRole('button',{name:'Review decision'}).click();
    assert.equal(await approval.locator('input:checked').count(),0);
    assert.equal(await approval.getByRole('button',{name:'Record decision'}).isEnabled(),false);
    await page.screenshot({path:path.join(output,'02-project-explicit-decision.png'),fullPage:true});
    await approval.getByRole('radio',{name:'Reject result'}).check();
    assert.equal(await approval.getByRole('button',{name:'Record decision'}).isEnabled(),false);
    await approval.getByRole('textbox',{name:'Reason for rejection'}).fill('The order quantity rule is not followed.');
    await approval.getByRole('button',{name:'Record decision'}).click();
    await approval.getByText('Rejected',{exact:true}).waitFor(timeout);
    await page.reload();
    await approval.getByText('Rejected',{exact:true}).waitFor(timeout);
    await approval.getByText('The order quantity rule is not followed.').waitFor();
    await page.screenshot({path:path.join(output,'03-project-rejection-reopened.png'),fullPage:true});
    const reportResponse=page.waitForResponse(r=>r.url().includes('/reports/export')&&r.request().method()==='POST');
    await page.getByRole('button',{name:'Download report'}).click();
    const reportResult=await reportResponse;
    const report=await reportResult.json();
    assert.ok(reportResult.ok(), 'Check report export should succeed');
    assert.match(report.markdown,/Document-related concerns/);
    assert.match(report.markdown,/Check result approval/);
    assert.match(report.markdown,/The order quantity rule is not followed/);
    console.log('Check report preserved approval and governance.');
    for (const viewport of [{width:1200,height:900},{width:390,height:844}]) {
      await page.setViewportSize(viewport);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
      await approval.getByText('Rejected',{exact:true}).waitFor();
      await documentIssues.getByText(documentFindingTitle,{exact:true}).waitFor();
      await page.screenshot({path:path.join(output,`03-project-document-issues-${viewport.width}.png`),fullPage:true});
    }
    await page.setViewportSize({width:1440,height:900});
    for (const [mode,id] of [['browser',browserCheck],['both',bothCheck]]) {
      await page.goto(app+'/#/check?checkId='+id);
      const panel=page.getByRole('region',{name:'Result approval'});
      if (mode==='both') {
        for (const viewport of [{width:1440,height:900},{width:1200,height:900},{width:390,height:844}]) {
          await page.setViewportSize(viewport);
          await documentIssues.getByRole('button',{name:new RegExp(documentFindingTitle)}).waitFor(timeout);
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
        }
        await page.setViewportSize({width:1440,height:900});
      }
      if (mode==='browser') {
        await panel.getByRole('button',{name:'Require result approval'}).waitFor(timeout);
        assert.equal(await panel.getByText('Approval required',{exact:true}).count(),0);
        await panel.getByRole('button',{name:'Require result approval'}).click();
      }
      await panel.getByText('Approval required',{exact:true}).waitFor(timeout);
      await panel.getByRole('button',{name:'Review decision'}).click();
      assert.equal(await panel.getByRole('button',{name:'Record decision'}).isEnabled(),false);
      await panel.getByRole('radio',{name:'Accept result'}).check();
      await panel.getByRole('button',{name:'Record decision'}).click();
      await panel.getByText('Accepted',{exact:true}).waitFor(timeout);
      await page.reload();
      await panel.getByText('Accepted',{exact:true}).waitFor(timeout);
      await page.screenshot({path:path.join(output,'04-'+mode+'-decision-reopened.png'),fullPage:true});
    }
    const video=page.video();
    await context.close();
    await video.saveAs(path.join(output,'centinel-project-page.webm'));
    console.log(JSON.stringify({project:pid,review:review.id,status:finished.status,providerCalls:assessments,codeGovernance:'passed',codeApproval:'passed',browserAndBothApproval:'passed',browserStatus:browserResult.stage,output}));
  } finally { await browser.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>provider.close());
