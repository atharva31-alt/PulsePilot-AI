import {memoryNote,memorySearchQuery} from './native-memory.js';
import {DatabaseSync} from 'node:sqlite';
import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import {baseline,evidence,scenarios,services} from './scenarios.js';
import {orchestrate} from './agents/orchestrator.js';
import {triage} from './agents/log-detective.js';
import {analyze} from './agents/metrics-analyst.js';
import {diagnose} from './agents/root-cause.js';
import {propose,sandbox} from './agents/fix-test.js';
import {execute} from './tools.js';
import {compileReport,executionMode} from './reporting.js';
import {InvestigationFailure,initialReadPlan,investigationContext,publicDiagnosis,readStages} from './investigation.js';
import {reasoningBudget,memorySearchBudget} from './reasoning-budget.js';
import {operationBinding} from './native-approval.js';

export const stages=[
 ['Alert received','Orchestrator'],['Investigation planning','Orchestrator'],['Log analysis','Log Detective'],['Metrics analysis','Metrics Analyst'],['Configuration inspection','Root Cause'],['Evidence correlation','Orchestrator'],['Root cause identification','Root Cause'],['Fix proposal','Fix and Test'],['Sandbox testing','Fix and Test'],['Human approval','Human operator'],['Remediation','Recovery and Verification'],['Recovery verification','Recovery and Verification'],['Report and memory update','Orchestrator']
];
const finished=['resolved','rejected','timed_out','escalated'];
// Reconcile terminal snapshots from both current runs and older SQLite records.
function reconcileTerminalStages(i){
 const [, , , , , , , , sandbox, approval, remediation, recovery, reporting]=i.nodes;
 if(i.sandbox.length&&i.sandbox.every(run=>!run.passed))sandbox.status='failed';
 if(i.status==='rejected')approval.status='rejected';
 if(i.status==='timed_out')approval.status='timed_out';
 if(i.rolledBack)remediation.status='rolled_back';
 if(i.recovery?.first?.passed===false||i.recovery?.passed===false)recovery.status='failed';
 if(i.report){
  const pending=i.report.modelSummaryStatus==='pending'||i.memoryWrite?.status==='pending';
  Object.assign(reporting,{status:pending?'running':'completed',output:{summary:pending
   ?'Incident report available. Background report summary or memory update in progress.'
   :i.memoryWrite?.status==='verified'?'Incident report saved. Native memory write verified.'
   :'Incident report and Local SQLite memory saved.'}});
 }
 for(const node of i.nodes){
  if(node.id===12&&i.report)continue;
  if(node.status==='running')node.status='failed';
  if(!['queued','waiting','awaiting_approval'].includes(node.status))continue;
  const blocked=node.id>=9&&node.id<=11&&i.status!=='resolved';
  Object.assign(node,{status:blocked?'blocked':'skipped',output:{summary:blocked
   ?'A required safety check or approval did not succeed.'
   :'Incident ended before this stage was needed.'}});
 }
 if(i.report)i.report.stages=i.nodes.map(({id,title,status})=>({id,title,status}));
}
const seeds=scenarios.map((s,index)=>({id:`HIST-00${index+1}`,title:s.title,scenario:s.id,service:s.service,severity:s.severity,synthetic:true,seeded:true,cause:s.cause,successfulFix:s.fix,attempts:[],audit:[],outcome:'resolved',lessons:`Validate ${s.key} before deployment.`}));
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export function createEngine(path=':memory:', baseDelay=650,narrate=null,reason=null,budgetOptions,native=null,nativeMemory=null){
 const db=new DatabaseSync(path);
 db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS incidents(id TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS memory(id TEXT PRIMARY KEY, data TEXT NOT NULL);');
 const state=new Map(db.prepare('SELECT data FROM incidents ORDER BY rowid').all().map(row=>{const i=JSON.parse(row.data);return [i.id,i];}));
 const events=new EventEmitter();
 events.setMaxListeners(0);
 const timers=new Map();
 const modelRuns=new Map();
 const activeMs=i=>Math.max(0,Date.now()-Date.parse(i.createdAt)-(i.investigation?.approvalWaitMs||0));
 const memory=()=>[...db.prepare('SELECT data FROM memory ORDER BY rowid DESC').all().map(r=>JSON.parse(r.data)),...seeds];
 const matches=i=>memory().filter(m=>m.id!==i.id).map(m=>({...m,score:m.scenario===i.scenario?.id?100:m.service===i.service?70:m.severity===i.severity?25:0})).filter(m=>m.score>=70).sort((a,b)=>b.score-a.score).slice(0,4);
 function save(i){
  if(state.get(i.id)!==i)return;
  if(finished.includes(i.status))reconcileTerminalStages(i);
  db.prepare('INSERT INTO incidents VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(i.id,JSON.stringify(i));
  events.emit('change',i.id);
 }
 function event(i,message,level='info'){
  i.timeline.push({id:randomUUID(),time:new Date().toISOString(),message,level});
  save(i);
 }
 async function step(i,index,input,run,instant=false,{fallback=false,passed}={}){
  if(state.get(i.id)!==i)throw Error('Incident reset');
  const n=i.nodes[index];
  Object.assign(n,{status:'running',start:Date.now(),input,output:null,tools:[],error:null,duration:null,source:null,model:null});
  event(i,`${n.agent} · ${n.title}`);
  if(!instant)await delay(baseDelay*(modelRuns.has(i.id)||i.approvalMode==='native'?Math.min(i.speed,1):i.speed));
  if(state.get(i.id)!==i)throw Error('Incident reset');
  try{
   const result=run(n);
   n.output=result instanceof Promise?await result:result;
   if(state.get(i.id)!==i)throw Error('Incident reset');
   n.status=passed&&!passed(n.output)?'failed':'completed';
   return n.output;
  }catch(error){n.status=fallback&&error.code?'running':'failed';n.error=fallback&&error.code?null:error.message;throw error;}
  finally{n.duration=Date.now()-n.start;save(i);}
 }
 async function writeMemory(i,record){
  const {key,text,finding}=memoryNote(i);
  const result=await nativeMemory('memory_add',{content:text},budgetOptions?.memoryWriteTimeoutMs??20000);
  if(state.get(i.id)!==i)return;
  record.nativeMemory={...result,key,finding};
  db.prepare('UPDATE memory SET data=? WHERE id=?').run(JSON.stringify(record),i.id);
  i.memoryWrite=record.nativeMemory;
  i.report.memoryWrite=i.memoryWrite;
  event(i,result.status==='verified'?'TrueForge Memory · write accepted; indexing is asynchronous':'Incident Memory · Local SQLite write retained');
 }
 async function readMemory(i){
  const history=memory().filter(m=>m.scenario===i.scenario.id&&m.service===i.service&&!m.seeded);
  const local=history.slice(0,4).map(m=>({incidentId:m.id,service:m.service,priorOutcome:m.outcome,createdAt:m.createdAt}));
  const candidates=history.filter(m=>m.nativeMemory?.status==='verified'&&m.nativeMemory.key).slice(0,4);
  if(!candidates.length){
   i.memoryRead={status:'fallback',source:'Local SQLite',reason:'no_matching_native_writes',related:local};
   return local;
  }
  const {timeoutMs}=memorySearchBudget(activeMs(i),budgetOptions);
  if(timeoutMs<500){
   i.memoryRead={status:'fallback',source:'Local SQLite',reason:'investigation_budget_exhausted',related:local};
   return local;
  }
  const {keys,...receipt}=await nativeMemory('memory_search',{query:memorySearchQuery(i,candidates),limit:12},timeoutMs);
  const matchStart=performance.now();
  if(state.get(i.id)!==i)return [];
  const related=receipt.status==='verified'?candidates.filter(m=>keys?.includes(m.nativeMemory.key)&&m.nativeMemory.sessionId!==receipt.sessionId)
   .map(m=>({incidentId:m.id,service:m.service,priorOutcome:m.outcome,key:m.nativeMemory.key,createdAt:m.createdAt,finding:m.nativeMemory.finding})):[];
  i.memoryRead={...receipt,timings:{...receipt.timings,matchMs:Math.round(performance.now()-matchStart)},source:related.length?'TrueForge':'Local SQLite',related:related.length?related:local,
   ...(related.length?{}:{status:'fallback',reason:receipt.reason||(keys?.length?'unmatched_signature':'missing_signature_key')})};
  event(i,related.length?'TrueForge Memory · related incident matched':'Incident Memory · Local SQLite fallback');
  return related.length?related:local;
 }
 function finalize(i,status,summary){
  i.status=status;i.closedAt=new Date().toISOString();
  i.timeline.push({id:randomUUID(),time:i.closedAt,message:summary,level:status==='resolved'?'success':'warning'});
  if(i.investigation)i.investigation.workflowMs=activeMs(i);
  const run=modelRuns.get(i.id);
  if(i.investigation?.mode==='trueforge'&&!run)i.investigation.mode='hybrid';
  i.report=compileReport(i,summary);
  if(['trueforge','hybrid'].includes(i.investigation?.mode))i.report.modelSummaryStatus=run?'pending':'deterministic_fallback';
  const nativePending=!!(nativeMemory&&run&&state.get(i.id)===i&&!i.memoryWrite);
  if(nativePending){
   i.memoryWrite={status:'pending'};
   i.report.memoryWrite=i.memoryWrite;
  }
  reconcileTerminalStages(i);
  const record={id:i.id,createdAt:i.closedAt,title:i.title,scenario:i.scenario.id,service:i.service,severity:i.severity,synthetic:true,seeded:false,cause:i.root?.summary,successfulFix:status==='resolved'?i.proposal?.summary:null,attempts:i.sandbox,audit:i.audit,outcome:status,lessons:i.report.lessons};
  db.exec('BEGIN IMMEDIATE');
  try{
   db.prepare('INSERT OR REPLACE INTO memory VALUES(?,?)').run(i.id,JSON.stringify(record));
   db.prepare('UPDATE incidents SET data=? WHERE id=?').run(JSON.stringify(i),i.id);
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  events.emit('change',i.id);
  const report=i.report.modelSummaryStatus==='pending'?summarize(i):Promise.resolve();
  void report.finally(()=>modelRuns.delete(i.id)).then(()=>{
   if(nativePending&&state.get(i.id)===i)return writeMemory(i,record);
  }).catch(()=>{if(state.get(i.id)===i&&i.memoryWrite?.status==='pending'){i.memoryWrite={status:'fallback',reason:'memory_write_interrupted'};i.report.memoryWrite=i.memoryWrite;event(i,'Incident Memory · background operation failed','warning');}});
 }
 function endApprovalWait(i){
  if(i.investigation&&i.approvalStartedAt!=null){
   i.investigation.approvalWaitMs+=Math.max(0,Math.min(Date.now(),i.deadline)-i.approvalStartedAt);
  }
  delete i.approvalStartedAt;
 }
 function fail(i,error){
  if(state.get(i.id)===i&&!finished.includes(i.status))finalize(i,'escalated',error.message);
 }
 function revoke(i){
  if(i.nativeApproval?.sessionId&&native)void native.decide(i.nativeApproval,i.nativeApproval.proposalId,'deny',2500,()=>false)
   .catch(()=>native.cancel(i.nativeApproval)).catch(()=>{});
 }
 function expire(i){
  if(['awaiting_approval','approving'].includes(i.status)&&state.get(i.id)===i){
   clearTimeout(timers.get(i.id));timers.delete(i.id);
   endApprovalWait(i);
   if(i.nativeApproval)i.nativeApproval.status='expired';
   i.audit.push({action:'timeout',time:new Date().toISOString(),proposalId:i.proposal.id,
    source:i.approvalMode||'local',approvalId:i.nativeApproval?.approvalId});
   Object.assign(i.nodes[9],{status:'timed_out',error:'Approval expired',duration:Date.now()-i.nodes[9].start});
   finalize(i,'timed_out','Approval expired. No change was applied.');
   revoke(i);
  }
 }
 function schedule(i){
  clearTimeout(timers.get(i.id));
  timers.set(i.id,setTimeout(()=>expire(i),Math.max(0,i.deadline-Date.now())));
 }
 async function model(i,stage,context){
  const run=modelRuns.get(i.id);
  const elapsed=()=>activeMs(i);
  const budget=reasoningBudget(stage,elapsed(),budgetOptions);
  const started=performance.now();
  const trace={stage,startedAt:new Date().toISOString(),timeoutMs:budget.timeoutMs,budgetAtStartMs:budget.remainingMs,status:'running'};
  (i.investigation.modelCalls??=[]).push(trace);
  let response;
  try{
   if(!run||budget.timeoutMs<500)throw Object.assign(Error('Reasoning budget exhausted'),{code:'time_budget'});
   event(i,`TrueForge · ${stage} · ${(budget.timeoutMs/1000).toFixed(1)} s timeout`);
   response=await reason(stage,context,{signal:run.signal,timeoutMs:budget.timeoutMs,
    onDelegation:stage==='assess'&&budgetOptions?.nativeSubagents?child=>{
     if(state.get(i.id)!==i)return;
     (i.investigation.delegations??=[]);
     const children=i.investigation.delegations;
     const index=children.findIndex(item=>item.threadId===child.threadId);
     if(index<0)children.push(child);else children[index]=child;
     event(i,`TrueForge · ${child.name} · ${child.status}`);
    }:undefined});
   if(state.get(i.id)!==i)throw Error('Incident reset');
   Object.assign(trace,response.diagnostics,{status:'completed'});
  }catch(error){
   Object.assign(trace,error.diagnostics,{status:error.code||'model_error'});
   if(error.code==='timeout'||error.code==='time_budget')event(i,`TrueForge ${stage} · ${error.code==='timeout'?'timed out':'budget exhausted'}`,'warning');
   throw error;
  }finally{
   trace.elapsedMs=Math.round(performance.now()-started);
   trace.remainingMs=reasoningBudget(stage,elapsed(),budgetOptions).remainingMs;
   save(i);
  }
  const {model,sessionId,turnId,output}=response;
  i.investigation.model=model;
  i.investigation.decisions.push({stage,model,sessionId,turnId,output});
  event(i,`TrueForge response validated · ${stage}`);
  return response;
 }
 async function summarize(i){
  const context={
   outcome:i.status,workflowSummary:i.report.summary,severity:i.severity,service:i.service,
   diagnosis:i.root&&{summary:i.root.summary,certainty:i.root.certainty,limitations:i.root.limitations,references:i.root.references},
   proposal:i.proposal&&{strategy:i.proposal.strategy,summary:i.proposal.summary,executed:!!i.applied,rolledBack:!!i.rolledBack},
   decisions:i.audit.map(({action,time})=>({action,time})),
   recovery:i.recovery&&{passed:i.recovery.passed,summary:i.recovery.summary},
   metrics:{p95Ms:{before:i.report.before.p95,after:i.report.after.p95},errorPercent:{before:i.report.before.error,after:i.report.after.error}},
   evidenceIds:i.root?.references||[]
  };
  try{
   const {output,model:modelName}=await step(i,12,context,n=>model(i,'report',context).then(result=>{
    n.source='TrueForge';
    n.model=result.model;
    return result;
   }),true);
   Object.assign(i.report,{modelSummary:output.summary,modelRemainingRisks:output.remainingRisks,modelReferences:output.references,model:modelName,modelSummaryStatus:'generated'});
  }catch(error){
   if(state.get(i.id)!==i)return;
   i.investigation.mode='hybrid';
   i.report.modelSummaryStatus='deterministic_fallback';
   i.report.modelSummaryFailure=error.code||'model_error';
   event(i,'Report summary · deterministic fallback','warning');
  }
  i.investigation.reportReadyMs=activeMs(i);
  i.report.investigation={...i.investigation};
  i.report.executionMode=executionMode(i.investigation);
  save(i);
 }
 async function investigateWithModel(i){
  const observations=[];
  const failures=[];
  const attempted=[];
  const context=()=>investigationContext(i,observations,failures,attempted);
  const modelStep=(index,stage,input)=>step(i,index,input,async n=>{
   const result=await model(i,stage,input);
   n.source='TrueForge';n.model=result.model;
   return result.output;
  },true,{fallback:true});
  const read=(entry,n)=>{
   attempted.push(entry.name);
   try{
    const records=execute(i,n,entry.name,entry.name==='search_logs'?{query:entry.query}:{});
    if(entry.name==='search_logs'&&!entry.query)attempted.push('read_log_file');
    observations.push({tool:entry.name,records:Array.isArray(records)?records.slice(0,16):[records]});
    return {summary:`${entry.name} completed`,references:(Array.isArray(records)?records:[records]).map(record=>record.id)};
   }catch{
    failures.push({tool:entry.name,error:'Synthetic read failed'});
    event(i,`Investigation read failed · ${entry.name}`,'warning');
    return {summary:`${entry.name} failed`,references:[]};
   }
  };
  await step(i,0,{service:i.service},n=>orchestrate(n.title,execute(i,n,'get_alert')));
  const plan=budgetOptions?.modelPlanning
   ?await modelStep(1,'plan',context())
   :await step(i,1,{service:i.service},()=>initialReadPlan,true);
  const groups=new Map();
  for(const entry of plan.tools){
   const index=readStages[entry.name];
   if(!groups.has(index))groups.set(index,[]);
   groups.get(index).push(entry);
  }
  await Promise.all([...groups].map(([index,entries])=>step(i,index,{tools:entries},n=>{
   const results=entries.map(entry=>read(entry,n));
   return {summary:results.map(item=>item.summary).join(' · '),references:results.flatMap(item=>item.references)};
  },true)));
  const historical=nativeMemory?await readMemory(i):[];
  const assessmentContext={...context(),historical};
  const assessBudget=reasoningBudget('assess',activeMs(i),budgetOptions).timeoutMs;
  const allowFollowUp=Object.keys(assessmentContext.availableTools).length>0&&reasoningBudget('conclude',activeMs(i)+assessBudget,budgetOptions).timeoutMs>=10000;
  const assessment=await modelStep(6,'assess',{...assessmentContext,finalOnly:!allowFollowUp});
  if(historical.length){i.memoryRead.includedInAssessment=true;save(i);}
  let finding=assessment;
  if(assessment.type==='follow_up'){
   const seen=new Set(observations.flatMap(item=>item.records.map(record=>record.id)));
   await step(i,5,{plan:assessment},n=>{
    const results=assessment.tools.map(entry=>read(entry,n));
    return {summary:results.map(item=>item.summary).join(' · '),references:results.flatMap(item=>item.references)};
   },true);
   if(!observations.some(item=>item.records.some(record=>!seen.has(record.id))))throw new InvestigationFailure('no_new_evidence');
   if(reasoningBudget('conclude',activeMs(i),budgetOptions).timeoutMs<10000)throw new InvestigationFailure('time_budget');
   finding=await modelStep(6,'conclude',context());
  }
  i.investigation.mode='trueforge';
  i.root=publicDiagnosis(finding,i.investigation.model);
  i.nodes[6].output={...i.root,summary:finding.summary};
  for(const index of [2,3,4,5]){
   if(i.nodes[index].status==='queued')Object.assign(i.nodes[index],{status:'skipped',output:{summary:'No read was selected for this stage.'}});
  }
  save(i);
  if(!finding.remediation){
   finalize(i,'escalated','No evidence-backed remediation was selected. Manual review required.');
   return;
  }
  i.modelRemediation=finding.remediation;
  i.candidateOrder=[finding.remediation.strategy,...['direct','staged','snapshot'].filter(name=>name!==finding.remediation.strategy)];
  await candidates(i,0);
 }
 async function candidates(i,start){
  for(let index=start;index<3;index++){
   if(index>0&&i.investigation?.mode==='trueforge')i.investigation.mode='hybrid';
   i.proposal=await step(i,7,{root:i.root.summary,candidate:index+1,feedback:i.audit.at(-1)?.note},()=>{
    const strategy=i.candidateOrder?.[index];
    const recommendation=index===0?i.modelRemediation:null;
    const proposal=propose(i.scenario,index,randomUUID(),strategy);
    if(strategy)Object.assign(proposal,{
     summary:`Restore previous ${i.evidence.configuration.key} · ${strategy}`,
     key:i.evidence.configuration.key,value:i.evidence.configuration.previous
    });
    return recommendation?{...proposal,source:'TrueForge',reason:recommendation.reason,cautions:recommendation.cautions,references:recommendation.references}:proposal;
   });
   const result=await step(i,8,{proposal:i.proposal.summary,baseline:i.evidence.metrics.baseline},()=>{
    const result=sandbox(i.proposal,i.scenario,i.evidence,i.failure==='sandbox'||(i.failure==='candidate'&&index===0));
    i.sandbox.push(result);
    return result;
   },false,{passed:result=>result.passed});
   if(!result.passed){event(i,'Sandbox rejected the candidate','warning');continue;}
   if(i.approvalMode==='native'){
    i.nativeApproval={proposalId:i.proposal.id,binding:operationBinding(i),status:'requesting'};
    event(i,'Requesting native TrueForge approval');
    try{
     const remaining=reasoningBudget('conclude',activeMs(i),budgetOptions).timeoutMs;
     if(remaining<1000)throw Error('No active time remains to request native approval');
     const request=await native.begin(i.proposal.id,remaining);
     if(state.get(i.id)!==i){await native.cancel(request);return;}
     Object.assign(i.nativeApproval,request,{status:'pending',requestSchedulerWaitMs:request.schedulerWaitMs});
     event(i,`TrueForge tool.approval_required · ${request.approvalId}`,'warning');
    }catch{
     if(state.get(i.id)!==i)return;
     i.nativeApproval.status='failed';
     i.nodes[9].status='failed';i.nodes[9].error='Native request could not be verified';
     finalize(i,'escalated','TrueForge native approval could not be opened. No remediation was applied.');
     return;
    }
   }
   i.status='awaiting_approval';
   i.approvalStartedAt=Date.now();
   i.deadline=i.approvalStartedAt+i.timeout*1000;
   Object.assign(i.nodes[9],{status:'awaiting_approval',start:Date.now(),input:{proposal:i.proposal.summary,deadline:new Date(i.deadline).toISOString(),source:i.approvalMode,approvalId:i.nativeApproval?.approvalId},output:null,duration:null});
   event(i,'Sandbox passed. Human approval requested.','warning');
   schedule(i);
   return;
  }
  finalize(i,'escalated','All available candidates failed safety checks or required reassessment. Escalated for manual review.');
 }
 async function investigate(i){
  if(!modelRuns.has(i.id))return investigateLocally(i);
  try{await investigateWithModel(i);}
  catch(error){
   if(state.get(i.id)!==i)return;
   if(!error.code)throw error;
   i.investigation.mode=i.investigation.decisions.length?'hybrid':'fallback';
   i.investigation.fallbackReason=error.code;
   if(budgetOptions?.nativeSubagents)i.investigation.delegationFallback=error.code;
   event(i,`${i.investigation.mode==='hybrid'?'Deterministic continuation':'Deterministic fallback'} · ${error.code}`,'warning');
   await investigateLocally(i,true);
  }
 }
 async function investigateLocally(i,resume=false){
  const calls=resume?i.nodes.flatMap(node=>node.tools):[];
  const saved=(...names)=>calls.filter(call=>call.status==='ok'&&names.includes(call.name));
  const readLogs=saved('search_logs','read_log_file');
  const savedLogs=triage([...new Map(readLogs.flatMap(call=>call.output).map(log=>[log.id,log])).values()],
   !readLogs.some(call=>call.name==='search_logs')&&readLogs.some(call=>call.name==='read_log_file'));
  const savedMetrics=saved('get_metrics').at(-1)?.output;
  const savedConfiguration=saved('inspect_config').at(-1)?.output;
  const source=i.investigation.mode==='hybrid'?'Deterministic continuation':null;
  const resumedRead=(index,input,run)=>{
   const previousTools=resume?i.nodes[index].tools:[];
   return step(i,index,input,node=>{
    node.tools.push(...previousTools);
    return run(node);
   });
  };
  if(i.nodes[0].status!=='completed')await step(i,0,{service:i.service},n=>orchestrate(n.title,execute(i,n,'get_alert')));
  if(i.nodes[1].status!=='completed')await step(i,1,{severity:i.severity},n=>orchestrate(n.title));
  if(source)event(i,`Reusing validated evidence · ${[...new Set([...savedLogs.references,savedMetrics?.id,savedConfiguration?.id].filter(Boolean))].join(', ')||'no stored reads'}`);
  const [logs,metrics]=await Promise.all([
   readLogs.length&&savedLogs.errors.length?savedLogs:resumedRead(2,{service:i.service,window:'Since last deployment'},n=>{
    if(!resume||!calls.some(call=>call.name==='search_logs'&&call.status==='error')){
     for(const query of [{query:''},{query:'',errorsOnly:true},{query:i.scenario.error,errorsOnly:true,after:i.evidence.configuration.deployedAt}]){
      try{return triage(execute(i,n,'search_logs',query),false);}catch{continue;}
     }
    }
    const previous=readLogs.find(call=>call.name==='read_log_file');
    return {...triage(previous?.output||execute(i,n,'read_log_file'),true),warning:'Fallback file contains partial evidence.'};
   }),
   savedMetrics?analyze(savedMetrics):resumedRead(3,{service:i.service,comparison:'Baseline versus incident'},n=>analyze(execute(i,n,'get_metrics')))
  ]);
  const configuration=savedConfiguration||await resumedRead(4,{service:i.service},n=>execute(i,n,'inspect_config'));
  if(i.nodes[5].status==='queued')await step(i,5,{references:[...logs.references,configuration.id,...metrics.references]},n=>orchestrate(n.title));
  const history=matches(i).map(({id,title,score,successfulFix})=>({id,title,score,successfulFix,influence:successfulFix?'Corroborated the signature and identified a historically successful candidate for testing.':'Corroborated the signature and supplied a prior unresolved outcome.'}));
  i.root=await step(i,6,{logReferences:logs.references,configuration,metrics,memory:history},async n=>{
   if(source)n.source=source;
   const root=diagnose({scenario:i.scenario,configuration,logs,metrics,matches:history});
   if(!narrate||resume)return source?{...root,source,modelStatus:source}:root;
   try{return {...root,modelNote:await narrate({root,metrics}),modelStatus:'Local Ollama note'};}
   catch{return {...root,modelStatus:'Ollama unavailable · deterministic fallback'};}
  });
  if(resume&&(configuration.current!==i.scenario.bad||!logs.errors.some(log=>log.message===i.scenario.error&&log.time>configuration.deployedAt))){
   finalize(i,'escalated','Retained evidence does not support the synthetic rollback. Manual review required.');
   return;
  }
  await candidates(i,0);
 }
 async function recover(i){
  const input={proposalId:i.proposal.id};
  await step(i,10,input,n=>({summary:'Approved simulated configuration applied',...execute(i,n,'apply_remediation',input)}));
  i.recovery=await step(i,11,{thresholds:{p95:300,error:1}},n=>{
   const first=execute(i,n,'verify_recovery');
   if(first.passed)return first;
   let rollback;
   try{rollback=execute(i,n,'rollback_remediation',input);}
   catch{return {...first,first,rollbackAttempted:true,summary:'Recovery verification failed. Snapshot restoration could not be verified. Manual intervention is required.'};}
   const afterRollback=execute(i,n,'verify_recovery');
   return {...afterRollback,passed:false,first,rollback,rollbackAttempted:true,
    summary:rollback.intact
     ?'Recovery verification failed. The synthetic snapshot was restored and verified. Manual intervention is required.'
     :'Recovery verification failed. Snapshot restoration could not be verified. Manual intervention is required.'};
  },false,{passed:result=>result.passed});
  if(!i.recovery.passed){finalize(i,'escalated',i.recovery.summary);return;}
  finalize(i,'resolved','Recovery verified. Incident resolved.');
 }
 function create({scenario='checkout',speed=1,failure='none',timeout=180,approvalMode=native?'native':'local'}={}){
  if(approvalMode==='native'&&!native)throw Error('Native TrueForge approval is disabled');
  const s=scenarios.find(item=>item.id===scenario);
  if(!s)throw Error('Unknown scenario');
  if([...state.values()].some(i=>i.service===s.service&&!finished.includes(i.status)))throw Error('This service already has an active incident');
  const now=Date.now();
  const records=evidence(s,now);
  const i={id:`INC-${randomUUID().slice(0,6).toUpperCase()}`,title:s.title,scenario:s,service:s.service,severity:s.severity,status:'investigating',speed,failure,timeout,createdAt:new Date(now).toISOString(),detectedAfterMs:1500,evidence:records,current:{...records.metrics.incident},liveConfiguration:s.bad,nodes:stages.map(([title,agent],id)=>({id,title,agent,status:'queued',tools:[]})),timeline:[],audit:[],sandbox:[]};
  i.approvalMode=approvalMode;
  const useReasoning=reason&&!(native&&approvalMode==='local');
  i.investigation={mode:useReasoning?'pending':'deterministic',approvalWaitMs:0,decisions:[],modelCalls:[]};
  if(useReasoning)modelRuns.set(i.id,new AbortController());
  state.set(i.id,i);
  event(i,`${s.service} breached its service-level objective`,'critical');
  void investigate(i).catch(error=>fail(i,error));
  return i;
 }
 function decide(id,{action,proposalId,approvalId,note=''}){
  const i=state.get(id);
  if(!i)throw Error('Incident not found');
  if(i.status!=='awaiting_approval'||i.proposal.id!==proposalId)throw Error('Proposal is no longer pending');
  if(!['approve','reject','modify'].includes(action))throw Error('Invalid approval decision');
  if(Date.now()>=i.deadline){expire(i);throw Error('Approval expired');}
  if(!i.sandbox.at(-1)?.passed||i.sandbox.at(-1)?.proposal.id!==proposalId)throw Error('Sandbox must pass');
  if((i.approvalMode||'local')==='native'){
   const request=i.nativeApproval;
   if(!native||request?.status!=='pending'||request.approvalId!==approvalId||request.proposalId!==proposalId||request.binding!==operationBinding(i))
    throw Error('Native approval ID or tested operation does not match');
   return decideNative(i,action,note);
  }
  return completeDecision(i,{action,proposalId,note,time:new Date().toISOString(),source:'local'});
 }
 async function decideNative(i,action,note){
  const request=i.nativeApproval;
  const decision={action,proposalId:request.proposalId,note,time:new Date().toISOString(),source:'native',approvalId:request.approvalId,toolCallId:request.toolCallId};
  i.status='approving';
  request.status='submitting';
  request.intent=action==='approve'?'allow':'deny';
  endApprovalWait(i);
  event(i,`Submitting ${action} to TrueForge · ${request.approvalId}`);
  try{
   const remaining=Math.min(i.deadline-Date.now(),reasoningBudget('conclude',activeMs(i),budgetOptions).timeoutMs);
   if(remaining<1)throw Error('Native approval deadline elapsed');
   const verified=await native.decide(request,request.proposalId,request.intent,remaining,()=>!!request.receiptAt);
   if(state.get(i.id)!==i||i.status!=='approving')throw Error('Native approval is no longer active');
   if(Date.now()>=i.deadline){expire(i);throw Error('Native approval expired');}
   if(request.binding!==operationBinding(i)||(action==='approve'&&!request.receiptAt))throw Error('Tested operation changed');
   Object.assign(request,verified,{status:action==='approve'?'approved':'denied',decisionSchedulerWaitMs:verified.schedulerWaitMs});
   return completeDecision(i,{...decision,...verified,receiptAt:request.receiptAt});
  }catch{
   if(state.get(i.id)===i&&i.status==='approving'){
    clearTimeout(timers.get(i.id));timers.delete(i.id);
    request.status='failed';
    i.audit.push({...decision,action:'failed',requestedAction:action});
    i.nodes[9].status='failed';i.nodes[9].error='Native decision could not be verified';
    finalize(i,'escalated','TrueForge native approval could not be verified. No remediation was applied.');
    revoke(i);
   }
   throw Error('TrueForge native approval could not be verified');
  }
 }
 function receiveApprovalReceipt(operationId){
  const i=[...state.values()].find(item=>item.status==='approving'&&item.proposal?.id===operationId);
  const request=i?.nativeApproval;
  if(!request||request.status!=='submitting'||request.intent!=='allow'||request.receiptAt||
     request.proposalId!==operationId||Date.now()>=i.deadline||request.binding!==operationBinding(i))return false;
  request.receiptAt=new Date().toISOString();
  event(i,`TrueForge gated tool receipt · ${request.toolCallId}`);
  return true;
 }
 function completeDecision(i,decision){
  const {action}=decision;
  clearTimeout(timers.get(i.id));timers.delete(i.id);
  endApprovalWait(i);
  i.audit.push(decision);
  Object.assign(i.nodes[9],{status:action==='reject'?'rejected':'completed',output:{summary:action,decision},duration:Date.now()-i.nodes[9].start});
  if(decision.source==='native')event(i,`TrueForge ${decision.decisionRecord==='continuation_turn'?'continuation decision':'user.tool_approval'} · ${decision.decisionId}`,'success');
  if(action==='reject')finalize(i,'rejected','Operator rejected the proposal. No change was applied.');
  if(action==='modify'){
   i.status='investigating';
   event(i,'Operator requested a revised proposal');
   void candidates(i,i.proposal.candidate+1).catch(error=>fail(i,error));
  }
  if(action==='approve'){
   i.status='remediating';
   event(i,'Operator approved the tested proposal','success');
   void recover(i).catch(error=>fail(i,error));
  }
  return i;
 }
 function snapshot(){
  const incidents=[...state.values()].reverse();
  const latest=incidents[0];
  const now=Date.now();
  const windowMs=3600000;
  const health=services.map(name=>{
   const history=incidents.filter(i=>i.service===name);
   const incident=history[0];
   let since=null;
   let downtime=0;
   for(const record of history.reverse()){
    since??=Date.parse(record.createdAt);
    if(record.status!=='resolved')continue;
    downtime+=Math.max(0,Date.parse(record.restoredAt||record.closedAt)-Math.max(since,now-windowMs));
    since=null;
   }
   if(since!==null)downtime+=now-Math.max(since,now-windowMs);
   return {name,status:incident&&incident.status!=='resolved'?(incident.severity==='CRITICAL'?'Critical':'Degraded'):'Operational',metrics:incident?.current||baseline,uptime:100*(1-downtime/windowMs)};
  });
  const nativeApprovalStatus=!native?'disabled':incidents.some(i=>i.audit.some(a=>a.source==='native'&&a.action==='approve'&&a.decisionId&&a.receiptAt))?'verified':'unverified';
  return {incidents,services:health,nativeApprovalStatus,nativeMemoryStatus:!nativeMemory?'disabled':incidents.some(i=>i.memoryRead?.source==='TrueForge')?'verified':'unverified',nativeSubagentsStatus:!budgetOptions?.nativeSubagents?'disabled':incidents.some(i=>i.investigation?.delegations?.some(child=>child.status==='completed'))?'verified':'unverified',memory:memory(),modelEnabled:!!narrate,trueForgeInvestigationEnabled:!!reason,latest:latest?.id,scenarios:scenarios.map(({id,title,service,severity})=>({id,title,service,severity})),baseline};
 }
 function reset(){
  for(const timer of timers.values())clearTimeout(timer);
  for(const run of modelRuns.values())run.abort();
  const pending=[...state.values()].filter(i=>['approving','awaiting_approval'].includes(i.status)&&i.approvalMode==='native');
  modelRuns.clear();timers.clear();state.clear();db.exec('DELETE FROM incidents; DELETE FROM memory;');events.emit('change',null);
  for(const i of pending)revoke(i);
 }
 for(const i of state.values()){
  if(['awaiting_approval','approving'].includes(i.status)&&i.approvalMode==='native'){
   endApprovalWait(i);
   if(i.nativeApproval)i.nativeApproval.status='cancelled';
   i.audit.push({action:'cancelled',time:new Date().toISOString(),proposalId:i.proposal.id,source:'native',approvalId:i.nativeApproval?.approvalId});
   i.nodes[9].status='failed';i.nodes[9].error='Native approval invalidated by restart';
   finalize(i,'escalated','PulsePilot restarted during native approval. The request was invalidated.');
   revoke(i);
  }else if(i.status==='awaiting_approval'){
   i.nodes[9].status='awaiting_approval';
   schedule(i);
  }else if(!finished.includes(i.status)){
   let summary='Server restarted during execution. Review the synthetic service state.';
   if(i.applied&&!i.rolledBack&&i.snapshot){
    i.status='remediating';
    const node=i.nodes[11];
    let rollback;
    try{rollback=execute(i,node,'rollback_remediation',{proposalId:i.proposal.id});}catch{}
    summary=rollback?.intact
     ?'Server restarted during execution. The synthetic snapshot was restored and verified. Manual intervention is required.'
     :'Server restarted during execution. Snapshot restoration could not be verified. Manual intervention is required.';
    node.status='failed';
    i.recovery={passed:false,rollbackAttempted:true,rollback,summary};
   }
   finalize(i,'escalated',summary);
  }else if(i.report?.modelSummaryStatus==='pending'||i.memoryWrite?.status==='pending'){
   if(i.report.modelSummaryStatus==='pending'){
    i.report.modelSummaryStatus='deterministic_fallback';
    i.report.modelSummaryFailure='server_restart';
    if(i.investigation?.mode==='trueforge')i.investigation.mode='hybrid';
   }
   if(i.memoryWrite?.status==='pending'){
    i.memoryWrite={status:'fallback',reason:'memory_write_interrupted'};
    i.report.memoryWrite=i.memoryWrite;
   }
   i.report.executionMode=executionMode(i.investigation);
   save(i);
  }else reconcileTerminalStages(i);
 }
 return {create,decide,receiveApprovalReceipt,snapshot,reset,events,hasActiveIncident:()=>modelRuns.size>0||[...state.values()].some(i=>!finished.includes(i.status)),get:id=>state.get(id),close(){for(const run of modelRuns.values())run.abort();modelRuns.clear();for(const timer of timers.values())clearTimeout(timer);timers.clear();state.clear();db.close();}};
}
