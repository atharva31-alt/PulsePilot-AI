import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectMemoryEvents,memoryNote,createNativeMemory} from '../server/native-memory.js';

const incident={id:'INC-ABCDEF',scenario:{id:'checkout',key:'pool_size'},service:'checkout-api',
 root:{references:['LOG-03','CFG-01'],certainty:'probable',summary:'private-input'},audit:[{action:'approve',note:'private-input'}],
 sandbox:[{passed:true}],status:'resolved',applied:true,recovery:{passed:true}};

function events(tool,args,content){
 return [{type:'model.message',thread_id:'main',tool_calls:[{id:'call-memory',tool_info:{type:'truefoundry-system',name:tool},function:{arguments:JSON.stringify(args)}}]},
  {type:'tool.response',thread_id:'main',tool_call_id:'call-memory',id:'receipt',created_at:'2026-12-05T11:00:00Z',content}];
}

test('memory notes bind a deterministic incident key and exclude freeform operator and model text',()=>{
 const note=memoryNote(incident);
 assert.deepEqual(note,memoryNote({...incident,audit:[{action:'approve',note:'changed'}]}));
 assert.notEqual(note.key,memoryNote({...incident,id:'INC-123456'}).key);
 assert.doesNotMatch(note.text,/private-input/);
 assert.match(note.text,/hypothesis/);
});

test('only an exact native memory write with a persisted acknowledgement counts',()=>{
 const args={content:memoryNote(incident).text};
 const trail=events('memory_add',args,'Saved. It will be available in future sessions once processed.');
 assert.equal(inspectMemoryEvents(trail,'memory_add',args).eventId,'receipt');
 assert.throws(()=>inspectMemoryEvents(trail,'memory_add',{content:'changed'}),/unexpected_memory_arguments/);
 assert.throws(()=>inspectMemoryEvents([...trail,trail[0]],'memory_add',args),/unverified_memory_call/);
 assert.throws(()=>inspectMemoryEvents(trail.slice(0,1),'memory_add',args),/unverified_memory_result/);
});

test('search deduplicates verifiable keys and ignores expired or unkeyed facts',()=>{
 const args={query:'checkout'};
 const note=memoryNote(incident);
 const expired=memoryNote({...incident,id:'INC-123456'});
 const content=JSON.stringify({facts:[{fact:note.text},{fact:note.text},{fact:'unrelated'}, {fact:expired.text,invalid_at:'2026-12-05T04:30:00Z'}]});
 assert.deepEqual(inspectMemoryEvents(events('memory_search',args,content),'memory_search',args).keys,[note.key]);
});

test('missing provider capability falls back before creating a session',async()=>{
 const calls=[];
 const memory=createNativeMemory({async request(path){calls.push(path);return {data:{}};}},'agent-1');
 assert.equal((await memory('memory_search',{query:'checkout'},500)).reason,'provider_unavailable');
 assert.deepEqual(calls,['/capabilities']);
});

test('paraphrased Zep facts retain only complete signatures with reversible formatting',()=>{
 const args={query:'checkout'};
 const {key}=memoryNote(incident);
 const formatted=key.slice(5).toLowerCase().match(/.{4}/g).join('-');
 const response={facts:[{fact:'An earlier checkout outage was recorded with PulsePilot memory signature ppmem '+formatted+'.',valid_at:null,invalid_at:null},
  {fact:'A superficially similar case is labeled '+key+'F.',valid_at:null,invalid_at:null}]};
 const receipt=inspectMemoryEvents(events('memory_search',args,JSON.stringify(response)),'memory_search',args);
 assert.deepEqual(receipt.keys,[key]);
 assert.equal(receipt.factCount,2);
});

test('indexing delay and omitted keys remain distinct from a verified retrievable signature',()=>{
 const args={query:'checkout'};
 const search=facts=>inspectMemoryEvents(events('memory_search',args,JSON.stringify({facts})),'memory_search',args);
 assert.equal(search([]).reason,'empty_search_results');
 assert.equal(search([{fact:'Checkout recovered after a configuration rollback.'}]).reason,'missing_signature_key');
 assert.deepEqual(search([{fact:memoryNote(incident).key}]).keys,[memoryNote(incident).key]);
});

