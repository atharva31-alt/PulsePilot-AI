import {createHash,timingSafeEqual} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {z} from 'zod';

export const approvalTool='authorize_synthetic_remediation';
export const approvalPath='/mcp/trueforge-approval';
const id=z.string().min(1).max(128);
const envelope=z.object({data:z.object({id})});
const turn=z.object({data:z.object({id,session_id:id,previous_turn_id:id.nullish(),created_at:z.iso.datetime({offset:true}).optional(),input:z.array(z.unknown()).optional(),state:z.object({
 status:z.enum(['running','done','paused','cancelled','error']),message:z.string().optional(),
 required_actions:z.array(z.unknown()).optional()
})})});
const listed=z.object({data:z.array(z.object({id}))});
const eventsSchema=z.object({data:z.array(z.object({type:z.string(),id}).passthrough()),
 pagination:z.object({next_page_token:z.string().nullish()})});
const approvalEvent=z.object({
 type:z.literal('tool.approval_required'),id,created_at:z.iso.datetime({offset:true}),thread_id:z.literal('main'),
 tool_calls:z.tuple([z.object({id,source_event_id:id})])
});
const proposedCall=z.object({
 id,function:z.object({arguments:z.string()}),
 tool_info:z.object({type:z.literal('mcp'),name:z.literal(approvalTool),server_name:id})
});
const decisionEvent=z.object({type:z.literal('user.tool_approval'),id,created_at:z.iso.datetime({offset:true}),
 thread_id:z.literal('main'),tool_call_id:id,approval:z.object({status:z.enum(['allow','deny'])})});
const legacyDecision=z.object({type:z.literal('user.tool_approval'),thread_id:z.literal('main'),tool_call_id:id,
 approval:z.object({status:z.enum(['allow','deny'])})});
const receiptText='Synthetic authorization handoff recorded.';
const operationInput=z.strictObject({operation_id:z.uuid()});
const mcpName=z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);

export function operationBinding(incident,proposal=incident.proposal){
 return createHash('sha256').update(JSON.stringify({
  incident:incident.id,service:incident.service,proposal,
  sandbox:incident.sandbox.at(-1),configuration:incident.liveConfiguration
 })).digest('hex');
}

export function nativeApprovalSettings(env=process.env){
 if(env.TRUEFORGE_NATIVE_APPROVAL!=='true')return null;
 const name=mcpName.parse(env.TRUEFORGE_APPROVAL_MCP_NAME||'pulsepilot-approval');
 const secret=z.string().min(32).max(256).regex(/^[\x21-\x7E]+$/).parse(env.TRUEFORGE_APPROVAL_MCP_TOKEN||'');
 const timeoutMs=z.coerce.number().int().min(1000).max(45000).parse(env.TRUEFORGE_APPROVAL_TIMEOUT_MS||30000);
 return {name,secret,timeoutMs};
}

