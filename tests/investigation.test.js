import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createEngine} from '../server/engine.js';
import {createInvestigation} from '../server/investigation.js';
import {execute} from '../server/tools.js';
import {reasoningBudget,memorySearchBudget} from '../server/reasoning-budget.js';

const model='google-gemini/test-double';
const configRead={name:'inspect_config',reason:'Compare the previous and active settings.'};
const metricRead={name:'get_metrics',reason:'Measure the service impact against baseline.'};
const logRead={name:'search_logs',query:'',reason:'Find the deployment and first errors.'};
const fallbackRead={name:'read_log_file',reason:'Check the fallback log buffer.'};
const records=context=>context.records||context.observations.flatMap(item=>item.records);
function assess(context){
 const observed=records(context);
 const config=observed.find(item=>item.id==='CFG-01');
 const metric=observed.find(item=>item.id==='MET-01');
 const error=observed.find(item=>item.level==='ERROR');
 if(!config||!metric||!error||config.current===config.previous){
  return {type:'assessment',summary:'Available records do not support a configuration rollback.',
   status:config&&config.current===config.previous?'contradictory':'insufficient',supporting:error?[error.id]:[],
   contradicting:config?[config.id]:[],limitations:['No changed setting corroborates the observed impact.'],
   alternatives:[],remediation:null};
 }
 return {type:'assessment',summary:`The active ${config.key} setting changed before observed degradation.`,
  status:'probable',supporting:[config.id,metric.id,error.id],contradicting:[],limitations:['Timing alone does not establish causation.'],
  alternatives:[{cause:'An independent traffic or dependency issue remains possible.',references:[metric.id]}],
  remediation:{strategy:'snapshot',reason:'Restore the previous observed setting.',cautions:'Verify health before declaring recovery.',references:[config.id,metric.id]}};
}

function defaultResponse({task,context}){
 if(task==='plan')return {summary:'Compare logs, service metrics and deployment changes.',tools:[logRead,metricRead,configRead]};
 if(task==='assess'&&context.failedReads.includes('search_logs'))return {type:'follow_up',summary:'Log index failed. Inspect the fallback buffer.',tools:[fallbackRead]};
 if(task==='report')return {summary:`Incident outcome: ${context.outcome}.`,remainingRisks:'Continue monitoring.',references:context.evidenceIds.slice(0,3)};
 const {type,remediation,alternatives,...finding}=assess(context);
 return {...finding,...(task==='assess'?{type}:{}),strategy:remediation?.strategy??null,alternative:alternatives[0]?{cause:alternatives[0].cause,reference:alternatives[0].references[0]}:null};
}
function setup(t,handler=defaultResponse,budgetOptions){
 const calls=[];
 const runtime={async reason({input,signal,timeoutMs}){
  const request=JSON.parse(input);
  calls.push(request);
  assert.equal(signal.aborted,false);
  assert.ok(timeoutMs<=45000);
  const output=await handler(request);
  if(output?.state)return output;
  return {state:'completed',content:JSON.stringify(output),model,sessionId:'s'+calls.length,turnId:'t'+calls.length};
 }};
 const engine=createEngine(':memory:',2,null,createInvestigation(runtime),{modelPlanning:true,...budgetOptions});
 t.after(()=>engine.close());
 return {engine,calls};
}
function until(engine,predicate){
 return new Promise((resolve,reject)=>{
  const watch=()=>{if(predicate()){clearTimeout(timer);engine.events.off('change',watch);resolve();}};
  const timer=setTimeout(()=>{engine.events.off('change',watch);reject(Error('Workflow state did not arrive'));},2500);
  engine.events.on('change',watch);watch();
 });
}

