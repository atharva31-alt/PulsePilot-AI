import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';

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
 runtime_error:'TrueForge could not complete the request.',
 model_error:'The TrueForge model did not return a usable response. Check the turn in TrueForge.',
 cancelled:'TrueForge reported that the turn was cancelled.',
 action_required:'The TrueForge turn requested an action and could not finish.',
 no_model:'TrueForge has no configured models.',
 model_not_found:'The configured model was not found in TrueForge.',
 choose_model:'Multiple models are available. Set TRUEFORGE_MODEL to the desired model name.'
};
class RuntimeFailure extends Error{
 constructor(code,retryAfterSeconds){super(failureMessages[code]);this.code=code;this.retryAfterSeconds=retryAfterSeconds;}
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
 const parsed=configSchema.safeParse({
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
 return result(failure.code,{message:failure.message,retryAfterSeconds:failure.retryAfterSeconds});
}

export function createTrueForgeAdapter(env=process.env,{pollMs=500}={}){
 const config=options(env);
 let activeTest;
 let retryAt=0;
 const configStatus=()=>!config?errorResult(new RuntimeFailure('invalid_configuration')):
  !config.enabled?result('disabled',{message:'Enable TrueForge in the PulsePilot environment to check the runtime.'}):null;

 async function request(path,schema,signal,body){
  const headers={Accept:'application/json'};
  if(config.token)headers.Authorization='Bearer '+config.token;
  if(body!==undefined)headers['Content-Type']='application/json';
  const response=await fetch(config.url+'/api/v1'+path,{
   method:body===undefined?'GET':'POST',headers,signal,redirect:'error',
   body:body===undefined?undefined:JSON.stringify(body)
  });
  if(!response.ok){
   await response.body?.cancel();
   if(response.status===401||response.status===403)throw new RuntimeFailure('unauthorized');
   if(response.status===429)throw new RuntimeFailure('rate_limited',retryAfter(response.headers.get('retry-after')));
   if(response.status===404||response.status===405)throw new RuntimeFailure('protocol_error');
   throw new RuntimeFailure('runtime_error');
  }
  const content=await response.json().catch(()=>{throw new RuntimeFailure('protocol_error');});
  const parsed=schema.safeParse(content);
  if(!parsed.success)throw new RuntimeFailure('protocol_error');
  return parsed.data;
 }

 async function selectModel(signal){
  const {data}=await request('/models',catalog,signal);
  const names=[...new Set(data.map(model=>model.name))];
  if(!names.length)throw new RuntimeFailure('no_model');
  const model=config.model||names[0];
  if(!config.model&&names.length>1)throw new RuntimeFailure('choose_model');
  if(!names.includes(model))throw new RuntimeFailure('model_not_found');
  return model;
 }

 const approvalTransport={
  request(path,schema,signal,body){
   if(configStatus())throw Error('TrueForge is disabled or misconfigured');
   return request(path,schema,signal,body);
  },
  selectModel(signal){
   if(configStatus())throw Error('TrueForge is disabled or misconfigured');
   return selectModel(signal);
  }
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

 async function invoke(reasoning){
  const timeout=AbortSignal.timeout(reasoning?.timeoutMs??config.timeoutMs);
  const signal=reasoning?AbortSignal.any([timeout,reasoning.signal]):timeout;
  const startedAt=performance.now();
  const diagnostics={phase:'model discovery'};
  if(reasoning)Object.assign(diagnostics,{responseFormat:config.reasoningFormat,promptBytes:Buffer.byteLength(reasoning.instructions)+Buffer.byteLength(reasoning.input)});
  let sessionPath;
  let turnStartedAt;
  let terminal=false;
  let status;
  try{
   const model=await selectModel(signal);
   diagnostics.discoveryMs=Math.round(performance.now()-startedAt);
   diagnostics.model=model;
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
      sandbox:{enabled:false},web_search:{enabled:false},dynamic_sub_agents:{enabled:false},
      ask_user_questions:{enabled:false},generative_ui:{enabled:false},iteration_limit:1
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
   }
   if(current.session_id!==sessionId)throw new RuntimeFailure('protocol_error');
   terminal=current.state.status!=='paused';
   const state=current.state;
   diagnostics.phase='turn result';
   if(state.metrics)diagnostics.usage=state.metrics;
   const runtimeMs=Date.parse(state.completed_at)-Date.parse(current.created_at);
   if(Number.isFinite(runtimeMs)&&runtimeMs>=0)diagnostics.runtimeTurnMs=runtimeMs;
   if(state.status==='paused'||state.required_actions?.length)throw new RuntimeFailure('action_required');
   if(state.status==='error'&&/\b429\b|rate.limit|resource.exhausted/i.test(state.message||''))throw new RuntimeFailure('rate_limited');
   if(state.status==='cancelled'){
    diagnostics.runtimeCancellationReason=state.reason;
    throw new RuntimeFailure(state.reason==='server-execution-timeout'?'timeout':'cancelled');
   }
   const output=state.output;
   const content=typeof output?.content==='string'?output.content:output?.content?.filter(part=>part.type==='text').map(part=>part.text).join('');
   if(state.status!=='done'||output?.thread_id!=='main'||output.refusal||output.tool_calls?.length||!content?.trim()||(!reasoning&&content.trim()!==marker))throw new RuntimeFailure('model_error');
   status=reasoning?{state:'completed',model,sessionId,turnId,content}:result('verified',{message:'The test agent completed a TrueForge turn and returned the expected response.',model,sessionId,turnId});
  }catch(error){
   status=reasoning?.signal.aborted&&!timeout.aborted?result('cancelled',{message:failureMessages.cancelled}):errorResult(error,signal);
   if(status.state==='rate_limited'){
    status.retryAfterSeconds??=30;
    retryAt=Math.max(retryAt,Date.now()+status.retryAfterSeconds*1000);
   }
  }finally{
   if(turnStartedAt!=null)diagnostics.turnElapsedMs=Math.round(performance.now()-turnStartedAt);
   if(!terminal&&sessionPath&&turnStartedAt!=null){
    diagnostics.cancelTrigger=timeout.aborted?'client deadline':reasoning?.signal.aborted?'incident aborted':status.state;
    try{
     await request(sessionPath+'/cancel',z.unknown(),AbortSignal.timeout(1000),{});
     diagnostics.cancelRequest='accepted';
    }catch{diagnostics.cancelRequest='unconfirmed';}
   }
  }
  return {...status,diagnostics};
 }

 async function test(){
  const unavailable=configStatus();
  if(unavailable)return unavailable;
  if(activeTest)return activeTest;
  if(Date.now()<retryAt)return errorResult(new RuntimeFailure('rate_limited',Math.ceil((retryAt-Date.now())/1000)));
  activeTest=invoke();
  try{return await activeTest;}finally{activeTest=undefined;}
 }

 async function reason({stage,instructions,input,schema,timeoutMs,signal}){
  const unavailable=configStatus();
  if(unavailable)return unavailable;
  if(Date.now()<retryAt)return errorResult(new RuntimeFailure('rate_limited',Math.ceil((retryAt-Date.now())/1000)));
  return invoke({stage,instructions,input,schema,timeoutMs,signal});
 }
 return {check,test,reason,approvalTransport};
}
