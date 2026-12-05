import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {createTrueForgeAdapter} from '../server/trueforge.js';

const model='google-gemini/gemini-test';
const token='test-runtime-token';
const marker='PULSEPILOT_TRUEFORGE_OK';
const who={data:{type:'default',tenant_id:'default',subject:{id:'tester',type:'user'},roles:[]}};
const response=(status,fields={})=>({data:{id:'turn-1',session_id:'session-1',state:{status,...fields}}});
const done=response('done',{output:{type:'model.message',thread_id:'main',content:marker},required_actions:[]});

async function fixture(t,options={}){
 const requests=[];
 const server=createServer(async(req,res)=>{
  let content='';
  for await(const chunk of req)content+=chunk;
  const action=req.method+' '+req.url;
  requests.push({action,authorization:req.headers.authorization,body:content?JSON.parse(content):undefined});
  const configured=options.responses?.[action];
  const override=typeof configured==='function'?configured(requests):configured;
  if(override?.disconnect){req.socket.destroy();return;}
  if(override?.hang)return;
  if(override?.delay)await delay(override.delay);
  let data=override?.data;
  if(data===undefined)switch(action){
   case 'GET /api/v1/auth/me':data=who;break;
   case 'GET /api/v1/models':data={data:[{name:model}]};break;
   case 'POST /api/v1/sessions':data={data:{id:'session-1'}};break;
   case 'POST /api/v1/sessions/session-1/turns':data=response('running');break;
   case 'GET /api/v1/sessions/session-1/turns/turn-1':data=done;break;
   case 'POST /api/v1/sessions/session-1/cancel':data={};break;
   default:res.writeHead(404);res.end();return;
  }
  res.writeHead(override?.status||200,{'Content-Type':'application/json',...override?.headers});
  res.end(JSON.stringify(data));
 });
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 const baseUrl='http://127.0.0.1:'+server.address().port;
 const adapter=createTrueForgeAdapter({
  TRUEFORGE_ENABLED:'true',TRUEFORGE_BASE_URL:baseUrl,TRUEFORGE_TIMEOUT_MS:'1500',...options.env
 },{pollMs:10});
 return {adapter,requests};
}

test('TrueForge identity check uses optional Bearer authentication and no paid turn',async t=>{
 const {adapter,requests}=await fixture(t,{env:{TRUEFORGE_TOKEN:token}});
 const status=await adapter.check();
 assert.equal(status.state,'reachable');
 assert.deepEqual(requests,[{action:'GET /api/v1/auth/me',authorization:'Bearer '+token,body:undefined}]);
 assert.ok(!JSON.stringify(status).includes(token));
});

test('TrueForge invocation discovers the configured model, creates a session and polls one turn',async t=>{
 const {adapter,requests}=await fixture(t);
 const [status,overlap]=await Promise.all([adapter.test(),adapter.test()]);
 assert.equal(status.state,'verified');
 assert.deepEqual(status,overlap);
 assert.equal(status.model,model);
 assert.equal(status.sessionId,'session-1');
 assert.deepEqual(requests.map(r=>r.action),[
  'GET /api/v1/models','POST /api/v1/sessions','POST /api/v1/sessions/session-1/turns','GET /api/v1/sessions/session-1/turns/turn-1'
 ]);
 const {spec}=requests[1].body.agent;
 assert.deepEqual(spec.model,{name:model});
 assert.deepEqual(spec.mcp_servers,[]);
 assert.deepEqual(spec.skills,[]);
 assert.equal(spec.config.sandbox.enabled,false);
 assert.deepEqual(requests[2].body,{stream:false,input:[{type:'user.message',content:'Reply with exactly '+marker}]});
 assert.ok(requests.every(r=>r.authorization===undefined));
});