for(const scenario of ['checkout','database','memory','cache','payment']){
 test(`model-assisted investigation follows observed evidence for ${scenario}`,async t=>{
  const {engine,calls}=setup(t);
  const incident=engine.create({scenario});
  await until(engine,()=>incident.status==='awaiting_approval');
  assert.equal(incident.investigation.mode,'trueforge');
  assert.equal(incident.root.model,model);
  assert.equal(incident.root.confidence,undefined);
  assert.ok(incident.root.summary.includes(incident.evidence.configuration.key));
  assert.equal(incident.proposal.strategy,'snapshot');
  assert.equal(incident.proposal.value,incident.evidence.configuration.previous);
  assert.equal(incident.applied,undefined);
  assert.throws(()=>execute(incident,{tools:[]},'apply_remediation',{proposalId:incident.proposal.id}),/Approved/);
  assert.throws(()=>engine.decide(incident.id,{action:'approve',proposalId:'wrong'}),/no longer pending/);
  await new Promise(resolve=>setTimeout(resolve,10));
  engine.decide(incident.id,{action:'approve',proposalId:incident.proposal.id});
  await until(engine,()=>incident.report?.modelSummaryStatus==='generated');
  assert.equal(incident.status,'resolved');
  assert.ok(incident.investigation.approvalWaitMs>=5);
  assert.ok(incident.investigation.reportReadyMs<120000);
  assert.equal(incident.report.model,model);
  assert.deepEqual(calls.map(call=>call.task),['plan','assess','report']);
  const sent=JSON.stringify(calls.slice(0,2));
  assert.ok(!sent.includes(incident.scenario.cause));
  assert.ok(!sent.includes('confidence"'));
  assert.ok(!Object.hasOwn(calls[0].context,'scenario'));
 });
}

test('changed evidence for the same scenario changes the assessment and withholds remediation',async t=>{
 const {engine}=setup(t);
 const incident=engine.create();
 incident.evidence.configuration.current=incident.evidence.configuration.previous;
 await until(engine,()=>incident.report?.modelSummaryStatus==='generated');
 assert.equal(incident.status,'escalated');
 assert.equal(incident.root.certainty,'contradictory');
 assert.equal(incident.proposal,undefined);
 assert.equal(incident.root.evidence.find(item=>item.id==='CFG-01').supports,false);
});

test('a failed log read triggers one model-selected fallback instead of repeating the failed tool',async t=>{
 const {engine,calls}=setup(t);
 const incident=engine.create({failure:'tool'});
 await until(engine,()=>incident.status==='awaiting_approval');
 assert.equal(incident.nodes[2].tools[0].status,'error');
 assert.equal(incident.nodes[5].tools[0].name,'read_log_file');
 assert.deepEqual(calls.map(call=>call.task),['plan','assess','conclude']);
 assert.deepEqual(calls[1].context.failedReads,['search_logs']);
 assert.equal(calls[1].context.availableTools.search_logs,undefined);
 assert.ok(incident.root.references.includes('LOG-03'));
});

test('model-selected reads and validated sandbox failures never grant approval',async t=>{
 const {engine}=setup(t,request=>request.task==='plan'
  ?{summary:'Use the fallback buffer directly.',tools:[fallbackRead,metricRead,configRead]}:defaultResponse(request));
 const incident=engine.create({failure:'sandbox'});
 await until(engine,()=>incident.report?.modelSummaryStatus==='generated');
 assert.deepEqual(incident.nodes[2].tools.map(call=>call.name),['read_log_file']);
 assert.deepEqual(incident.sandbox.map(result=>result.proposal.strategy),['snapshot','direct','staged']);
 assert.ok(incident.sandbox.every(result=>!result.passed));
 assert.equal(incident.status,'escalated');
 assert.equal(incident.audit.length,0);
});

for(const [name,handler,code] of [
 ['invented evidence',request=>request.task==='assess'?{...defaultResponse(request),supporting:['FAKE-01']}:defaultResponse(request),'invalid_model_output'],
 ['invented confidence',request=>request.task==='assess'?{...defaultResponse(request),confidence:99}:defaultResponse(request),'invalid_model_output'],
 ['unrestricted operation',request=>request.task==='plan'?{summary:'Execute a shell command',tools:[{name:'exec',reason:'Run command'}]}:defaultResponse(request),'invalid_model_output'],
 ['rate limit',()=>({state:'rate_limited'}),'rate_limited'],
 ['timeout',()=>({state:'timeout'}),'timeout'],
 ['runtime unavailable',()=>({state:'unreachable'}),'unreachable']
]){
 test(`safe deterministic fallback after ${name}`,async t=>{
  const {engine}=setup(t,handler);
  const stages=[];
  engine.events.on('change',id=>stages.push(engine.get(id)?.nodes[6].status));
  const incident=engine.create();
  await until(engine,()=>incident.status==='awaiting_approval');
  assert.ok(!stages.includes('failed'),'a recoverable model error must not publish a failed diagnosis stage');
  assert.equal(incident.investigation.mode,incident.investigation.decisions.length?'hybrid':'fallback');
  assert.equal(incident.investigation.fallbackReason,code);
  assert.equal(incident.applied,undefined);
  assert.ok(!incident.root.references.includes('FAKE-01'));
 });
}

