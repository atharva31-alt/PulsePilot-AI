import {createMonitoring,serviceAction,serviceInput} from './monitoring.js';
import {liveDiagnosis} from './live-diagnosis.js';
import express from 'express';
import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import {parseArgs} from 'node:util';
import {mkdirSync,existsSync} from 'node:fs';
import PDFDocument from 'pdfkit';
import {createEngine} from './engine.js';
import {scenarios} from './scenarios.js';
import {localNarrator} from './local-model.js';
import {createTrueForgeAdapter} from './trueforge.js';
import {executionMode} from './reporting.js';
import {createNativeApproval,mountApprovalBridge,nativeApprovalSettings} from './native-approval.js';
import {createNativeMemory} from './native-memory.js';
import {createInvestigation} from './investigation.js';
import {dashboardAuthentication} from './dashboard-auth.js';
import {createPublicDemo,publicDemoConfig} from './public-demo.js';
try{process.loadEnvFile();}catch(error){if(error.code!=='ENOENT')throw error;}
const {values:cli}=parseArgs({options:{port:{type:'string'},host:{type:'string'},strictPort:{type:'boolean'}}});
const port=Number(cli.port||process.env.PORT||5173);
const host=cli.host||process.env.HOST||'127.0.0.1';
const database=process.env.PULSE_DB||'data/pulsepilot.sqlite';
mkdirSync('data',{recursive:true});
const publicConfig=publicDemoConfig(process.env);
const trueforge=createTrueForgeAdapter(publicConfig?{...process.env,TRUEFORGE_MODEL_RPM_LIMITS:JSON.stringify(publicConfig.modelLimits)}:process.env);
const nativeSettings=nativeApprovalSettings();
const cloud=process.env.PULSE_CLOUD==='true';
const authenticateDashboard=dashboardAuthentication();
if(nativeSettings&&!cloud&&!['127.0.0.1','localhost','::1'].includes(host))throw Error('Phase 3 requires a loopback PulsePilot host');
if(process.env.NODE_ENV==='production'&&!existsSync('dist/index.html'))throw Error('Build the frontend before starting production');
const native=nativeSettings?createNativeApproval(trueforge.approvalTransport,nativeSettings):null;
const reasoning=process.env.TRUEFORGE_INVESTIGATION==='true'?createInvestigation(trueforge,{maxTokens:z.coerce.number().int().min(600).max(4500).parse(process.env.PULSE_CONTEXT_TOKENS??3200)}):null;
const timeoutSetting=z.coerce.number().int().min(500).max(60000);
const callMs=reasoning?timeoutSetting.parse(process.env.TRUEFORGE_REASONING_TIMEOUT_MS??30000):30000;
const stageTimeouts=Object.fromEntries(['plan','assess','conclude','report'].flatMap(stage=>{
 const value=process.env[`TRUEFORGE_${stage.toUpperCase()}_TIMEOUT_MS`];
 return reasoning&&value?[[stage,timeoutSetting.parse(value)]]:[];
}));
const budgetOptions={
 callMs,stageTimeouts,memoryWriteTimeoutMs:reasoning&&process.env.TRUEFORGE_MEMORY_AGENT_ID?.trim()?timeoutSetting.parse(process.env.TRUEFORGE_MEMORY_WRITE_TIMEOUT_MS??20000):undefined,memorySearchTimeoutMs:reasoning&&process.env.TRUEFORGE_MEMORY_AGENT_ID?.trim()?timeoutSetting.parse(process.env.TRUEFORGE_MEMORY_SEARCH_TIMEOUT_MS??20000):undefined,nativeSubagents:!!reasoning&&process.env.TRUEFORGE_NATIVE_SUBAGENTS==='true',modelPlanning:process.env.TRUEFORGE_MODEL_PLANNING==='true'
};
const admin=publicConfig?null:{
 token:randomUUID(),
 engine:createEngine(database,650,localNarrator(process.env.OLLAMA_MODEL),reasoning,budgetOptions,native,
  reasoning?createNativeMemory(trueforge.approvalTransport,process.env.TRUEFORGE_MEMORY_AGENT_ID?.trim()):null),
 monitoring:createMonitoring(database,{diagnose:reasoning?liveDiagnosis(trueforge):undefined})
};
const demo=publicConfig&&createPublicDemo(publicConfig,({allowed,check})=>({
 engine:createEngine(':memory:',650,null,reasoning,{...budgetOptions},native),
 monitoring:createMonitoring(':memory:',{allowUrl:allowed,check,maxServices:2,minInterval:300,manualCooldownMs:60000})
}));
const app=express();
app.disable('x-powered-by');
app.get('/healthz',(_req,res)=>res.sendStatus(200));
if(demo)app.use((req,res,next)=>{
 res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer'});
 if(req.get('X-Forwarded-Proto')!=='https')return res.sendStatus(403);
 res.set('Strict-Transport-Security','max-age=31536000');
 next();
});
else if(authenticateDashboard)app.use(authenticateDashboard);
const bridge=cloud&&nativeSettings?express():null;
if(bridge){
 bridge.disable('x-powered-by');
 bridge.use(express.json({limit:'16kb'}));
}
if(!bridge&&nativeSettings)app.use('/mcp',express.json({limit:'16kb'}));
if(nativeSettings)mountApprovalBridge(bridge||app,nativeSettings,(demo||admin?.engine).receiveApprovalReceipt);
const approvalListener=bridge?.listen(5174,host);

