import {compactionEvidence} from './context.js';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import {inspectDelegation} from './native-delegation.js';
import {createModelScheduler} from './model-scheduler.js';

const marker='PULSEPILOT_TRUEFORGE_OK';
const id=z.string().min(1).max(128);
const modelName=z.string().regex(/^[^\s/]+\/[^\s]+$/).max(240);
const identity=z.object({data:z.object({type:z.string(),tenant_id:z.string(),subject:z.object({}).passthrough(),roles:z.array(z.string())})});
const catalog=z.object({data:z.array(z.object({name:modelName}))});
const session=z.object({data:z.object({id})});
const turn=z.object({data:z.object({id,session_id:id,created_at:z.string().optional(),state:z.object({
 status:z.enum(['running','done','error','paused','cancelled']),
 message:z.string().optional(),
 completed_at:z.string().optional(),
 metrics:z.object({
  total_input_tokens:z.number().optional(),total_output_tokens:z.number().optional(),total_reasoning_tokens:z.number().optional()
 }).optional(),
 reason:z.enum(['server-execution-timeout','client-cancelled','cancelled-for-next-turn','abandoned']).optional(),
 required_actions:z.array(z.unknown()).optional(),
 output:z.object({
  type:z.literal('model.message'),
  thread_id:z.string(),
  content:z.union([z.string(),z.array(z.object({type:z.string(),text:z.string().optional()}))]).nullish(),
  tool_calls:z.array(z.unknown()).optional(),
  refusal:z.string().nullish()
 }).nullish()
})})});
const configSchema=z.object({
 url:z.url({protocol:/^https?$/}),
 token:z.string().optional(),
 model:modelName.optional(),
 fallbackModels:z.array(modelName).max(2),
 rpm:z.record(z.string(),z.number().int().min(1).max(600)),
 iterationLimit:z.coerce.number().int().min(2).max(6),
 delegatedAssessmentIterations:z.coerce.number().int().min(2).max(6),
 reasoningFormat:z.enum(['json_object','json_schema']),
 geminiThinkingLevel:z.enum(['minimal','low','medium','high']).optional(),
 geminiThinkingBudget:z.coerce.number().int().min(0).max(32768).optional(),
 timeoutMs:z.coerce.number().int().min(500).max(120000)
});
const failureMessages={
 invalid_configuration:'Check the TrueForge URL, model and timeout settings.',
 unreachable:'PulsePilot cannot reach the TrueForge runtime.',
 unauthorized:'TrueForge rejected the runtime credential. Check the server-side token.',
 rate_limited:'TrueForge or its model provider is rate limited. Try again later.',
 timeout:'The TrueForge request timed out.',
 protocol_error:'The runtime response did not match the supported TrueForge API.',
 mcp_unauthorized:'The MCP connector was denied by the bridge.',
 mcp_unreachable:'TrueForge could not reach the MCP bridge.',
 delegation_failed:'Native child evidence was incomplete or invalid.',
 overloaded:'TrueForge or its model provider is temporarily overloaded.',
 transient_connection:'The model provider connection failed.',
 quota_unavailable:'No immediate model quota remains for assessment recovery.',
 iteration_limit:'TrueForge exhausted the bounded model iteration allowance.',
 runtime_error:'TrueForge could not complete the request.',
 model_error:'The TrueForge model did not return a usable response. Check the turn in TrueForge.',
 cancelled:'TrueForge reported that the turn was cancelled.',
 action_required:'The TrueForge turn requested an action and could not finish.',
 no_model:'TrueForge has no configured models.',
 model_not_found:'The configured model was not found in TrueForge.',
 choose_model:'Multiple models are available. Set TRUEFORGE_MODEL to the desired model name.'
};
class RuntimeFailure extends Error{
 constructor(code,retryAfterSeconds,httpStatus){super(failureMessages[code]);this.code=code;this.retryAfterSeconds=retryAfterSeconds;this.httpStatus=httpStatus;}
}
function retryAfter(header){
 if(!header)return undefined;
 const seconds=/^\d+$/.test(header)?Number(header):Math.ceil((Date.parse(header)-Date.now())/1000);
 return Number.isFinite(seconds)?Math.max(1,seconds):undefined;
}
function options(env){
 const enabled=env.TRUEFORGE_ENABLED||'false';
 if(enabled==='false')return {enabled:false};
 if(enabled!=='true')return null;
 let rpm;
 try{rpm=JSON.parse(env.TRUEFORGE_MODEL_RPM_LIMITS||'{}');}catch{return null;}
 const parsed=configSchema.safeParse({
  rpm,fallbackModels:(env.TRUEFORGE_FALLBACK_MODELS||'').split(',').map(name=>name.trim()).filter(Boolean),
  iterationLimit:env.TRUEFORGE_REASONING_ITERATIONS??3,
  delegatedAssessmentIterations:env.TRUEFORGE_DELEGATED_ASSESSMENT_ITERATIONS??5,
  url:env.TRUEFORGE_BASE_URL||'http://localhost:8790',
  token:env.TRUEFORGE_TOKEN?.trim()||undefined,
  model:env.TRUEFORGE_MODEL?.trim()||undefined,
  reasoningFormat:env.TRUEFORGE_REASONING_FORMAT||'json_object',
  geminiThinkingLevel:env.TRUEFORGE_GEMINI_THINKING_LEVEL?.trim()||undefined,
  geminiThinkingBudget:env.TRUEFORGE_GEMINI_THINKING_BUDGET?.trim()||undefined,
  timeoutMs:env.TRUEFORGE_TIMEOUT_MS??30000
 });
 if(!parsed.success)return null;
 const config=parsed.data;
 if(config.geminiThinkingLevel&&config.geminiThinkingBudget!=null)return null;
 const url=new URL(config.url);
 const loopback=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
 if(url.username||url.password||url.search||url.hash||(config.token&&url.protocol!=='https:'&&!loopback))return null;
 return {...config,enabled:true,url:url.href.replace(/\/+$/,'')};
}
function result(state,fields={}){
 return {state,checkedAt:new Date().toISOString(),...fields};
}
function errorResult(error,signal){
 const failure=signal?.aborted?new RuntimeFailure('timeout'):error instanceof RuntimeFailure?error:new RuntimeFailure('unreachable');
 return result(failure.code,{message:failure.message,retryAfterSeconds:failure.retryAfterSeconds,httpStatus:failure.httpStatus});
}