test('TrueForge model selection is explicit when multiple models are configured',async t=>{
 const responses={'GET /api/v1/models':{data:{data:[{name:model},{name:'other/second'}]}}};
 const unselected=await fixture(t,{responses});
 assert.equal((await unselected.adapter.test()).state,'choose_model');
 assert.equal(unselected.requests.length,1);
 const selected=await fixture(t,{responses,env:{TRUEFORGE_MODEL:model}});
 assert.equal((await selected.adapter.test()).state,'verified');
 const unknown=await fixture(t,{responses,env:{TRUEFORGE_MODEL:'other/missing'}});
 assert.equal((await unknown.adapter.test()).state,'model_not_found');
});

test('TrueForge returns clean status when disabled, misconfigured, unreachable or unauthorized',async t=>{
 assert.equal((await createTrueForgeAdapter({}).check()).state,'disabled');
 assert.equal((await createTrueForgeAdapter({TRUEFORGE_ENABLED:'true',TRUEFORGE_BASE_URL:'http://example.com',TRUEFORGE_TOKEN:token}).check()).state,'invalid_configuration');
 const guarded=await fixture(t,{responses:{'GET /api/v1/auth/me':{status:401,data:{error:token}}}});
 const rejected=await guarded.adapter.check();
 assert.equal(rejected.state,'unauthorized');
 assert.ok(!JSON.stringify(rejected).includes(token));
 const socket=createServer();
 socket.listen(0,'127.0.0.1');
 await once(socket,'listening');
 const port=socket.address().port;
 await new Promise(resolve=>socket.close(resolve));
 assert.equal((await createTrueForgeAdapter({TRUEFORGE_ENABLED:'true',TRUEFORGE_BASE_URL:'http://127.0.0.1:'+port}).check()).state,'unreachable');
});

test('TrueForge timeout cancels the running probe session',async t=>{
 const path='GET /api/v1/sessions/session-1/turns/turn-1';
 const {adapter,requests}=await fixture(t,{responses:{[path]:{hang:true}},env:{TRUEFORGE_TIMEOUT_MS:'500'}});
 assert.equal((await adapter.test()).state,'timeout');
 assert.equal(requests.at(-1).action,'POST /api/v1/sessions/session-1/cancel');
});

test('TrueForge rate limits are reported without duplicate provider invocations',async t=>{
 const action='GET /api/v1/models';
 const {adapter,requests}=await fixture(t,{responses:{[action]:{status:429,data:{},headers:{'Retry-After':'9'}}}});
 const status=await adapter.test();
 assert.equal(status.state,'rate_limited');
 assert.equal(status.retryAfterSeconds,9);
 assert.equal((await adapter.test()).state,'rate_limited');
 assert.equal(requests.length,1);
});

test('TrueForge never verifies failed, paused, or invalid model output',async t=>{
 const action='GET /api/v1/sessions/session-1/turns/turn-1';
 for(const [expected,data] of [
  ['model_error',response('error',{message:'Secret provider error '+token})],
  ['rate_limited',response('error',{message:'provider returned 429'})],
  ['action_required',response('paused')],
  ['model_error',response('done',{output:{type:'model.message',thread_id:'main',content:'Unrelated text'}})],
  ['protocol_error',{data:{unexpected:true}}]
 ]){
  const {adapter}=await fixture(t,{responses:{[action]:{data}}});
  const status=await adapter.test();
  assert.equal(status.state,expected);
  assert.ok(!JSON.stringify(status).includes(token));
 }
});

const polling='GET /api/v1/sessions/session-1/turns/turn-1';
const cancel='POST /api/v1/sessions/session-1/cancel';
const reasoning={stage:'investigation-plan',instructions:'Return JSON',input:'{}',timeoutMs:1200};

test('a delayed reasoning response uses the allotted call budget, independent of the probe timeout',async t=>{
 const timedDone=structuredClone(done);
 timedDone.data.created_at='2026-11-30T00:00:00.000Z';
 timedDone.data.state.completed_at='2026-11-30T00:00:00.650Z';
 const {adapter,requests}=await fixture(t,{
  env:{TRUEFORGE_TIMEOUT_MS:'500',TRUEFORGE_GEMINI_THINKING_LEVEL:'low'},
  responses:{[polling]:{data:timedDone,delay:650}}
 });
 const result=await adapter.reason({...reasoning,signal:new AbortController().signal});
 assert.equal(result.state,'completed');
 assert.ok(result.diagnostics.turnElapsedMs>=650);
 assert.equal(result.diagnostics.runtimeTurnMs,650);
 assert.equal(result.diagnostics.thinkingLevel,'low');
 assert.equal(result.diagnostics.sessionId,'session-1');
 assert.deepEqual(requests[1].body.agent.spec.model.params,{thinking_config:{thinkingLevel:'low',includeThoughts:false}});
 assert.ok(!requests.some(request=>request.action===cancel));
});