test('TrueForge error results distinguish explicit Zep timeouts from invalid results without exposing raw text',()=>{
 const args={query:'checkout'};
 const response=message=>JSON.stringify({error:[{type:'text',text:JSON.stringify({error:message})}]});
 const inspect=message=>inspectMemoryEvents(events('memory_search',args,response(message)),'memory_search',args);
 const timeout=inspect('Zep search_edges failed: Request timed out. private-value');
 assert.equal(timeout.reason,'provider_timeout');
 assert.doesNotMatch(JSON.stringify(timeout),/private-value/);
 assert.equal(inspect('Error contacting Zep').reason,'invalid_tool_response');
});

function transportFor(t,{quotaWait=0,turnStatus='running',toolResponse=true,quotaBlocks=false,write=false}={}){
 const args=write?{content:memoryNote(incident).text}:{query:'checkout'};
 const trail=write?events('memory_add',args,'Saved. It will be available in future sessions once processed.'):
  events('memory_search',args,JSON.stringify({facts:[{fact:memoryNote(incident).key}]}));
 trail[0].created_at='2026-12-05T10:59:59Z';
 const config={iteration_limit:2,memory:{enabled:true}};
 for(const name of ['sandbox','web_search','dynamic_sub_agents','ask_user_questions','generative_ui'])config[name]={enabled:false};
 const paths=[];
 const transport={
  async selectModel(){return 'test/model';},
  async reserve(_model,_slots,signal){
   const {setTimeout}=await import('node:timers/promises');
   if(quotaBlocks)await setTimeout(2000,undefined,{signal});
   await setTimeout(quotaWait,undefined,{signal});
   return {settle(){}};
  },
  async request(path,schema,signal,body){
   paths.push(path);
   let response;
   if(path==='/capabilities')response={data:{memory:{enabled:true}}};
   else if(path==='/agents/agent-1')response={data:{id:'agent-1',name:'memory-agent',manifest:{model:{name:'test/model'},config}}};
   else if(path==='/sessions')response={data:{id:'session-1',agent:{type:'reference',id:'agent-1'}}};
   else if(path.endsWith('/events?limit=100'))response={data:toolResponse?trail:trail.slice(0,1),pagination:{}};
   else if(path.endsWith('/cancel'))response={};
   else response={data:{id:'turn-1',session_id:'session-1',created_at:'2026-12-05T10:59:58Z',
    state:{status:body?'running':turnStatus}}};
   return schema.parse(response);
  }
 };
 return {memory:createNativeMemory(transport,'agent-1'),args,paths};
}

test('delayed native reads report queue, turn, tool and validation timing',async t=>{
 const {memory,args}=transportFor(t,{quotaWait:30,turnStatus:'done'});
 const result=await memory('memory_search',args,1000);
 assert.equal(result.status,'verified');
 assert.ok(result.timings.quotaWaitMs>=20);
 assert.ok(result.timings.turnMs>=240);
 assert.equal(result.timings.providerToolMs,1000);
 assert.equal(result.timings.beforeToolMs,1000);
 assert.equal(result.timings.afterToolMs,undefined);
 assert.ok(result.timings.validationMs>=0);
});

test('quota deadlines do not submit a turn and in-flight deadlines retain observable phase',async t=>{
 const queued=transportFor(t,{quotaBlocks:true});
 assert.equal((await queued.memory('memory_search',queued.args,100)).reason,'quota_exhausted');
 assert.ok(!queued.paths.includes('/sessions'));
 for(const [toolResponse,reason] of [[false,'provider_tool_timeout'],[true,'model_timeout']]){
  const running=transportFor(t,{toolResponse});
  assert.equal((await running.memory('memory_search',running.args,100)).reason,reason);
  assert.ok(running.paths.includes('/sessions/session-1/cancel'));
 }
});


test('timed-out native writes reconcile an exact persisted receipt without submitting a second turn',async t=>{
 for(const toolResponse of [true,false]){
  const {memory,args,paths}=transportFor(t,{toolResponse,write:true});
  const result=await memory('memory_add',args,100);
  assert.equal(result.status,toolResponse?'verified':'fallback');
  assert.equal(result.reconciled,toolResponse?true:undefined);
  assert.equal(paths.filter(path=>path==='/sessions/session-1/turns').length,1);
 }
});