test('a malformed model report preserves the deterministic report and recovery facts',async t=>{
 const {engine}=setup(t,request=>request.task==='report'
  ?{summary:'Bad claim',remainingRisks:'None',references:['FAKE-01']}:defaultResponse(request));
 const incident=engine.create();
 await until(engine,()=>incident.status==='awaiting_approval');
 engine.decide(incident.id,{action:'reject',proposalId:incident.proposal.id});
 await until(engine,()=>incident.report?.modelSummaryStatus==='deterministic_fallback');
 assert.equal(incident.report.executed,false);
 assert.equal(incident.report.audit[0].action,'reject');
 assert.equal(incident.report.modelSummary,undefined);
});

test('a model cannot nominate a rollback for an unchanged observed setting',async t=>{
 const {engine}=setup(t,request=>request.task==='assess'
  ?{type:'assessment',summary:'Restore the setting.',status:'probable',supporting:['CFG-01','MET-01'],
    contradicting:[],limitations:[],alternative:null,strategy:'direct'}
  :defaultResponse(request));
 const incident=engine.create();
 incident.evidence.configuration.current=incident.evidence.configuration.previous;
 await until(engine,()=>incident.status==='escalated');
 assert.equal(incident.investigation.fallbackReason,'invalid_model_output');
 assert.equal(incident.applied,undefined);
 assert.equal(incident.audit.length,0);
 assert.equal(incident.proposal,undefined);
});

test('reasoning time budgets shrink near the deadline and reserve time for reporting',()=>{
 assert.deepEqual(reasoningBudget('plan',0),{remainingMs:120000,timeoutMs:30000});
 assert.deepEqual(reasoningBudget('assess',76000),{remainingMs:44000,timeoutMs:5000});
 assert.deepEqual(reasoningBudget('conclude',90000),{remainingMs:30000,timeoutMs:0});
 assert.deepEqual(reasoningBudget('report',90000),{remainingMs:30000,timeoutMs:29000});
 assert.deepEqual(reasoningBudget('report',120000),{remainingMs:0,timeoutMs:0});
 assert.equal(reasoningBudget('plan',0,{callMs:45000}).timeoutMs,45000);
});

test('an exhausted investigation budget records the skipped stage and preserves approval',async t=>{
 const {engine,calls}=setup(t,defaultResponse,{deadlineMs:30000});
 const incident=engine.create();
 await until(engine,()=>incident.status==='awaiting_approval');
 assert.equal(incident.investigation.fallbackReason,'time_budget');
 assert.equal(incident.investigation.modelCalls[0].stage,'plan');
 assert.equal(incident.investigation.modelCalls[0].status,'time_budget');
 assert.equal(incident.investigation.modelCalls[0].timeoutMs,0);
 assert.equal(calls.length,0);
 assert.equal(incident.applied,undefined);
});

test('timeout diagnostics survive deterministic fallback and retain the failed stage',async t=>{
 const {engine}=setup(t,request=>request.task==='assess'
  ?{state:'timeout',diagnostics:{phase:'turn polling',sessionId:'session-2',turnElapsedMs:21,cancelTrigger:'client deadline',cancelRequest:'accepted'}}
  :defaultResponse(request));
 const incident=engine.create();
 await until(engine,()=>incident.status==='awaiting_approval');
 assert.equal(incident.investigation.mode,'hybrid');
 const call=incident.investigation.modelCalls.at(-1);
 assert.equal(call.stage,'assess');
 assert.equal(call.status,'timeout');
 assert.equal(call.sessionId,'session-2');
 assert.equal(call.cancelRequest,'accepted');
 assert.ok(call.remainingMs<=call.budgetAtStartMs);
});

test('late conclusion timeout reuses validated reads and reports hybrid execution',async t=>{
 const {engine,calls}=setup(t,request=>request.task==='conclude'?{state:'timeout'}:defaultResponse(request));
 const incident=engine.create({failure:'tool'});
 await until(engine,()=>incident.status==='awaiting_approval');
 assert.equal(incident.investigation.mode,'hybrid');
 assert.equal(incident.root.source,'Deterministic continuation');
 assert.deepEqual(incident.nodes.flatMap(node=>node.tools).map(call=>call.name),[
  'get_alert','search_logs','get_metrics','inspect_config','read_log_file'
 ]);
 assert.deepEqual(incident.investigation.decisions.map(item=>item.stage),['plan','assess']);
 assert.ok(incident.root.references.includes('LOG-03'));
 assert.equal(incident.applied,undefined);
 assert.throws(()=>execute(incident,{tools:[]},'apply_remediation',{proposalId:incident.proposal.id}),/Approved/);
 engine.decide(incident.id,{action:'approve',proposalId:incident.proposal.id});
 await until(engine,()=>incident.report?.modelSummaryStatus==='generated');
 assert.deepEqual(calls.map(call=>call.task),['plan','assess','conclude','report']);
 assert.equal(incident.report.executionMode,'hybrid');
 assert.equal(incident.status,'resolved');
});

