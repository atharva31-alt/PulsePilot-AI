import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';

const factList=z.object({facts:z.array(z.object({fact:z.string(),invalid_at:z.string().nullish()})).max(20)});
const memoryTurn=z.object({data:z.object({id:z.string(),session_id:z.string(),state:z.object({status:z.string(),message:z.string().optional()})})});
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
 return {key,text:key+' '+serialized};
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
 const {facts}=factList.parse(JSON.parse(content));
 const keys=[...new Set(facts.filter(f=>!f.invalid_at).flatMap(f=>f.fact.match(/\bPPMEM[A-F0-9]{24}\b/g)||[]))];
 return {...receipt,keys};
}

export function createNativeMemory(transport,agentId){
 if(!agentId)return null;
 return async function operate(tool,args,timeoutMs){
  const signal=AbortSignal.timeout(timeoutMs);
  let path,submitted=false,ended=false,permit,observed,model;
  try{
   const cap=await transport.request('/capabilities',z.object({data:z.object({memory:z.object({enabled:z.boolean()}).optional()})}),signal);
   if(!cap.data.memory?.enabled)return {status:'unavailable',reason:'provider_unavailable'};
   const {data:agent}=await transport.request('/agents/'+encodeURIComponent(agentId),memoryAgent,signal);
   model=await transport.selectModel(signal);
   if(agent.id!==agentId||agent.manifest.model.name!==model)return {status:'unavailable',reason:'agent_model_mismatch'};
   permit=await transport.reserve(model,2,signal);
   const {data:session}=await transport.request('/sessions',boundSession,signal,{agent:{name:agent.name},metadata:{source:'pulsepilot-ai',purpose:'incident-memory'}});
   if(session.agent.id!==agentId)throw Error('memory_scope_changed');
   path='/sessions/'+encodeURIComponent(session.id);
   submitted=true;
   let {data:turn}=await transport.request(path+'/turns',memoryTurn,signal,{
    stream:false,input:[{type:'user.message',content:JSON.stringify({task:tool==='memory_add'?'Remember the supplied content exactly.':'Search for the supplied query.',tool,args})}]
   });
   const turnId=turn.id;
   const turnPath=path+'/turns/'+encodeURIComponent(turnId);
   while(turn.state.status==='running'){
    await delay(250,undefined,{signal});
    ({data:turn}=await transport.request(turnPath,memoryTurn,signal));
   }
   if(turn.session_id!==session.id||turn.id!==turnId)throw Error('memory_scope_changed');
   ended=turn.state.status!=='paused';
   if(turn.state.status!=='done'){
    const rateLimited=/\b429\b|rate.limit|resource.exhausted/i.test(turn.state.message||'');
    if(rateLimited)transport.cool?.(model,{code:'rate_limited'});
    return {status:'fallback',reason:rateLimited?'rate_limited':'memory_turn_unconfirmed'};
   }
   const {data,pagination}=await transport.request(turnPath+'/events?limit=100',persisted,signal);
   if(pagination.next_page_token)throw Error('incomplete_memory_events');
   observed=data.filter(e=>e.type==='model.message').length||undefined;
   return {status:'verified',sessionId:session.id,turnId,...inspectMemoryEvents(data,tool,args)};
  }catch(error){
   if(model)transport.cool?.(model,error);
   return {status:'fallback',reason:signal.aborted?'memory_timeout':error.code||'memory_operation_unverified'};
  }finally{
   permit?.settle(submitted?observed:0);
   if(path&&submitted&&!ended)try{await transport.request(path+'/cancel',z.unknown(),AbortSignal.timeout(1000),{});}catch{}
  }
 };
}