test('a reasoning timeout records the polling phase, elapsed turn, and cancellation acceptance',async t=>{
 const {adapter,requests}=await fixture(t,{responses:{[polling]:{hang:true}}});
 const result=await adapter.reason({...reasoning,timeoutMs:500,signal:new AbortController().signal});
 assert.equal(result.state,'timeout');
 assert.equal(result.diagnostics.phase,'turn polling');
 assert.ok(result.diagnostics.turnElapsedMs>=400);
 assert.equal(result.diagnostics.cancelTrigger,'client deadline');
 assert.equal(result.diagnostics.cancelRequest,'accepted');
 assert.equal(result.diagnostics.runtimeCancellationReason,undefined);
 assert.equal(requests.at(-1).action,cancel);
});

test('caller abort is distinct from timeout and a rejected cancel remains unconfirmed',async t=>{
 const {adapter,requests}=await fixture(t,{responses:{[polling]:{hang:true},[cancel]:{status:503,data:{}}}});
 const controller=new AbortController();
 const pending=adapter.reason({...reasoning,timeoutMs:3000,signal:controller.signal});
 for(let count=0;count<100&&!requests.some(request=>request.action===polling);count++)await delay(10);
 assert.ok(requests.some(request=>request.action===polling));
 controller.abort();
 const result=await pending;
 assert.equal(result.state,'cancelled');
 assert.equal(result.diagnostics.cancelTrigger,'incident aborted');
 assert.equal(result.diagnostics.cancelRequest,'unconfirmed');
});

test('TrueForge server timeout is recorded as reported and needs no client cancel',async t=>{
 const {adapter,requests}=await fixture(t,{responses:{[polling]:{data:response('cancelled',{reason:'server-execution-timeout'})}}});
 const result=await adapter.reason({...reasoning,signal:new AbortController().signal});
 assert.equal(result.state,'timeout');
 assert.equal(result.diagnostics.runtimeCancellationReason,'server-execution-timeout');
 assert.equal(result.diagnostics.cancelRequest,undefined);
 assert.ok(!requests.some(request=>request.action===cancel));
});

test('numeric Gemini thinking budget is forwarded alone on native reasoning calls',async t=>{
 const {adapter,requests}=await fixture(t,{env:{TRUEFORGE_GEMINI_THINKING_BUDGET:'1024'}});
 const result=await adapter.reason({...reasoning,signal:new AbortController().signal});
 assert.equal(result.state,'completed');
 assert.equal(result.diagnostics.thinkingBudget,1024);
 assert.deepEqual(requests[1].body.agent.spec.model.params,{thinking_config:{thinkingBudget:1024,includeThoughts:false}});
 const conflicting=await fixture(t,{env:{TRUEFORGE_GEMINI_THINKING_BUDGET:'1024',TRUEFORGE_GEMINI_THINKING_LEVEL:'low'}});
 assert.equal((await conflicting.adapter.check()).state,'invalid_configuration');
});

test('reasoning benchmark can request a TrueForge JSON schema and retain measured usage',async t=>{
 const measured=structuredClone(done);
 measured.data.state.metrics={total_input_tokens:120,total_output_tokens:57,total_reasoning_tokens:12};
 const {adapter,requests}=await fixture(t,{env:{TRUEFORGE_REASONING_FORMAT:'json_schema'},responses:{[polling]:{data:measured}}});
 const schema={type:'object',properties:{summary:{type:'string'}}};
 const result=await adapter.reason({...reasoning,schema,signal:new AbortController().signal});
 assert.equal(result.state,'completed');
 assert.deepEqual(requests[1].body.agent.spec.response_format,{type:'json_schema',json_schema:{name:'investigation_plan',schema}});
 assert.deepEqual(result.diagnostics.usage,measured.data.state.metrics);
 assert.ok(result.diagnostics.promptBytes>0);
 assert.ok(result.diagnostics.sessionCreationMs>=0);
});