test('duplicate follow-up evidence skips the conclusion call',async t=>{
 const {engine,calls}=setup(t,request=>request.task==='plan'
  ?{summary:'Read selected log records.',tools:[{...logRead,query:'ECONN'},metricRead,configRead]}
  :request.task==='assess'?{type:'follow_up',summary:'Check the fallback buffer.',tools:[fallbackRead]}:defaultResponse(request));
 const incident=engine.create();
 incident.evidence.logs.at(-1).message+=' ECONN';
 await until(engine,()=>incident.status==='awaiting_approval');
 assert.equal(incident.investigation.fallbackReason,'no_new_evidence');
 assert.deepEqual(calls.map(call=>call.task),['plan','assess']);
 assert.equal(incident.nodes.flatMap(node=>node.tools).filter(call=>call.name==='search_logs').length,1);
});

test('compact conclusion still rejects unobserved evidence IDs',async t=>{
 const {engine}=setup(t,request=>request.task==='conclude'
  ?{...defaultResponse(request),supporting:['CFG-01','FAKE-01']}:defaultResponse(request));
 const incident=engine.create({failure:'tool'});
 await until(engine,()=>incident.status==='awaiting_approval');
 assert.equal(incident.investigation.fallbackReason,'invalid_model_output');
 assert.ok(!incident.root.references.includes('FAKE-01'));
});

test('live incident timing leaves room for an extended conclusion and report',()=>{
 assert.equal(reasoningBudget('plan',0).timeoutMs,30000);
 assert.equal(reasoningBudget('assess',6700).timeoutMs,30000);
 assert.equal(reasoningBudget('conclude',26200).timeoutMs,45000);
 assert.equal(reasoningBudget('report',85000).timeoutMs,30000);
});

test('baseline reads remove initial planning and a redundant fallback-log option',async t=>{
 const {engine,calls}=setup(t,defaultResponse,{modelPlanning:false});
 const incident=engine.create();
 await until(engine,()=>incident.status==='awaiting_approval');
 assert.deepEqual(calls.map(call=>call.task),['assess']);
 assert.ok(!Object.hasOwn(calls[0].context,'availableTools'));
 assert.ok(!incident.nodes[1].model);
 assert.equal(incident.applied,undefined);
});

test('baseline-read workflow stays adaptive after a log failure',async t=>{
 const {engine,calls}=setup(t,defaultResponse,{modelPlanning:false});
 const incident=engine.create({failure:'tool'});
 await until(engine,()=>incident.status==='awaiting_approval');
 assert.deepEqual(calls.map(call=>call.task),['assess','conclude']);
 assert.equal(incident.nodes[5].tools.at(-1).name,'read_log_file');
});

test('explicit planning ceiling still reserves assessment and reporting time',()=>{
 const options={stageTimeouts:{plan:60000,assess:30000}};
 assert.equal(reasoningBudget('plan',0,options).timeoutMs,60000);
 assert.equal(reasoningBudget('plan',20000,options).timeoutMs,41000);
});

test('report accepts a JSON fence and rejects unobserved references',async()=>{
 const context={evidenceIds:['LOG-03']};
 let references=['LOG-03'];
 const investigate=createInvestigation({async reason(){
  const json=JSON.stringify({summary:'Recovery verified.',remainingRisks:'Watch for recurrence.',references});
  const fence=String.fromCharCode(96).repeat(3);
  return {state:'completed',content:[fence+'json',json,fence].join('\n')};
 }});
 assert.deepEqual((await investigate('report',context,{})).output.references,['LOG-03']);
 references=['FAKE-01'];
 await assert.rejects(investigate('report',context,{}),error=>
  error.code==='invalid_model_output'&&error.diagnostics.phase==='output validation');
});