export function createTrueForgeAdapter(env=process.env,{pollMs=500}={}){
 const config=options(env);
 const scheduler=createModelScheduler(config?.rpm||{});
 let activeTest;
 let retryAt=0;
 const configStatus=()=>!config?errorResult(new RuntimeFailure('invalid_configuration')):
  !config.enabled?result('disabled',{message:'Enable TrueForge in the PulsePilot environment to check the runtime.'}):null;

 async function request(path,schema,signal,body,method){
  const headers={Accept:'application/json'};
  if(config.token)headers.Authorization='Bearer '+config.token;
  if(body!==undefined)headers['Content-Type']='application/json';
  const response=await fetch(config.url+'/api/v1'+path,{
   method:method??(body===undefined?'GET':'POST'),headers,signal,redirect:'error',
   body:body===undefined?undefined:JSON.stringify(body)
  });
  if(!response.ok){
   const status=response.status;
   let downstream='';
   if(status===502||status===422){
    try{const error=await response.json();downstream=String(error?.error?.message||'').slice(0,1000);}catch{}
   }else await response.body?.cancel();
   if(status===401||status===403)throw new RuntimeFailure('unauthorized',undefined,status);
   if(status===429||status===503)throw new RuntimeFailure(status===429?'rate_limited':'overloaded',retryAfter(response.headers.get('retry-after')),status);
   if(status===404||status===405||status===501)throw new RuntimeFailure('protocol_error',undefined,status);
   if(/\b401\b|unauthorized|requires authentication/i.test(downstream))throw new RuntimeFailure('mcp_unauthorized',undefined,status);
   if(/econnrefused|enotfound|network|timed out|fetch failed|connection/i.test(downstream))throw new RuntimeFailure('mcp_unreachable',undefined,status);
   throw new RuntimeFailure('runtime_error',undefined,status);
  }
  const content=await response.json().catch(()=>{throw new RuntimeFailure('protocol_error');});
  const parsed=schema.safeParse(content);
  if(!parsed.success)throw new RuntimeFailure('protocol_error');
  return parsed.data;
 }

 async function selectModels(signal){
  const {data}=await request('/models',catalog,signal);
  const names=[...new Set(data.map(model=>model.name))];
  if(!names.length)throw new RuntimeFailure('no_model');
  const model=config.model||names[0];
  if(!config.model&&names.length>1)throw new RuntimeFailure('choose_model');
  const configured=[...new Set([model,...config.fallbackModels])];
  const available=configured.filter(name=>names.includes(name));
  if(!available.length)throw new RuntimeFailure('model_not_found');
  return {available,missing:configured.filter(name=>!names.includes(name)),primary:model};
 }

 const approvalTransport={
  request(path,schema,signal,body,method){
   if(configStatus())throw Error('TrueForge is disabled or misconfigured');
   return request(path,schema,signal,body,method);
  },
  async selectModel(signal){
   if(configStatus())throw Error('TrueForge is disabled or misconfigured');
   const {primary,available}=await selectModels(signal);
   if(!available.includes(primary))throw new RuntimeFailure('model_not_found');
   return primary;
  },
  reserve(model,units,signal){return scheduler.reserve(model,units,signal);},
  cool(model,error){if(['rate_limited','overloaded'].includes(error.code))scheduler.cool(model,(error.retryAfterSeconds??(error.code==='rate_limited'?30:5))*1000);}

 };

 async function check(){
  const unavailable=configStatus();
  if(unavailable)return unavailable;
  const signal=AbortSignal.timeout(Math.min(5000,config.timeoutMs));
  try{
   await request('/auth/me',identity,signal);
   return result('reachable',{message:'TrueForge responded to the identity check. Run the test agent to verify model execution.'});
  }catch(error){return errorResult(error,signal);}
 }

 async function invoke(reasoning,model,signal){
  const timeout=signal;
  const delegation=reasoning?.delegation;
  const cap=config.rpm[model]??config.rpm['*']??Infinity;
  const iterations=delegation?Math.max(2,Math.min(reasoning.iterationLimit??config.delegatedAssessmentIterations,Math.floor(cap/2))):reasoning?(reasoning.iterationLimit??config.iterationLimit):2;
  const diagnostics={phase:'rate scheduler',model,iterationLimit:iterations};
  if(reasoning)Object.assign(diagnostics,{responseFormat:config.reasoningFormat,promptBytes:Buffer.byteLength(reasoning.instructions)+Buffer.byteLength(reasoning.input)});
  let sessionPath;
  let turnStartedAt;
  let terminal=false;
  let status,permit,observed,child,completeIterationRecord=false;
  async function refreshChild(){
   const {data,pagination}=await request(sessionPath+'/turns/'+encodeURIComponent(diagnostics.turnId)+'/events?limit=100',z.object({
    data:z.array(z.object({type:z.string()}).passthrough()),pagination:z.object({next_page_token:z.string().nullish()})
   }),signal);
   if(pagination.next_page_token)throw new RuntimeFailure('protocol_error');
   completeIterationRecord=true;
   const compacted=compactionEvidence(data);
   if(compacted.length)diagnostics.nativeCompaction=compacted;
   const modelMessages=data.filter(event=>event.type==='model.message');
   diagnostics.observedParentIterations=modelMessages.filter(event=>event.thread_id==='main').length;
   diagnostics.observedChildIterations=modelMessages.filter(event=>event.thread_id!=='main').length;
   observed=modelMessages.length+compacted.length||undefined;
   if(!data.some(event=>event.type==='thread.created'))return;
   let latest;
   try{latest=inspectDelegation(data,delegation);}
   catch{diagnostics.delegationFailure='unverified_runtime_evidence';throw new RuntimeFailure('delegation_failed');}
   if(JSON.stringify(latest)!==JSON.stringify(child)){
    child=latest;
    reasoning.onDelegation?.({...child,sessionId:diagnostics.sessionId,turnId:diagnostics.turnId,model});
   }
   if(latest.status==='failed'){
    diagnostics.delegationFailure=latest.failure;
    diagnostics.delegationValidationIssue=latest.validationIssue;
    if(terminal||!['invalid_json','invalid_shape'].includes(latest.validationIssue))
     throw new RuntimeFailure('delegation_failed');
   }
  }
  const queuedAt=performance.now();
  try{
   permit=await scheduler.reserve(model,iterations*(delegation?2:1),signal,{immediate:reasoning?.immediateQuota});
   diagnostics.schedulerWaitMs=permit.waitMs;
   const nativeGemini=reasoning&&model.startsWith('google-gemini/');
   const thinkingLevel=nativeGemini?config.geminiThinkingLevel:undefined;
   const thinkingBudget=nativeGemini?config.geminiThinkingBudget:undefined;
   if(thinkingLevel)diagnostics.thinkingLevel=thinkingLevel;
   if(thinkingBudget!=null)diagnostics.thinkingBudget=thinkingBudget;
   const thinkingConfig=thinkingLevel?{thinkingLevel,includeThoughts:false}:
    thinkingBudget!=null?{thinkingBudget,includeThoughts:false}:null;
   diagnostics.phase='session creation';
   const sessionStartedAt=performance.now();
   const responseFormat=config.reasoningFormat==='json_schema'&&reasoning?.schema
    ?{type:'json_schema',json_schema:{name:reasoning.stage.replaceAll('-','_'),schema:reasoning.schema}}
    :{type:'json_object'};
   const created=await request('/sessions',session,signal,{
    agent:{spec:{
     model:{name:model,...(thinkingConfig?{params:{thinking_config:thinkingConfig}}:{})},
     instructions:reasoning?.instructions||'This is a connectivity test. Return the requested text exactly.',
     ...(reasoning?{response_format:responseFormat}:{}),
     config:{
      memory:{enabled:false},sandbox:{enabled:false},web_search:{enabled:false},dynamic_sub_agents:{enabled:!!delegation},
      ...(reasoning?.contextInspection?{context_management:{compaction:{enabled:true},large_tool_response:{enabled:false}}}:{}),
      ask_user_questions:{enabled:false},generative_ui:{enabled:false},iteration_limit:iterations
     },
     mcp_servers:[],skills:[]
    }},
    metadata:{source:'pulsepilot-ai',purpose:reasoning?.stage||'runtime-check'}
   });
   diagnostics.sessionCreationMs=Math.round(performance.now()-sessionStartedAt);
   const sessionId=created.data.id;
   sessionPath='/sessions/'+encodeURIComponent(sessionId);
   diagnostics.sessionId=sessionId;
   diagnostics.phase='turn creation';
   turnStartedAt=performance.now();
   let {data:current}=await request(sessionPath+'/turns',turn,signal,{
    stream:false,input:[{type:'user.message',content:reasoning?.input||'Reply with exactly '+marker}]
   });
   diagnostics.turnCreationMs=Math.round(performance.now()-turnStartedAt);
   const turnId=current.id;
   diagnostics.turnId=turnId;
   while(current.state.status==='running'){
    diagnostics.phase='turn polling';
    if(current.session_id!==sessionId)throw new RuntimeFailure('protocol_error');
    await delay(pollMs,undefined,{signal});
    ({data:current}=await request(sessionPath+'/turns/'+encodeURIComponent(turnId),turn,signal));
    if(current.id!==turnId)throw new RuntimeFailure('protocol_error');
    if(delegation&&current.state.status==='running')await refreshChild();
   }
   if(current.session_id!==sessionId)throw new RuntimeFailure('protocol_error');
   terminal=current.state.status!=='paused';
   diagnostics.turnTerminal=terminal;
   const state=current.state;
   diagnostics.phase='turn result';
   if(state.metrics)diagnostics.usage=state.metrics;
   if(delegation&&(state.status==='done'||state.status==='error'&&/iteration limit/i.test(state.message||''))){
    await refreshChild();
    if(state.status==='done'&&child?.status!=='completed')throw new RuntimeFailure('delegation_failed');
   }
   if(!delegation&&(permit.metered||reasoning?.contextInspection)&&terminal&&!signal.aborted){
    try{
     const {data,pagination}=await request(sessionPath+'/turns/'+encodeURIComponent(turnId)+'/events?limit=100',z.object({
      data:z.array(z.object({type:z.string()}).passthrough()),pagination:z.object({next_page_token:z.string().nullish()})
     }),AbortSignal.any([signal,AbortSignal.timeout(500)]));
     const compacted=compactionEvidence(data);
     if(compacted.length)diagnostics.nativeCompaction=compacted;
     const count=data.filter(event=>event.type==='model.message').length+compacted.length;
     if(count)diagnostics.observedIterations=count;
     if(count&&!pagination.next_page_token&&state.status==='done')observed=count;
    }catch{}
   }
   const runtimeMs=Date.parse(state.completed_at)-Date.parse(current.created_at);
   if(Number.isFinite(runtimeMs)&&runtimeMs>=0)diagnostics.runtimeTurnMs=runtimeMs;
   if(state.status==='paused'||state.required_actions?.length)throw new RuntimeFailure('action_required');
   if(state.status==='error'){
    if(/iteration limit/i.test(state.message||''))throw new RuntimeFailure('iteration_limit');
    if(/\b429\b|rate.limit|resource.exhausted/i.test(state.message||''))throw new RuntimeFailure('rate_limited');
    if(/\b503\b|overload|high demand|service unavailable/i.test(state.message||''))throw new RuntimeFailure('overloaded');
    if(/econnrefused|econnreset|fetch failed|connection reset/i.test(state.message||''))throw new RuntimeFailure('transient_connection');
   }
   if(state.status==='cancelled'){
    diagnostics.runtimeCancellationReason=state.reason;
    throw new RuntimeFailure(state.reason==='server-execution-timeout'?'timeout':'cancelled');
   }
   const output=state.output;
   const content=typeof output?.content==='string'?output.content:output?.content?.filter(part=>part.type==='text').map(part=>part.text).join('');
   if(state.status!=='done'||output?.thread_id!=='main'||output.refusal||output.tool_calls?.length||!content?.trim()||(!reasoning&&content.trim()!==marker))throw new RuntimeFailure('model_error');
   status=reasoning?{state:'completed',model,sessionId,turnId,content}:result('verified',{message:'The test agent completed a TrueForge turn and returned the expected response.',model,sessionId,turnId});
  }catch(error){
   if(!permit)diagnostics.schedulerWaitMs=Math.round(performance.now()-queuedAt);
   diagnostics.safeRetry=delegation?turnStartedAt==null:terminal||turnStartedAt==null;
   status=reasoning?.signal.aborted?result('cancelled',{message:failureMessages.cancelled}):
    error?.code==='rate_limited'&&!(error instanceof RuntimeFailure)?errorResult(new RuntimeFailure('rate_limited')):
    error?.code==='quota_unavailable'?errorResult(new RuntimeFailure('quota_unavailable')):errorResult(error,signal);
   if(['rate_limited','overloaded'].includes(status.state)){
    status.retryAfterSeconds??=status.state==='rate_limited'?30:5;
    scheduler.cool(model,status.retryAfterSeconds*1000);
   }
  }finally{
   permit?.settle(turnStartedAt==null||[429,503].includes(status.httpStatus)&&diagnostics.phase==='turn creation'?0:delegation&&status.state!=='completed'&&!(status.state==='iteration_limit'&&completeIterationRecord)?undefined:observed);
   if(turnStartedAt!=null)diagnostics.turnElapsedMs=Math.round(performance.now()-turnStartedAt);
   if(!terminal&&sessionPath&&turnStartedAt!=null){
    diagnostics.cancelTrigger=reasoning?.signal.aborted?'incident aborted':timeout.aborted?'client deadline':status.state;
    try{
     await request(sessionPath+'/cancel',z.unknown(),AbortSignal.timeout(1000),{});
     diagnostics.cancelRequest='accepted';
    }catch{diagnostics.cancelRequest='unconfirmed';}
   }
  }
  if(delegation){
   if(status.state!=='completed'&&child?.status==='running')reasoning.onDelegation?.({...child,status:'failed',failure:status.state,sessionId:diagnostics.sessionId,turnId:diagnostics.turnId,model});
   diagnostics.observedIterations=observed;
  }
  return {...status,diagnostics};
 }

 async function run(reasoning){
  const unavailable=configStatus();
  if(unavailable)return unavailable;
  if(Date.now()<retryAt)return errorResult(new RuntimeFailure('rate_limited',Math.ceil((retryAt-Date.now())/1000)));
  const timeout=AbortSignal.timeout(reasoning?.timeoutMs??config.timeoutMs);
  const signal=reasoning?AbortSignal.any([timeout,reasoning.signal]):timeout;
  const start=performance.now();
  let selection;
  try{selection=await selectModels(signal);}
  catch(error){
   const status=errorResult(error,signal);
   if(status.state==='rate_limited')retryAt=Date.now()+(status.retryAfterSeconds??30)*1000;
   return status;
  }
  const discoveryMs=Math.round(performance.now()-start);
  const attempts=[];
  const candidates=reasoning?.pinnedModel?selection.available.filter(model=>model===reasoning.pinnedModel):selection.available;
  if(!candidates.length)return errorResult(new RuntimeFailure('no_model'));
  for(let index=0;index<candidates.length;index++){
   const model=candidates[index];
   if(scheduler.cooling(model)&&candidates.slice(index+1).some(name=>!scheduler.cooling(name))){
    attempts.push({model,state:'cooldown',elapsedMs:0});
    continue;
   }
   const at=performance.now();
   const outcome=await invoke(reasoning,model,signal);
   const {state,diagnostics}=outcome;
   attempts.push({model,state,elapsedMs:Math.round(performance.now()-at),...diagnostics});
   const transient=['rate_limited','overloaded','transient_connection'].includes(state)||(state==='unreachable'&&diagnostics.safeRetry);
   if(!transient||!diagnostics.safeRetry||index===candidates.length-1||signal.aborted){
    return {...outcome,diagnostics:{...diagnostics,discoveryMs,attempts,missingModels:selection.missing,
     fallbackReason:attempts.length>1?attempts[0].state:selection.missing.includes(selection.primary)?'primary_not_in_catalog':undefined}};
   }
   try{await delay(250*2**index,undefined,{signal});}
   catch{return {...errorResult(null,signal),diagnostics:{...diagnostics,discoveryMs,attempts}};}
  }
 }

 async function test(){
  if(activeTest)return activeTest;
  activeTest=run();
  try{return await activeTest;}finally{activeTest=undefined;}
 }
 return {check,test,reason:run,approvalTransport};
}