let windowEnds=0;
let workRequests=0;
let streams=0;
if(cloud&&!demo)app.use('/api',(req,res,next)=>{
 const expensive=req.method==='POST'||req.path==='/trueforge/status';
 if(!expensive)return next();
 const now=Date.now();
 if(now>=windowEnds){windowEnds=now+60_000;workRequests=0;}
 if(workRequests>=30)return res.set('Retry-After',String(Math.ceil((windowEnds-now)/1000))).status(429).json({error:'Demo request limit reached'});
 workRequests++;
 next();
});
if(demo)app.use('/api',demo.middleware);
else app.use('/api',(_req,res,next)=>{res.locals.workspace=admin;next();});
app.use('/api',express.json({limit:'16kb'}));
app.use('/api',(req,res,next)=>{
 res.set('Cache-Control','no-store');
 if(req.method==='POST'&&(req.get('X-Pulse-Token')!==res.locals.workspace.token||!req.is('application/json')))return res.status(403).json({error:'Invalid simulation session'});
 next();
});
if(!demo){
app.post('/api/trueforge/approval-check',async(req,res)=>{
 if(!z.strictObject({}).safeParse(req.body).success)return res.status(400).json({error:'The connector check takes no input'});
 res.json(native?await native.check():{state:'disabled',message:'Native approval is disabled.',checkedAt:new Date().toISOString()});
});
app.get('/api/trueforge/status',async(_req,res)=>res.json(await trueforge.check()));
app.post('/api/trueforge/test',async(req,res)=>{
 if(!z.strictObject({}).safeParse(req.body).success)return res.status(400).json({error:'The runtime test takes no input'});
 res.json(await trueforge.test());
});
}
const snapshot=workspace=>({...workspace.engine.snapshot(),...(demo?{publicDemo:true,publicMonitorUrls:[...publicConfig.targets]}:{})});
app.get('/api/state',(_req,res)=>res.json({...snapshot(res.locals.workspace),token:res.locals.workspace.token}));
app.get('/api/events',(req,res)=>{
 const workspace=res.locals.workspace;
 const {engine}=workspace;
 if(cloud&&(streams>=16||(demo&&workspace.streams.size>=2)))return res.set('Retry-After','15').sendStatus(429);
 if(demo)workspace.streams.add(res);
 streams++;
 res.set({'Content-Type':'text/event-stream','Connection':'keep-alive','X-Accel-Buffering':'no'});res.flushHeaders();
 const send=()=>{if(res.writableEnded)return;if(res.writableNeedDrain){res.destroy();return;}res.write('data: '+JSON.stringify(snapshot(workspace))+'\n\n');};
 const keep=setInterval(()=>{if(!res.writableEnded&&!res.writableNeedDrain)res.write(': heartbeat\n\n');},15000);
 engine.events.on('change',send);send();
 res.on('close',()=>{streams--;workspace.streams?.delete(res);clearInterval(keep);engine.events.off('change',send);});
});
const launch=z.object({scenario:z.enum(scenarios.map(s=>s.id)),speed:z.number().min(.05).max(30),failure:z.enum(['none','tool','sandbox','candidate','remediation']),timeout:z.number().int().min(1).max(3600),approvalMode:z.enum(['native','local']).optional()}).strict();
const decision=z.object({action:z.enum(['approve','reject','modify']),proposalId:z.uuid(),approvalId:z.string().min(1).max(128).optional(),note:z.string().max(500).optional()}).strict();
function mutation(schema,handler){
 return async(req,res)=>{
  const parsed=schema.safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:'Invalid request',details:parsed.error.issues});
  try{res.json(await handler(req,parsed.data,res.locals.workspace));}catch(error){if(error.status===429)res.set('Retry-After','60');res.status(error.status===429?429:409).json({error:error.message});}
 };
}
app.get('/api/monitoring/incidents/:id/report',(req,res)=>{
 const incident=res.locals.workspace.monitoring.incident(req.params.id);
 if(!incident)return res.status(404).json({error:'Monitoring incident not found'});
 res.attachment(incident.id+'.json').json({source:'live_http_monitoring',...incident});
});
app.get('/api/monitoring',(_req,res)=>res.json(res.locals.workspace.monitoring.snapshot()));
app.post('/api/monitoring',mutation(serviceInput,async(_req,input,{monitoring})=>{
 const service=monitoring.add(input);
 try{await monitoring.run(service.id);}catch{}
 return {...service,...monitoring.snapshot().services.find(item=>item.id===service.id)};
}));
app.post('/api/monitoring/:id',mutation(serviceAction,(req,input,{monitoring})=>monitoring.action(req.params.id,input)));
app.post('/api/incidents',mutation(launch,(_req,data,workspace)=>{
 if(demo)demo.admitIncident(workspace);
 const incident=workspace.engine.create(demo?{...data,speed:Math.min(data.speed,1),timeout:Math.min(data.timeout,180)}:data);
 if(demo)workspace.incidents++;
 return {id:incident.id};
}));
app.post('/api/incidents/:id/approval',mutation(decision,(req,data,{engine})=>engine.decide(req.params.id,data)));
if(!demo)app.post('/api/reset',mutation(z.object({}).strict(),(_req,_data,{engine})=>{engine.reset();return {ok:true};}));
app.get('/api/incidents/:id/report/:format',(req,res)=>{
 const report=res.locals.workspace.engine.get(req.params.id)?.report;
 if(!report)return res.status(404).json({error:'No report available'});
 if(req.params.format==='json'){res.attachment(report.id+'.json').json(report);return;}
 if(req.params.format!=='pdf')return res.sendStatus(404);
 res.attachment(report.id+'.pdf').type('application/pdf');
 const doc=new PDFDocument({margin:54,info:{Title:`PulsePilot AI • ${report.id}`}});
 doc.pipe(res);
 doc.fontSize(11).fillColor('#126352').text('PULSEPILOT AI / SYNTHETIC INCIDENT REPORT');
 doc.moveDown().fontSize(23).fillColor('#17231e').text(report.title);
 doc.fontSize(10).text(`${report.id}  |  ${report.severity}  |  ${report.status}  |  ${report.service}`);
 const section=(title,value)=>{doc.moveDown().fontSize(13).text(title);doc.moveDown(.3).fontSize(10).text(value);};
 const mode=report.executionMode||executionMode(report.investigation);
 const modelCalls=report.investigation?.modelCalls||[];
 if(modelCalls.length)section('Model execution',modelCalls.map(call=>{
  const attempts=call.attempts?.map(a=>`${a.model}: ${a.state} (${a.schedulerWaitMs??0} ms queued)`).join(', ');
  const usage=call.usage;
  const validation=call.validationErrors?.map(issue=>issue.path+' '+issue.code+(issue.maximum!=null?' (max '+issue.maximum+', size '+(issue.observedSize??'unknown')+')':'')).join(', ');
  const retry=call.recoveryAttempt;
  return `${call.stage}: ${call.status} · ${attempts||call.model||'No model selected'}${call.fallbackReason?' · fallback: '+call.fallbackReason:''}${call.iterationLimit!=null?' · allowance '+call.iterationLimit+' per thread, total observed '+(call.observedIterations??'unknown')+(call.observedParentIterations!=null?' (parent '+call.observedParentIterations+', child '+(call.observedChildIterations??0)+')':''):''}${validation?' · validation '+validation:''}${retry?' · '+retry.kind+' '+retry.status+(retry.trigger?' after '+retry.trigger:'')+(retry.reason?' ('+retry.reason+')':''):''}${usage?' · tokens in/out/thinking: '+[usage.total_input_tokens,usage.total_output_tokens,usage.total_reasoning_tokens].map(n=>n??'–').join('/') :''}`;
 }).join('\n'));
 const delegation=report.investigation?.delegations||[];
 if(delegation.length)section('Native delegation',delegation.map(child=>`${child.name} · ${child.status} · ${child.durationMs??'–'} ms
Thread ${child.threadId} (parent ${child.parentThreadId})
${child.finding?.summary||child.failure||''} ${child.finding?.references.join(', ')||''}`).join('\n'));
 if(report.investigation?.delegationFallback)section('Delegation fallback',report.investigation.delegationFallback);
 if(report.memoryRead||report.memoryWrite){
  const read=report.memoryRead,write=report.memoryWrite;
  section('Incident memory',[
   read&&`${read.source} retrieval · ${read.status}${read.reason?' · '+read.reason:''}`,
   read?.timings&&Object.entries(read.timings).filter(([,ms])=>ms!=null).map(([name,ms])=>name.replace(/Ms$/,'')+' '+ms+' ms').join(' · '),
   read?.timestamp&&`Retrieved ${read.timestamp} · event ${read.eventId}`,
   ...((read?.related||[]).map(item=>`Related incident ${item.incidentId} · ${item.priorOutcome}${item.key?' · '+item.key:''}`)),
   read?.includedInAssessment&&'Historical findings provided to the Orchestrator.',
   write?.timings&&Object.entries(write.timings).filter(([,ms])=>ms!=null).map(([name,ms])=>name.replace(/Ms$/,'')+' '+ms+' ms').join(' · '),
   write&&`Native write · ${write.status}${write.reason?' · '+write.reason:''}${write.timestamp?' · '+write.timestamp:''}${write.key?' · '+write.key:''}`
  ].filter(Boolean).join('\n'));
 }
 section('Execution mode',({ai_driven:'AI-driven investigation',hybrid:'Hybrid · AI and deterministic stages',deterministic:'Deterministic investigation'})[mode]);
 if(report.investigation?.fallbackReason)section('Investigation continuation',report.investigation.fallbackReason.replaceAll('_',' '));
 section('Executive summary',report.summary);
 if(report.modelSummary)section(`TrueForge summary · ${report.model}`,`${report.modelSummary}\nEvidence: ${report.modelReferences.join(', ')}\nRemaining risks: ${report.modelRemainingRisks}`);
 if(report.modelSummaryStatus==='deterministic_fallback')section('Summary source','Deterministic fallback');
 if(report.investigation)section('Workflow timing',`Active seconds: ${((report.investigation.reportReadyMs??report.investigation.workflowMs)/1000).toFixed(1)} • Approval wait: ${(report.investigation.approvalWaitMs/1000).toFixed(1)} s`);
 section('Probable root cause',report.root?`${report.root.summary} (${report.root.confidence==null?report.root.certainty:report.root.confidence+'% confidence'})\nEvidence: ${report.root.references.join(', ')}`:'Diagnosis unavailable');
 if(report.root?.limitations?.length)section('Evidence limitations',report.root.limitations.join('\n'));
 if(report.root?.modelNote)section('Optional Ollama briefing',report.root.modelNote);
 section('Evidence',Object.entries(report.evidence.configuration).map(([key,value])=>`${key}: ${value}`).concat(report.evidence.logs.map(log=>`${log.id} ${log.message}`)).join('\n'));
 section('Approval mode',report.approvalMode==='native'?'TrueForge-native':'Local demo');
 if(report.nativeApproval)section('Native approval',[
  `Status: ${report.nativeApproval.status}`,
  report.nativeApproval.approvalId&&`Approval event: ${report.nativeApproval.approvalId}`,
  report.nativeApproval.sessionId&&`Session: ${report.nativeApproval.sessionId}`,
  report.nativeApproval.turnId&&`Turn: ${report.nativeApproval.turnId}`,
  report.nativeApproval.requestedAt&&`Requested: ${report.nativeApproval.requestedAt}`,
  report.nativeApproval.model&&`Pinned model: ${report.nativeApproval.model}`,
  report.nativeApproval.requestSchedulerWaitMs!=null&&`Request queue: ${report.nativeApproval.requestSchedulerWaitMs} ms`,
  report.nativeApproval.decisionSchedulerWaitMs!=null&&`Decision queue: ${report.nativeApproval.decisionSchedulerWaitMs} ms`
 ].filter(Boolean).join('\n'));
 section('Remediation and approval',`${report.proposal?.summary||'No remediation proposed'}\nExecuted: ${!!report.executed} • Rolled back: ${!!report.rolledBack}\n${report.audit.map(a=>`${a.time} ${a.action} [${a.source||'local'}] ${a.approvalId||''} ${a.decisionId||''} ${a.decidedAt||''} ${a.note||''}`).join('\n')}`);
 section('Sandbox',report.sandbox.flatMap(run=>[run.proposal.summary,...run.tests.map(t=>`${t.passed?'PASS':'FAIL'}  ${t.name}`)]).join('\n')||'No tests run');
 if(report.stages) section('Workflow stages',report.stages.map(stage=>stage.title+' · '+stage.status.replaceAll('_',' ')).join('\n'));
 section('Recovery',`P95: ${report.before.p95} ms to ${report.after.p95} ms\nError rate: ${report.before.error}% to ${report.after.error}%\n${report.recovery?.summary||'Recovery verification unavailable'}`);
 section('Timeline',report.timeline.map(t=>`${t.time}  ${t.message}`).join('\n'));
 section('Remaining risks and lessons',`${report.remainingRisks}\n${report.lessons}\n${report.nextSteps.join('\n')}`);
 doc.end();
});
if(cloud)app.use('/mcp',(_req,res)=>res.sendStatus(404));
app.use('/api',(_req,res)=>res.status(404).json({error:'API route not found'}));
if(process.env.NODE_ENV==='production'||existsSync('dist/index.html')&&process.env.PULSE_VITE!=='1'){
 app.use(express.static('dist'));
 app.get(/.*/,(_req,res)=>res.sendFile('index.html',{root:'dist'}));
}else{
 const {createServer}=await import('vite');
 const vite=await createServer({server:{middlewareMode:true,allowedHosts:true},appType:'spa'});
 app.use(vite.middlewares);
}
app.use((error,_req,res,_next)=>res.status(error.status||500).json({error:error.status===400?'Malformed JSON':'Request failed'}));
const listener=app.listen(port,host,()=>console.log(`PulsePilot AI running at http://localhost:${port}`));

for(const signal of ['SIGINT','SIGTERM'])process.once(signal,async()=>{
 listener.close();
 approvalListener?.close();
 if(demo)await demo.close();
 else{await admin.monitoring.close();admin.engine.close();}
 listener.closeAllConnections();
 approvalListener?.closeAllConnections();
});