test('assessment accepts one JSON fence and keeps unknown evidence out of redacted diagnostics',async()=>{
 const context={finalOnly:true,alert:{service:'checkout-api'},observations:[{tool:'search_logs',records:[{id:'LOG-03'}]}],
  failures:[],availableTools:{},allowedRemediations:{}};
 let supporting=['LOG-03'];
 const investigate=createInvestigation({async reason(){
  const output={type:'assessment',summary:'Investigate the log pattern.',status:'probable',supporting,contradicting:[],limitations:[],alternative:null,strategy:null};
  const fence=String.fromCharCode(96).repeat(3);
  return {state:'completed',content:[fence+'json',JSON.stringify(output),fence].join('\n')};
 }});
 assert.deepEqual((await investigate('assess',context,{})).output.supporting,['LOG-03']);
 supporting=['UNTRUSTED_SECRET_MARKER'];
 await assert.rejects(investigate('assess',context,{}),error=>
  error.diagnostics.validationIssue==='unknown_or_conflicting_evidence'&&!JSON.stringify(error).includes(supporting[0]));
});

for(const [name,result,reason] of [
 ['provider unavailable',{status:'unavailable',reason:'provider_unavailable'},'provider_unavailable'],
 ['unmatched signature',{status:'verified',keys:['PPMEM'+'A'.repeat(24)],sessionId:'read-session'},'unmatched_signature']
]){
test(`memory retrieval with ${name} retains SQLite history and cannot approve remediation`,async t=>{
 const operations=[];
 const calls=[];
 const runtime={async reason({input}){
  const request=JSON.parse(input);
  calls.push(request);
  return {state:'completed',content:JSON.stringify(defaultResponse(request)),model,sessionId:'s',turnId:'t'};
 }};
 const nativeMemory=async(tool)=>{
  operations.push(tool);
  return tool==='memory_add'?{status:'verified',sessionId:'write-session'}:result;
 };
 const engine=createEngine(':memory:',2,null,createInvestigation(runtime),{},null,nativeMemory);
 t.after(()=>engine.close());
 const first=engine.create({scenario:'checkout'});
 await until(engine,()=>first.status==='awaiting_approval');
 engine.decide(first.id,{action:'approve',proposalId:first.proposal.id});
 await until(engine,()=>first.memoryWrite?.status==='verified');
 assert.equal(first.report.memoryWrite.status,'verified');
 assert.equal(first.nodes[12].status,'completed');
 assert.match(first.nodes[12].output.summary,/Native memory write verified/);
 const second=engine.create({scenario:'checkout'});
 await until(engine,()=>second.status==='awaiting_approval');
 assert.deepEqual(operations,['memory_add','memory_search']);
 assert.equal(second.memoryRead.source,'Local SQLite');
 assert.equal(second.memoryRead.reason,reason);
 assert.equal(calls.filter(call=>call.task==='assess').at(-1).context.historical[0].incidentId,first.id);
 assert.equal(second.applied,undefined);
 assert.equal(engine.snapshot().nativeMemoryStatus,'unverified');
});

}

test('memory retrieval reserves time for assessment, safety checks and reporting',()=>{
 assert.equal(memorySearchBudget(0).timeoutMs,20000);
 assert.equal(memorySearchBudget(0,{memorySearchTimeoutMs:12000}).timeoutMs,12000);
 assert.equal(memorySearchBudget(55000).timeoutMs,6000);
 assert.equal(memorySearchBudget(65000).timeoutMs,0);
});

const recoveryContext={finalOnly:true,alert:{service:'checkout-api'},observations:[{tool:'search_logs',records:[{id:'LOG-03'}]}],
 failures:[],availableTools:{},allowedRemediations:{}};
const recoveryOutput={type:'assessment',summary:'Investigate the log pattern.',status:'probable',supporting:['LOG-03'],
 contradicting:[],limitations:[],alternative:null,strategy:null};

test('oversized assessment fields report constraints and are corrected once without copying raw output',async()=>{
 const requests=[];
 const investigate=createInvestigation({async reason(options){
  requests.push(options);
  const output=requests.length===1?{...recoveryOutput,summary:'private-value'.repeat(24),limitations:['a','b','c']}:recoveryOutput;
  return {state:'completed',model,content:JSON.stringify(output)};
 }});
 const result=await investigate('assess',recoveryContext,{timeoutMs:10000,signal:new AbortController().signal});
 assert.equal(requests.length,2);
 assert.equal(requests[1].immediateQuota,true);
 assert.equal(requests[1].pinnedModel,model);
 assert.ok(requests[1].timeoutMs<=8000);
 assert.doesNotMatch(requests[1].input,/private-value/);
 assert.deepEqual(result.diagnostics.validationErrors,[
  {path:'summary',code:'too_big',maximum:260,observedSize:312},
  {path:'limitations',code:'too_big',maximum:2,observedSize:3}
 ]);
 assert.equal(result.diagnostics.recoveryAttempt.status,'completed');
});

