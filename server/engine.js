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
import {compileReport} from './reporting.js';

export const stages=[
 ['Alert received','Orchestrator'],['Investigation planning','Orchestrator'],['Log analysis','Log Detective'],['Metrics analysis','Metrics Analyst'],['Configuration inspection','Root Cause'],['Evidence correlation','Orchestrator'],['Root cause identification','Root Cause'],['Fix proposal','Fix and Test'],['Sandbox testing','Fix and Test'],['Human approval','Human operator'],['Remediation','Recovery and Verification'],['Recovery verification','Recovery and Verification'],['Report and memory update','Orchestrator']
];
const finished=['resolved','rejected','timed_out','escalated'];
const seeds=scenarios.map((s,index)=>({id:`HIST-00${index+1}`,title:s.title,scenario:s.id,service:s.service,severity:s.severity,synthetic:true,seeded:true,cause:s.cause,successfulFix:s.fix,attempts:[],audit:[],outcome:'resolved',lessons:`Validate ${s.key} before deployment.`}));
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export function createEngine(path=':memory:', baseDelay=650,narrate=null){
 const db=new DatabaseSync(path);
 db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS incidents(id TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS memory(id TEXT PRIMARY KEY, data TEXT NOT NULL);');
 const state=new Map(db.prepare('SELECT data FROM incidents ORDER BY rowid').all().map(row=>{const i=JSON.parse(row.data);return [i.id,i];}));
 const events=new EventEmitter();
 events.setMaxListeners(0);
 const timers=new Map();
 const memory=()=>[...db.prepare('SELECT data FROM memory ORDER BY rowid DESC').all().map(r=>JSON.parse(r.data)),...seeds];
 const matches=i=>memory().filter(m=>m.id!==i.id).map(m=>({...m,score:m.scenario===i.scenario?.id?100:m.service===i.service?70:m.severity===i.severity?25:0})).filter(m=>m.score>=70).sort((a,b)=>b.score-a.score).slice(0,4);
 function save(i){
  if(state.get(i.id)!==i)return;
  db.prepare('INSERT INTO incidents VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(i.id,JSON.stringify(i));
  events.emit('change',i.id);
 }
 function event(i,message,level='info'){
  i.timeline.push({id:randomUUID(),time:new Date().toISOString(),message,level});
  save(i);
 }
 async function step(i,index,input,run,instant=false){
  if(state.get(i.id)!==i)throw Error('Incident reset');
  const n=i.nodes[index];
  Object.assign(n,{status:'running',start:Date.now(),input,output:null,tools:[],error:null,duration:null});
  event(i,`${n.agent} · ${n.title}`);
  if(!instant)await delay(baseDelay*i.speed);
  if(state.get(i.id)!==i)throw Error('Incident reset');
  try{
   const result=run(n);
   n.output=result instanceof Promise?await result:result;
   if(state.get(i.id)!==i)throw Error('Incident reset');
   n.status='completed';
   return n.output;
  }catch(error){n.status='failed';n.error=error.message;throw error;}
  finally{n.duration=Date.now()-n.start;save(i);}
 }
 function finalize(i,status,summary){
  i.status=status;i.closedAt=new Date().toISOString();
  i.timeline.push({id:randomUUID(),time:i.closedAt,message:summary,level:status==='resolved'?'success':'warning'});
  i.report=compileReport(i,summary);
  const record={id:i.id,title:i.title,scenario:i.scenario.id,service:i.service,severity:i.severity,synthetic:true,seeded:false,cause:i.root?.summary,successfulFix:status==='resolved'?i.proposal?.summary:null,attempts:i.sandbox,audit:i.audit,outcome:status,lessons:i.report.lessons};
  db.exec('BEGIN IMMEDIATE');
  try{
   db.prepare('INSERT OR REPLACE INTO memory VALUES(?,?)').run(i.id,JSON.stringify(record));
   db.prepare('UPDATE incidents SET data=? WHERE id=?').run(JSON.stringify(i),i.id);
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  events.emit('change',i.id);
 }
 function fail(i,error){
  if(state.get(i.id)===i&&!finished.includes(i.status))finalize(i,'escalated',error.message);
 }
 function expire(i){
  if(i.status==='awaiting_approval'&&state.get(i.id)===i){
   timers.delete(i.id);
   i.audit.push({action:'timeout',time:new Date().toISOString(),proposalId:i.proposal.id});
   i.nodes[9].status='failed';i.nodes[9].error='Approval expired';
   finalize(i,'timed_out','Approval expired. No change was applied.');
  }
 }
 function schedule(i){
  clearTimeout(timers.get(i.id));
  timers.set(i.id,setTimeout(()=>expire(i),Math.max(0,i.deadline-Date.now())));
 }
 async function candidates(i,start){
  for(let index=start;index<3;index++){
   i.proposal=await step(i,7,{root:i.root.summary,candidate:index+1,feedback:i.audit.at(-1)?.note},()=>propose(i.scenario,index,randomUUID()));
   const result=await step(i,8,{proposal:i.proposal.summary,baseline:i.evidence.metrics.baseline},()=>sandbox(i.proposal,i.scenario,i.evidence,i.failure==='sandbox'||(i.failure==='candidate'&&index===0)));
   i.sandbox.push(result);
   if(!result.passed){event(i,'Sandbox rejected the candidate','warning');continue;}
   i.status='awaiting_approval';
   i.deadline=Date.now()+i.timeout*1000;
   Object.assign(i.nodes[9],{status:'waiting',start:Date.now(),input:{proposal:i.proposal.summary,deadline:new Date(i.deadline).toISOString()},output:null,duration:null});
   event(i,'Sandbox passed. Human approval requested.','warning');
   schedule(i);
   return;
  }
  finalize(i,'escalated','All available candidates failed safety checks or required reassessment. Escalated for manual review.');
 }
 async function investigate(i){
  await step(i,0,{service:i.service},n=>orchestrate(n.title,execute(i,n,'get_alert')));
  await step(i,1,{severity:i.severity},n=>orchestrate(n.title));
  const [logs,metrics]=await Promise.all([
   step(i,2,{service:i.service,window:'Since last deployment'},n=>{
    for(const query of [{query:''},{query:'',errorsOnly:true},{query:i.scenario.error,errorsOnly:true,after:i.evidence.configuration.deployedAt}]){
     try{return triage(execute(i,n,'search_logs',query),false);}catch{continue;}
    }
    return {...triage(execute(i,n,'read_log_file'),true),warning:'Log index unavailable after two retries. Fallback file contains partial evidence.'};
   }),
   step(i,3,{service:i.service,comparison:'Baseline versus incident'},n=>analyze(execute(i,n,'get_metrics')))
  ]);
  const configuration=await step(i,4,{service:i.service},n=>execute(i,n,'inspect_config'));
  await step(i,5,{references:[...logs.references,configuration.id,...metrics.references]},n=>orchestrate(n.title));
  const history=matches(i).map(({id,title,score,successfulFix})=>({id,title,score,successfulFix,influence:successfulFix?'Corroborated the signature and identified a historically successful candidate for testing.':'Corroborated the signature and supplied a prior unresolved outcome.'}));
  i.root=await step(i,6,{logReferences:logs.references,configuration,metrics,memory:history},async()=>{
   const root=diagnose({scenario:i.scenario,configuration,logs,metrics,matches:history});
   if(!narrate)return root;
   try{return {...root,modelNote:await narrate({root,metrics}),modelStatus:'Local Ollama note'};}
   catch{return {...root,modelStatus:'Ollama unavailable · deterministic fallback'};}
  });
  await candidates(i,0);
 }
 async function recover(i){
  const input={proposalId:i.proposal.id};
  await step(i,10,input,n=>({summary:'Approved simulated configuration applied',...execute(i,n,'apply_remediation',input)}));
  i.recovery=await step(i,11,{thresholds:{p95:300,error:1}},n=>{
   const first=execute(i,n,'verify_recovery');
   if(first.passed)return first;
   const rollback=execute(i,n,'rollback_remediation',input);
   const afterRollback=execute(i,n,'verify_recovery');
   return {...afterRollback,first,rollback,summary:'Verification failed. Synthetic snapshot restored and rechecked.'};
  });
  if(!i.recovery.passed){finalize(i,'escalated',i.recovery.summary);return;}
  await step(i,12,{verification:i.recovery.summary},n=>orchestrate(n.title));
  finalize(i,'resolved','Recovery verified. Incident resolved.');
 }
 function create({scenario='checkout',speed=1,failure='none',timeout=180}={}){
  const s=scenarios.find(item=>item.id===scenario);
  if(!s)throw Error('Unknown scenario');
  if([...state.values()].some(i=>i.service===s.service&&!finished.includes(i.status)))throw Error('This service already has an active incident');
  const now=Date.now();
  const records=evidence(s,now);
  const i={id:`INC-${randomUUID().slice(0,6).toUpperCase()}`,title:s.title,scenario:s,service:s.service,severity:s.severity,status:'investigating',speed,failure,timeout,createdAt:new Date(now).toISOString(),detectedAfterMs:1500,evidence:records,current:{...records.metrics.incident},liveConfiguration:s.bad,nodes:stages.map(([title,agent],id)=>({id,title,agent,status:'queued',tools:[]})),timeline:[],audit:[],sandbox:[]};
  state.set(i.id,i);
  event(i,`${s.service} breached its service-level objective`,'critical');
  void investigate(i).catch(error=>fail(i,error));
  return i;
 }
 function decide(id,{action,proposalId,note=''}){
  const i=state.get(id);
  if(!i)throw Error('Incident not found');
  if(i.status!=='awaiting_approval'||i.proposal.id!==proposalId)throw Error('Proposal is no longer pending');
  if(!['approve','reject','modify'].includes(action))throw Error('Invalid approval decision');
  if(Date.now()>=i.deadline){expire(i);throw Error('Approval expired');}
  if(!i.sandbox.at(-1)?.passed)throw Error('Sandbox must pass');
  clearTimeout(timers.get(id));timers.delete(id);
  const decision={action,proposalId,note,time:new Date().toISOString()};
  i.audit.push(decision);
  Object.assign(i.nodes[9],{status:'completed',output:{summary:action,decision},duration:Date.now()-i.nodes[9].start});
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
  return {incidents,services:health,memory:memory(),modelEnabled:!!narrate,latest:latest?.id,scenarios:scenarios.map(({id,title,service,severity})=>({id,title,service,severity})),baseline};
 }
 function reset(){
  for(const timer of timers.values())clearTimeout(timer);
  timers.clear();state.clear();db.exec('DELETE FROM incidents; DELETE FROM memory;');events.emit('change',null);
 }
 for(const i of state.values()){
  if(i.status==='awaiting_approval')schedule(i);
  else if(!finished.includes(i.status)){
   if(i.applied&&!i.rolledBack&&i.snapshot){
    i.status='remediating';
    const node=i.nodes[11];
    execute(i,node,'rollback_remediation',{proposalId:i.proposal.id});
   }
   finalize(i,'escalated','Server restarted during execution. Review the synthetic service state.');
  }
 }
 return {create,decide,snapshot,reset,events,get:id=>state.get(id),close(){for(const timer of timers.values())clearTimeout(timer);timers.clear();state.clear();db.close();}};
}
