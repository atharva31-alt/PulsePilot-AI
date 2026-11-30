import {parseArgs} from 'node:util';
import {z} from 'zod';
import {createTrueForgeAdapter} from '../server/trueforge.js';
import {createInvestigation,investigationContext,initialReadPlan} from '../server/investigation.js';
import {evidence,scenarios} from '../server/scenarios.js';
import {execute} from '../server/tools.js';

try{process.loadEnvFile();}catch(error){if(error.code!=='ENOENT')throw error;}
const {values}=parseArgs({options:{
 scenario:{type:'string',default:'checkout'},profile:{type:'string',default:'standard'},runs:{type:'string',default:'1'},
 'timeout-ms':{type:'string',default:'60000'},help:{type:'boolean'}
}});
if(values.help){
 console.log('Usage: npm run benchmark:trueforge -- --scenario checkout --profile standard --runs 3 --timeout-ms 60000');
 process.exit(0);
}
const profile=z.enum(['standard','adaptive']).parse(values.profile);
const runs=z.coerce.number().int().min(1).max(10).parse(values.runs);
const timeoutMs=z.coerce.number().int().min(500).max(120000).parse(values['timeout-ms']);
const scenario=scenarios.find(item=>item.id===values.scenario);
if(!scenario)throw Error('Choose one of: '+scenarios.map(item=>item.id).join(', '));

const adapter=createTrueForgeAdapter();
const check=await adapter.check();
if(check.state!=='reachable'){
 console.error(JSON.stringify({stage:'preflight',status:check.state,message:check.message}));
 process.exit(1);
}

function testContexts(){
 const now=Date.now();
 const incident={service:scenario.service,severity:scenario.severity,createdAt:new Date(now).toISOString(),evidence:evidence(scenario,now)};
 const observations=[];
 const failures=[];
 const attempted=[];
 const context=()=>investigationContext(incident,observations,failures,attempted);
 const plan=context();
 function read(name,input={}){
  attempted.push(name);
  try{
   const value=execute(incident,{tools:[]},name,input);
   observations.push({tool:name,records:Array.isArray(value)?value:[value]});
  }catch{
   failures.push({tool:name,error:'Synthetic read failed'});
  }
 }
 incident.failure='tool';
 for(const tool of initialReadPlan.tools)read(tool.name,tool.name==='search_logs'?{query:tool.query}:{});
 const beforeFollowUp=context();
 read('read_log_file');
 const conclude=context();
 let assess=beforeFollowUp;
 if(profile==='standard'){
  incident.failure='none';
  observations.length=0;failures.length=0;attempted.length=0;
  for(const tool of initialReadPlan.tools)read(tool.name,tool.name==='search_logs'?{query:tool.query}:{});
  assess={...context(),finalOnly:true};
 }
 return {plan,assess,conclude};
}

const reason=createInvestigation(adapter);
const stages=['plan','assess','conclude'];
const samples=Object.fromEntries(stages.map(stage=>[stage,[]]));
for(let run=1;run<=runs;run++){
 const contexts=testContexts();
 for(const stage of stages){
  const start=performance.now();
  let outcome;
  try{
   const result=await reason(stage,contexts[stage],{timeoutMs,signal:new AbortController().signal});
   outcome={status:'completed',...result.diagnostics,resultType:result.output.type||'plan'};
  }catch(error){
   outcome={status:error.code||'error',...error.diagnostics};
   process.exitCode=1;
  }
  const row={run,scenario:scenario.id,profile,stage,timeoutMs,elapsedMs:Math.round(performance.now()-start),...outcome};
  samples[stage].push(row);
  console.log(JSON.stringify(row));
 }
}
for(const stage of stages){
 const successful=samples[stage].filter(row=>row.status==='completed').map(row=>row.elapsedMs).sort((a,b)=>a-b);
 const middle=Math.floor(successful.length/2);
 const medianMs=!successful.length?null:successful.length%2?successful[middle]:(successful[middle-1]+successful[middle])/2;
 console.log(JSON.stringify({stage,successful:successful.length,total:runs,medianMs,maxMs:successful.at(-1)??null}));
}