test('assessment continuation uses a verified child finding without redelegating',async()=>{
 const requests=[];
 const child={status:'completed',finding:{summary:'A connection error was observed.',references:['LOG-03']}};
 const investigate=createInvestigation({async reason(options){
  requests.push(options);
  if(requests.length===1){options.onDelegation(child);return {state:'iteration_limit',diagnostics:{model,observedIterations:3}};}
  return {state:'completed',model,content:JSON.stringify(recoveryOutput)};
 }});
 const result=await investigate('assess',recoveryContext,{timeoutMs:10000,signal:new AbortController().signal,onDelegation:()=>{}});
 assert.ok(requests[0].delegation);
 assert.equal(requests[1].delegation,undefined);
 assert.deepEqual(JSON.parse(requests[1].input).verifiedChild,child.finding);
 assert.equal(result.diagnostics.recoveryAttempt.kind,'continuation');
 assert.equal(result.diagnostics.observedIterations,3);
});

test('assessment recovery stops on quota exhaustion and never retries invented confidence',async()=>{
 let attempts=0;
 const investigate=createInvestigation({async reason(){
  attempts++;
  return attempts===1?{state:'completed',content:'{'}:{state:'quota_unavailable'};
 }});
 await assert.rejects(investigate('assess',recoveryContext,{timeoutMs:10000}),error=>error.code==='invalid_model_output'&&error.diagnostics.recoveryAttempt.status==='quota_unavailable');
 assert.equal(attempts,2);

 let invalidAttempts=0;
 const invalid=createInvestigation({async reason(){
  invalidAttempts++;
  return {state:'completed',content:JSON.stringify({...recoveryOutput,confidence:123})};
 }});
 await assert.rejects(invalid('assess',recoveryContext,{timeoutMs:10000}),error=>error.diagnostics.validationIssue==='unrecognized_keys');
 assert.equal(invalidAttempts,1);
});

test('a corrected assessment still rejects fabricated evidence',async()=>{
 let attempts=0;
 const investigate=createInvestigation({async reason(){
  attempts++;
  return {state:'completed',content:attempts===1?'invalid':JSON.stringify({...recoveryOutput,supporting:['LOG-99']})};
 }});
 await assert.rejects(investigate('assess',recoveryContext,{timeoutMs:10000}),error=>
  error.diagnostics.validationIssue==='unknown_or_conflicting_evidence'&&error.diagnostics.recoveryAttempt.status==='invalid_model_output');
 assert.equal(attempts,2);
});

test('terminal malformed child can be retried once on the same model with immediate quota',async()=>{
 const requests=[];
 const investigate=createInvestigation({async reason(options){
  requests.push(options);
  if(requests.length===1)return {state:'delegation_failed',diagnostics:{model,turnTerminal:true,delegationValidationIssue:'invalid_json'}};
  options.onDelegation({status:'completed',finding:{summary:'Observed connection error.',references:['LOG-03']}});
  return {state:'completed',model,content:JSON.stringify(recoveryOutput)};
 }});
 const result=await investigate('assess',recoveryContext,{timeoutMs:10000,signal:new AbortController().signal,onDelegation:()=>{}});
 assert.equal(requests.length,2);
 assert.equal(requests[1].pinnedModel,model);
 assert.equal(requests[1].immediateQuota,true);
 assert.equal(requests[1].iterationLimit,2);
 assert.equal(requests[1].delegation.payload,requests[0].delegation.payload);
 assert.equal(result.diagnostics.recoveryAttempt.kind,'child_correction');
});

test('unverified evidence never retries and child correction stops on quota exhaustion',async()=>{
 for(const issue of ['unknown_evidence','invalid_json']){
  let calls=0;
  const investigate=createInvestigation({async reason(){
   return ++calls===1?{state:'delegation_failed',diagnostics:{model,turnTerminal:true,delegationValidationIssue:issue}}:{state:'quota_unavailable'};
  }});
  await assert.rejects(investigate('assess',recoveryContext,{timeoutMs:10000,onDelegation:()=>{}}),error=>
   error.code==='delegation_failed'&&(issue==='unknown_evidence'||error.diagnostics.recoveryAttempt.status==='quota_unavailable'));
  assert.equal(calls,issue==='unknown_evidence'?1:2);
 }
});