const fallback='google-gemini/flash-lite';
const modelList={data:[{name:model},{name:fallback}]};
const activeModel=requests=>requests.filter(request=>request.action==='POST /api/v1/sessions').at(-1)?.body.agent.spec.model.name;
const fallbackEnv={TRUEFORGE_MODEL:model,TRUEFORGE_FALLBACK_MODELS:fallback};

test('structured agents allow bounded internal iterations and classify iteration exhaustion',async t=>{
 const {adapter,requests}=await fixture(t,{responses:{[polling]:{data:response('error',{message:'You have reached iteration limit of 3, please request again'})}}});
 const result=await adapter.reason({...reasoning,signal:new AbortController().signal});
 assert.equal(result.state,'iteration_limit');
 assert.equal(requests[1].body.agent.spec.config.iteration_limit,3);
 assert.ok(!requests.some(request=>request.action===cancel));
});

for(const [httpStatus,code] of [[429,'rate_limited'],[503,'overloaded']]){
 test(`HTTP ${httpStatus} uses a catalog-approved fallback and preserves primary cooldown`,async t=>{
  const {adapter,requests}=await fixture(t,{env:fallbackEnv,responses:{
   'GET /api/v1/models':{data:modelList},
   'POST /api/v1/sessions':requests=>activeModel(requests)===model?{status:httpStatus,data:{},headers:{'Retry-After':'9'}}:null
  }});
  const result=await adapter.test();
  assert.equal(result.state,'verified');
  assert.equal(result.model,fallback);
  assert.deepEqual(result.diagnostics.attempts.map(item=>item.state),[code,'verified']);
  assert.equal((await adapter.test()).diagnostics.attempts[0].state,'cooldown');
  assert.equal(requests.filter(item=>item.action==='POST /api/v1/sessions' && item.body.agent.spec.model.name===model).length,1);
 });
}
test('transient session connection failure can select a fallback, but unknown turn submission is never replayed',async t=>{
 const common={'GET /api/v1/models':{data:modelList}};
 const beforeTurn=await fixture(t,{env:fallbackEnv,responses:{...common,
  'POST /api/v1/sessions':requests=>activeModel(requests)===model?{disconnect:true}:null
 }});
 assert.equal((await beforeTurn.adapter.test()).model,fallback);
 const afterSubmission=await fixture(t,{env:fallbackEnv,responses:{...common,'POST /api/v1/sessions/session-1/turns':{disconnect:true}}});
 const result=await afterSubmission.adapter.test();
 assert.equal(result.state,'unreachable');
 assert.equal(result.diagnostics.attempts.length,1);
});

test('unavailable catalog entries are skipped and exhausted fallbacks terminate',async t=>{
 const {adapter,requests}=await fixture(t,{env:{...fallbackEnv,TRUEFORGE_FALLBACK_MODELS:fallback+',missing/model'},responses:{
  'GET /api/v1/models':{data:modelList},
  [polling]:{data:response('error',{message:'503 The model is under high demand'})}
 }});
 const result=await adapter.test();
 assert.equal(result.state,'overloaded');
 assert.deepEqual(result.diagnostics.missingModels,['missing/model']);
 assert.equal(result.diagnostics.attempts.length,2);
 assert.equal(requests.filter(item=>item.action==='POST /api/v1/sessions/session-1/turns').length,2);
});

test('an in-flight timeout never retries another model',async t=>{
 const {adapter}=await fixture(t,{env:fallbackEnv,responses:{'GET /api/v1/models':{data:modelList},[polling]:{hang:true}}});
 const result=await adapter.reason({...reasoning,timeoutMs:500,signal:new AbortController().signal});
 assert.equal(result.state,'timeout');
 assert.equal(result.diagnostics.attempts.length,1);
});

