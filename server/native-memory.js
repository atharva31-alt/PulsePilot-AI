import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';

const factList=z.object({facts:z.array(z.object({fact:z.string(),valid_at:z.iso.datetime({offset:true}).nullish(),invalid_at:z.iso.datetime({offset:true}).nullish()})).max(20)});
const signaturePattern=/\bPPMEM[ -]?([A-F0-9]{4}(?:[ -]?[A-F0-9]{4}){5})\b/gi;
const providerTimeout=/\bZep (?:lookup_user|search_edges|add_episode)\b[^\r\n]{0,160}\b(?:timeout|timed out|time limit)\b/i;

export function memorySearchQuery(incident,candidates){
 const references=candidates.map(record=>record.id+' '+record.nativeMemory.key).join(', ');
 return `Synthetic PulsePilot incident history for service ${incident.service}, incident signature ${incident.scenario.id}. Find prior cases with their PulsePilot memory signature and outcome. Related incident records: ${references}.`;
}

function searchResult(content){
 const payload=JSON.parse(content);
 if(payload&&Object.hasOwn(payload,'error')){
  const error=JSON.stringify(payload.error).slice(0,4096);
  const reason=providerTimeout.test(error)?'provider_timeout':/\bZep (?:lookup_user|search_edges|add_episode) returned 429\b/i.test(error)?'quota_exhausted':'invalid_tool_response';
  return {keys:[],reason};
 }
 const {facts}=factList.parse(payload);
 const active=facts.filter(fact=>!fact.invalid_at&&(!fact.valid_at||Date.parse(fact.valid_at)<=Date.now()));
 const keys=[...new Set(active.flatMap(({fact})=>[...fact.matchAll(signaturePattern)].map(match=>'PPMEM'+match[1].replace(/[ -]/g,'').toUpperCase())))];
 return {keys,factCount:facts.length,activeFactCount:active.length,
  ...(keys.length?{}:{reason:active.length?'missing_signature_key':'empty_search_results'})};
}

function milliseconds(start,end){
 const duration=Date.parse(end)-Date.parse(start);
 return Number.isFinite(duration)&&duration>=0?duration:undefined;
}

function turnTimings(events,turnCreatedAt){
 const messages=events.filter(e=>e.type==='model.message'&&e.thread_id==='main');
 const first=messages.find(e=>e.tool_calls?.length);
 const response=events.find(e=>e.type==='tool.response'&&e.thread_id==='main'&&
  first?.tool_calls.some(call=>call.id===e.tool_call_id));
 const last=messages.at(-1);
 return {
  ...(first?{beforeToolMs:milliseconds(turnCreatedAt,first.created_at)}:{}),
  ...(response?{providerToolMs:milliseconds(first.created_at,response.created_at)}:{}),
  ...(response&&last!==first?{afterToolMs:milliseconds(response.created_at,last.created_at)}:{})
 };
}

const memoryTurn=z.object({data:z.object({id:z.string(),session_id:z.string(),created_at:z.string().optional(),state:z.object({status:z.string(),message:z.string().optional(),reason:z.string().optional()})})});
const persisted=z.object({data:z.array(z.object({type:z.string()}).passthrough()),pagination:z.object({next_page_token:z.string().nullish()})});
const boundSession=z.object({data:z.object({id:z.string(),agent:z.object({type:z.literal('reference'),id:z.string()})})});
const memoryAgent=z.object({data:z.object({id:z.string(),name:z.string(),manifest:z.object({
 model:z.object({name:z.string()}),config:z.object({
  iteration_limit:z.literal(2),memory:z.object({enabled:z.literal(true)}),
  sandbox:z.object({enabled:z.literal(false)}),web_search:z.object({enabled:z.literal(false)}),
  dynamic_sub_agents:z.object({enabled:z.literal(false)}),ask_user_questions:z.object({enabled:z.literal(false)}),
  generative_ui:z.object({enabled:z.literal(false)})
 }),mcp_servers:z.array(z.unknown()).max(0).optional(),skills:z.array(z.unknown()).max(0).optional(),
 messages:z.array(z.unknown()).max(0).optional()
})})});