const pathFor=(sessionId,turnId='')=>'/sessions/'+encodeURIComponent(sessionId)+(turnId?'/turns/'+encodeURIComponent(turnId):'');
export function createNativeApproval(transport,settings,{pollMs=300}={}){
 const {name,timeoutMs}=settings;
 const connectorSchema=z.object({data:z.array(z.object({name:id, manifest:z.object({auth:z.object({type:z.string()}).optional()})}))});
 async function check(){
  const signal=AbortSignal.timeout(5000);
  let phase='catalog';
  const message=(state,text)=>({state,message:text,checkedAt:new Date().toISOString()});
  try{
   const {data}=await transport.request('/settings/mcp-servers',connectorSchema,signal);
   const connector=data.find(entry=>entry.name===name);
   if(!connector)return message('missing_connector','The approval connector is absent from TrueForge.');
   if(connector.manifest.auth?.type!=='header')return message('invalid_credentials','The connector needs static Authorization header authentication.');
   phase='tools';
   const tools=await transport.request('/mcp-servers/'+encodeURIComponent(name)+'/tools',z.object({data:z.array(z.object({name:id}))}),signal);
   if(!tools.data.some(tool=>tool.name===approvalTool))return message('wrong_tool','The authenticated endpoint did not expose the PulsePilot approval tool.');
   return message('authenticated','TrueForge authenticated to the MCP bridge and listed the approval tool. No approval or tool execution was attempted.');
  }catch(error){
   if(error.code==='mcp_unauthorized')return message('mcp_unauthorized','The MCP bridge returned HTTP 401. Match the connector header to your current PulsePilot bridge token.');
   if(error.code==='unauthorized')return message('runtime_unauthorized','TrueForge rejected PulsePilot’s runtime credentials or connector access.');
   if(error.code==='protocol_error'){
    if(phase==='tools'&&error.httpStatus===404)return message('connector_or_api_missing','The registered connector could not be resolved by the tools API. Check the connector name and runtime version.');
    return message('incompatible_runtime','The runtime does not expose the expected connector API or response.');
   }
   if(signal.aborted||error instanceof TypeError||error.code==='mcp_unreachable')return message('network_failure','The TrueForge runtime or MCP bridge could not be reached.');
   return message('check_failed','The connector check failed. Inspect the TrueForge connector status.');
  }
 }

 function checkModelState(state){
  if(state.status!=='error')return;
  const message=state.message||'';
  const code=/429|rate.limit|resource.exhausted/i.test(message)?'rate_limited':/503|high demand|overload/i.test(message)?'overloaded':'model_error';
  throw Object.assign(Error('TrueForge native approval model failed'),{code});
 }


 async function events(path,signal){
  const all=[];
  let token;
  for(let page=0;page<4;page++){
   const reply=await transport.request(path+'/events?limit=100'+(token?'&page_token='+encodeURIComponent(token):''),eventsSchema,signal);
   all.push(...reply.data);
   token=reply.pagination.next_page_token;
   if(!token)return all;
  }
  throw Error('TrueForge approval event limit exceeded');
 }

 async function inspect(current,operationId,signal){
  const state=current.state;
  const history=await events(pathFor(current.session_id,current.id),signal);
  const open=history.filter(event=>event.type==='tool.approval_required');
  const required=state.status==='done'?state.required_actions:open;
  if(!['paused','done'].includes(state.status)||required?.length!==1||open.length!==1)
   throw Error('TrueForge did not provide exactly one pending native approval');
  const pending=approvalEvent.parse(required[0]);
  const persisted=approvalEvent.parse(open[0]);
  if(pending.id!==persisted.id||pending.tool_calls[0].id!==persisted.tool_calls[0].id||pending.tool_calls[0].source_event_id!==persisted.tool_calls[0].source_event_id||history.some(event=>event.type==='user.tool_approval'))
   throw Error('TrueForge approval is no longer pending');
  const ref=pending.tool_calls[0];
  const source=history.find(event=>event.type==='model.message'&&event.id===ref.source_event_id&&event.thread_id==='main');
  if(!Array.isArray(source?.tool_calls)||source.tool_calls.length!==1)
   throw Error('TrueForge approval source is missing or contains additional calls');
  const call=proposedCall.parse(source.tool_calls[0]);
  if(call.id!==ref.id||call.tool_info.server_name!==name||operationInput.parse(JSON.parse(call.function.arguments)).operation_id!==operationId)
   throw Error('TrueForge requested a different synthetic operation');
  return {
   approvalId:pending.id,toolCallId:call.id,sessionId:current.session_id,turnId:current.id,
   requestedAt:pending.created_at,observedIterations:history.filter(event=>event.type==='model.message').length,lifecycle:state.status==='paused'?'paused-turn':'continuation-turn'
  };
 }

 async function begin(operationId,remainingMs){
  const signal=AbortSignal.timeout(Math.min(timeoutMs,remainingMs));
  const model=await transport.selectModel(signal);
  const permit=await transport.reserve?.(model,3,signal);
  let sessionId,started=false,observed;
  try{
   ({data:{id:sessionId}}=await transport.request('/sessions',envelope,signal,{
   agent:{spec:{
    model:{name:model},instructions:'Call authorize_synthetic_remediation exactly once with the supplied operation_id. Do not change it. This is an authorization handoff for a synthetic simulation.',
    config:{memory:{enabled:false},sandbox:{enabled:false},web_search:{enabled:false},dynamic_sub_agents:{enabled:false},ask_user_questions:{enabled:false},generative_ui:{enabled:false},iteration_limit:3},
    mcp_servers:[{name,preload:true,enable_tools:[approvalTool],require_approval_for_tools:[approvalTool]}],skills:[]
   }},metadata:{source:'pulsepilot-ai',purpose:'native-remediation-approval'}
  }));
   started=true;
   let {data:current}=await transport.request(pathFor(sessionId)+'/turns',turn,signal,{
    stream:false,input:[{type:'user.message',content:JSON.stringify({operation_id:operationId})}]
   });
   const turnId=current.id;
   while(current.state.status==='running'){
    await delay(pollMs,undefined,{signal});
    ({data:current}=await transport.request(pathFor(sessionId,turnId),turn,signal));
    if(current.id!==turnId||current.session_id!==sessionId)throw Error('TrueForge turn identity changed');
   }
   if(current.session_id!==sessionId)throw Error('TrueForge session identity changed');
   checkModelState(current.state);
   const pending=await inspect(current,operationId,signal);
   observed=pending.observedIterations||undefined;
   return {...pending,model,schedulerWaitMs:permit?.waitMs};
  }catch(error){
   transport.cool?.(model,error);
   if(sessionId)await cancel({sessionId});
   throw error;
  }finally{permit?.settle(started?observed:0);}
 }

 async function decide(request,operationId,decision,remainingMs,receipt){
  const signal=AbortSignal.timeout(Math.min(timeoutMs,remainingMs));
  let permit,submitted=false,observedIterations;
  try{
  if(request.model)permit=await transport.reserve?.(request.model,3,signal);
  const path=pathFor(request.sessionId,request.turnId);
  const sessionPath=pathFor(request.sessionId);
  const latest=await transport.request(sessionPath+'/turns?limit=1',listed,signal);
  if(latest.data[0]?.id!==request.turnId)throw Error('TrueForge approval is stale');
  const {data:current}=await transport.request(path,turn,signal);
  if(current.id!==request.turnId||current.session_id!==request.sessionId)throw Error('TrueForge approval identity changed');
  const checked=await inspect(current,operationId,signal);
  if(checked.approvalId!==request.approvalId||checked.toolCallId!==request.toolCallId||checked.lifecycle!==request.lifecycle)
   throw Error('TrueForge approval identity changed');
  const message={type:'user.tool_approval',thread_id:'main',tool_call_id:request.toolCallId,approval:{status:decision}};
  let decisionPath=path;
  submitted=true;
  if(request.lifecycle==='paused-turn'){
   await transport.request(path+'/events',z.unknown(),signal,{events:[message]});
  }else{
   const resumed=await transport.request(sessionPath+'/turns',turn,signal,{
    stream:false,previous_turn_id:request.turnId,input:[message]
   });
   if(resumed.data.session_id!==request.sessionId||resumed.data.id===request.turnId)throw Error('TrueForge continuation changed session');
   decisionPath=pathFor(request.sessionId,resumed.data.id);
  }
  while(true){
   const {data:observedTurn}=await transport.request(decisionPath,turn,signal);
   if(observedTurn.session_id!==request.sessionId||decisionPath!==pathFor(request.sessionId,observedTurn.id))
    throw Error('TrueForge decision turn identity changed');
   const history=await events(decisionPath,signal);
   let verified;
   if(request.lifecycle==='continuation-turn'){
    // v0.179.6 persists the approval as continuation input, not as a streamed event.
    const inputs=observedTurn.input||[];
    const logged=legacyDecision.parse(inputs[0]);
    if(inputs.length!==1||observedTurn.previous_turn_id!==request.turnId||
       logged.tool_call_id!==request.toolCallId||logged.approval.status!==decision||!observedTurn.created_at)
     throw Error('TrueForge continuation does not match operator intent');
    verified={decisionId:observedTurn.id,decisionRecord:'continuation_turn',decidedAt:observedTurn.created_at};
   }else{
    const observed=history.filter(event=>event.type==='user.tool_approval'&&event.tool_call_id===request.toolCallId);
    if(observed.length>1)throw Error('TrueForge returned duplicate decisions');
    if(observed.length){
     const logged=decisionEvent.parse(observed[0]);
     if(logged.approval.status!==decision)throw Error('TrueForge decision differs from operator intent');
     verified={decisionId:logged.id,decisionRecord:'approval_event',decidedAt:logged.created_at};
    }
   }
   checkModelState(observedTurn.state);
   if(['error','cancelled'].includes(observedTurn.state.status))throw Error('TrueForge decision turn was interrupted');
   const result=history.find(event=>event.type==='tool.response'&&event.thread_id==='main'&&event.tool_call_id===request.toolCallId&&event.content===receiptText);
   if(verified&&(decision==='deny'||(receipt()&&result))){
    if(observedTurn.state.status==='done'){
     const count=history.filter(event=>event.type==='model.message').length-(request.lifecycle==='paused-turn'?(request.observedIterations||0):0);
     if(count>0)observedIterations=count;
    }
    return {...verified,toolResponseId:result?.id,schedulerWaitMs:permit?.waitMs,decisionObservedIterations:observedIterations};
   }
   if(observedTurn.state.status==='done')throw Error('TrueForge ended without verified native execution');
   await delay(pollMs,undefined,{signal});
  }
  }catch(error){if(request.model)transport.cool?.(request.model,error);throw error;}
  finally{permit?.settle(submitted?observedIterations:0);}
 }
 async function cancel(request){
  try{await transport.request(pathFor(request.sessionId)+'/cancel',z.unknown(),AbortSignal.timeout(1000),{});}catch{}
 }
 return {begin,decide,cancel,check};
}

export function mountApprovalBridge(app,settings,receive){
 const expected=Buffer.from('Bearer '+settings.secret);
 app.post(approvalPath,async(req,res)=>{
  const actual=Buffer.from(req.get('Authorization')||'');
  if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return res.sendStatus(401);
  const server=new McpServer({name:'pulsepilot-native-approval',version:'1.0.0'});
  server.registerTool(approvalTool,{
   description:'Record a one-time execution receipt for an exact sandbox-tested synthetic operation. PulsePilot applies the change only after verifying the native approval.',
   inputSchema:operationInput,
   annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false}
  },async({operation_id})=>{
   const accepted=receive(operation_id);
   return {isError:!accepted,content:[{type:'text',text:accepted?receiptText:'No matching live approval intent.'}]};
  });
  const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
  res.on('close',()=>{void server.close().catch(()=>{});});
  await server.connect(transport);
  await transport.handleRequest(req,res,req.body);
 });
 app.get(approvalPath,(_req,res)=>res.sendStatus(405));
 app.delete(approvalPath,(_req,res)=>res.sendStatus(405));
}