test('configured limits account for observed persisted model iterations',async t=>{
 const {adapter}=await fixture(t,{env:{TRUEFORGE_MODEL_RPM_LIMITS:JSON.stringify({[model]:4})},responses:{
  [polling+'/events?limit=100']:{data:{data:[{type:'model.message'}],pagination:{}}}
 }});
 const reason=()=>adapter.reason({...reasoning,signal:new AbortController().signal});
 assert.equal((await reason()).diagnostics.observedIterations,1);
 assert.equal((await reason()).diagnostics.observedIterations,1);
 assert.equal((await reason()).state,'timeout');
});

test('native turn cancellation retains the observed child and releases no unverified finding',async t=>{
 const payload=JSON.stringify({task:'Analyze logs',logs:[{id:'LOG-03'}]});
 const eventList={
  data:[
   {type:'model.message',thread_id:'main',tool_calls:[{id:'call',tool_info:{type:'truefoundry-system',name:'create_sub_agent'},function:{arguments:JSON.stringify({name:'Log Detective',input:payload})}}]},
   {type:'thread.created',id:'created',thread_id:'child',title:'Log Detective',created_at:'2026-01-01T00:00:00Z',parent:{thread_id:'main',tool_call_id:'call'}}
  ],pagination:{}
 };
 const {adapter,requests}=await fixture(t,{responses:{
  [polling]:{data:response('running')},[polling+'/events?limit=100']:{data:eventList}
 }});
 const statuses=[];
 const result=await adapter.reason({...reasoning,timeoutMs:500,signal:new AbortController().signal,delegation:{payload},onDelegation:child=>statuses.push(child)});
 assert.equal(result.state,'timeout');
 assert.equal(result.diagnostics.cancelRequest,'accepted');
 assert.deepEqual(statuses.map(child=>child.status),['running','failed']);
 assert.ok(!statuses.at(-1).finding);
 assert.equal(requests[1].body.agent.spec.config.dynamic_sub_agents.enabled,true);
});

test('native delegation fails before session creation if the configured quota cannot cover both threads',async t=>{
 const {adapter,requests}=await fixture(t,{env:{TRUEFORGE_MODEL_RPM_LIMITS:JSON.stringify({[model]:3})}});
 const result=await adapter.reason({...reasoning,signal:new AbortController().signal,delegation:{payload:'{}'}});
 assert.equal(result.state,'rate_limited');
 assert.ok(!requests.some(request=>request.action==='POST /api/v1/sessions'));
});

test('a five-RPM cap bounds native delegation to two iterations per thread',async t=>{
 const {adapter,requests}=await fixture(t,{env:{TRUEFORGE_MODEL_RPM_LIMITS:JSON.stringify({[model]:5})}});
 await adapter.reason({...reasoning,signal:new AbortController().signal,delegation:{payload:'{}'}});
 const session=requests.find(request=>request.action==='POST /api/v1/sessions');
 assert.equal(session.body.agent.spec.config.iteration_limit,2);
});

test('unmetered native assessment gets five iterations without changing regular calls',async t=>{
 const {adapter,requests}=await fixture(t);
 await adapter.reason({...reasoning,signal:new AbortController().signal,delegation:{payload:'{}'}});
 const session=requests.find(request=>request.action==='POST /api/v1/sessions');
 assert.equal(session.body.agent.spec.config.iteration_limit,5);
});

test('recovery fails immediately when shared quota has no room',async t=>{
 const {adapter,requests}=await fixture(t,{env:{TRUEFORGE_MODEL_RPM_LIMITS:JSON.stringify({[model]:2})}});
 const signal=new AbortController().signal;
 const reservation=await adapter.approvalTransport.reserve(model,2,signal);
 try{
  const result=await adapter.reason({...reasoning,signal,iterationLimit:2,immediateQuota:true,pinnedModel:model});
  assert.equal(result.state,'quota_unavailable');
  assert.ok(!requests.some(request=>request.action==='POST /api/v1/sessions'));
 }finally{reservation.settle(0);}
});