export function memoryNote(i){
 const evidence=(i.root?.references||[]).filter(id=>/^(LOG|CFG|MET)-[0-9]{2}$/.test(id)).slice(0,10);
 const diagnosis=['probable','contradictory','insufficient'].includes(i.root?.certainty)?i.root.certainty:i.root?'synthetic diagnosis':'undetermined';
 const fields={
  incident:i.id,service:i.service,signature:i.scenario.id,diagnosis,
  setting:i.scenario.key,evidence,
  cause:evidence.includes('CFG-01')&&i.root?'Observed configuration change was cited in the diagnosis; causation remains a hypothesis.':'No configuration cause recorded.',
  proposed:i.proposal?.strategy??'none',sandbox:i.sandbox.at(-1)?.passed??null,
  decision:i.audit.at(-1)?.action??'none',outcome:i.status,executed:!!i.applied,
  recovered:i.recovery?.passed??null,rolledBack:!!i.rolledBack,
  lesson:'Check current logs, metrics and configuration before proposing a tested rollback.'
 };
 const serialized=JSON.stringify(fields);
 const key='PPMEM'+createHash('sha256').update(serialized).digest('hex').slice(0,24).toUpperCase();
 return {key,text:`PulsePilot memory signature ${key} identifies incident ${i.id} for service ${i.service} (incident signature ${i.scenario.id}). Preserve the PulsePilot memory signature exactly. Validated incident record: ${serialized}`,finding:fields};
}

export function inspectMemoryEvents(events,tool,args){
 const calls=events.filter(e=>e.type==='model.message'&&e.thread_id==='main').flatMap(e=>e.tool_calls||[]);
 const call=calls[0];
 if(calls.length!==1||call.tool_info?.type!=='truefoundry-system'||call.tool_info.name!==tool)throw Error('unverified_memory_call');
 const input=JSON.parse(call.function.arguments);
 if(Object.keys(input).length!==Object.keys(args).length||Object.keys(args).some(key=>input[key]!==args[key]))throw Error('unexpected_memory_arguments');
 const results=events.filter(e=>e.type==='tool.response'&&e.thread_id==='main'&&e.tool_call_id===call.id);
 if(results.length!==1)throw Error('unverified_memory_result');
 const {id,created_at,content}=results[0];
 if(typeof id!=='string'||!Number.isFinite(Date.parse(created_at)))throw Error('unverified_memory_result');
 const receipt={eventId:id,toolCallId:call.id,timestamp:created_at};
 if(tool==='memory_add'){
  if(content!=='Saved. It will be available in future sessions once processed.')throw Error('memory_write_unconfirmed');
  return receipt;
 }
 return {...receipt,...searchResult(content)};
}

export function createNativeMemory(transport,agentId){
 if(!agentId)return null;
 return async function operate(tool,args,timeoutMs){
  const signal=AbortSignal.timeout(timeoutMs);
  const started=performance.now();
  const elapsed=()=>Math.round(performance.now()-started);
  const timings={budgetMs:timeoutMs};
  const outcome=(status,fields={})=>({status,...fields,timings:{...timings,totalMs:elapsed()}});
  let phase='runtime_setup',path,sessionId,turnId,turnPath,turnCreatedAt,permit,observed,model;
  let submitted=false,ended=false,queueAt,executionAt;
  const readEvents=async(eventSignal)=>{
   const trail=await transport.request(turnPath+'/events?limit=100',persisted,eventSignal);
   if(trail.pagination.next_page_token)throw Error('incomplete_memory_events');
   return trail.data;
  };
  try{
   const cap=await transport.request('/capabilities',z.object({data:z.object({memory:z.object({enabled:z.boolean()}).optional()})}),signal);
   if(!cap.data.memory?.enabled)return outcome('unavailable',{reason:'provider_unavailable'});
   const {data:agent}=await transport.request('/agents/'+encodeURIComponent(agentId),memoryAgent,signal);
   model=await transport.selectModel(signal);
   if(agent.id!==agentId||agent.manifest.model.name!==model)return outcome('unavailable',{reason:'agent_model_mismatch'});
   phase='quota_wait';
   queueAt=elapsed();
   permit=await transport.reserve(model,2,signal);
   timings.quotaWaitMs=elapsed()-queueAt;
   phase='session_setup';
   const {data:session}=await transport.request('/sessions',boundSession,signal,{agent:{name:agent.name},metadata:{source:'pulsepilot-ai',purpose:'incident-memory'}});
   if(session.agent.id!==agentId)throw Error('memory_scope_changed');
   sessionId=session.id;
   path='/sessions/'+encodeURIComponent(sessionId);
   phase='turn_execution';
   executionAt=elapsed();
   submitted=true;
   let {data:turn}=await transport.request(path+'/turns',memoryTurn,signal,{
    stream:false,input:[{type:'user.message',content:JSON.stringify({task:tool==='memory_add'?'Remember the supplied content exactly.':'Search for the supplied query.',tool,args})}]
   });
   turnId=turn.id;
   turnCreatedAt=turn.created_at;
   turnPath=path+'/turns/'+encodeURIComponent(turnId);
   while(turn.state.status==='running'){
    await delay(250,undefined,{signal});
    ({data:turn}=await transport.request(turnPath,memoryTurn,signal));
   }
   if(turn.session_id!==session.id||turn.id!==turnId)throw Error('memory_scope_changed');
   timings.turnMs=elapsed()-executionAt;
   ended=turn.state.status!=='paused';
   if(turn.state.status!=='done'){
    const rateLimited=/\b429\b|rate.limit|resource.exhausted/i.test(turn.state.message||'');
    const modelTimeout=/\bmodel\b.{0,60}\b(?:timeout|timed out)\b/i.test(turn.state.message||'');
    if(rateLimited)transport.cool?.(model,{code:'rate_limited'});
    return outcome('fallback',{reason:rateLimited?'quota_exhausted':modelTimeout?'model_timeout':
     turn.state.reason==='server-execution-timeout'?'turn_timeout':'memory_turn_unconfirmed'});
   }
   phase='event_fetch';
   const events=await readEvents(signal);
   observed=events.filter(e=>e.type==='model.message').length||undefined;
   Object.assign(timings,turnTimings(events,turnCreatedAt));
   phase='validation';
   const validationAt=elapsed();
   let receipt;
   try{receipt=inspectMemoryEvents(events,tool,args);}
   finally{timings.validationMs=elapsed()-validationAt;}
   const {reason,...evidence}=receipt;
   return outcome(reason?'fallback':'verified',{sessionId:session.id,turnId,...evidence,...(reason?{reason}:{})});
  }catch(error){
   if(model)transport.cool?.(model,error);
   let reason=phase==='validation'?'invalid_tool_response':'memory_operation_unverified';
   if(phase==='quota_wait')timings.quotaWaitMs=elapsed()-queueAt;
   if(error.code==='rate_limited'||signal.aborted&&phase==='quota_wait')reason='quota_exhausted';
   else if(signal.aborted){
    reason=phase+'_timeout';
    if(phase==='turn_execution'||phase==='event_fetch'&&tool==='memory_add'){
     timings.turnMs??=elapsed()-executionAt;
     if(turnPath)try{
      const events=await readEvents(AbortSignal.timeout(450));
      Object.assign(timings,turnTimings(events,turnCreatedAt));
      if(tool==='memory_add'){
       try{
        const receipt=inspectMemoryEvents(events,tool,args);
        return outcome('verified',{sessionId,turnId,...receipt,reconciled:true});
       }catch{/* No durable acknowledgement. Keep SQLite and never replay the write. */}
      }
      const root=events.filter(event=>event.type==='model.message'&&event.thread_id==='main');
      const call=root.flatMap(event=>event.tool_calls||[]).find(call=>call.tool_info?.type==='truefoundry-system'&&call.tool_info.name===tool);
      const response=call&&events.find(e=>e.type==='tool.response'&&e.thread_id==='main'&&e.tool_call_id===call.id);
      if(call&&!response)reason='provider_tool_timeout';
      if(response&&!root.at(-1)?.tool_calls?.length)reason='turn_execution_timeout';
      else if(response)reason='model_timeout';
     }catch{}
    }
   }
   return outcome('fallback',{reason,phase});
  }finally{
   permit?.settle(submitted?observed:0);
   if(path&&submitted&&!ended)try{await transport.request(path+'/cancel',z.unknown(),AbortSignal.timeout(450),{});}catch{}
  }
 };
}
