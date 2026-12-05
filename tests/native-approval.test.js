import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEngine} from '../server/engine.js';
import {execute} from '../server/tools.js';
import {createNativeApproval} from '../server/native-approval.js';

const request=(action,i,approvalId=i.nativeApproval.approvalId)=>({action,proposalId:i.proposal.id,approvalId});
async function wait(fn,timeout=2500){
 const end=Date.now()+timeout;
 while(Date.now()<end){
  if(fn())return;
  await delay(5);
 }
 assert.fail('Timed out waiting for approval state');
}
function fixture(t,{db=':memory:',decision,begin,provideReceipt=true}={}){
 const calls=[];
 let engine;
 const native={
  async begin(id){
   calls.push(['begin',id]);
   if(begin)await begin();
   return {approvalId:randomUUID(),toolCallId:randomUUID(),sessionId:randomUUID(),turnId:randomUUID()};
  },
  async decide(record,id,action,timeout,receipt){
   calls.push([action,id]);
   if(decision)await decision({record,id,action,timeout,receipt});
   if(action==='allow'&&provideReceipt&&!receipt())assert.equal(engine.receiveApprovalReceipt(id),true);
   return {decisionId:randomUUID(),decidedAt:new Date().toISOString(),decisionRecord:'approval_event'};
  },
  async cancel(){calls.push(['cancel']);}
 };
 engine=createEngine(db,5,null,null,{},native);
 let closed=false;
 const close=()=>{if(!closed){closed=true;engine.close();}};
 t.after(close);
 return {engine,calls,close,native};
}
async function pending(engine,options){
 const i=engine.create(options);
 await wait(()=>i.status==='awaiting_approval');
 return i;
}

test('native approval needs both the exact decision and one authenticated tool receipt',async t=>{
 const {engine,calls}=fixture(t);
 const i=await pending(engine);
 assert.equal(i.approvalMode,'native');
 assert.equal(engine.snapshot().nativeApprovalStatus,'unverified');
 assert.equal(engine.receiveApprovalReceipt(i.proposal.id),false);
 assert.throws(()=>execute(i,{tools:[]},'apply_remediation',{proposalId:i.proposal.id}),/Verified native/);
 assert.throws(()=>engine.decide(i.id,request('approve',i,'wrong-id')),/does not match/);
 const approving=engine.decide(i.id,request('approve',i));
 assert.throws(()=>engine.decide(i.id,request('approve',i)),/no longer pending/);
 await approving;
 await wait(()=>i.status==='resolved');
 assert.equal(engine.receiveApprovalReceipt(i.proposal.id),false);
 assert.deepEqual(calls.map(call=>call[0]),['begin','allow']);
 assert.equal(engine.snapshot().nativeApprovalStatus,'verified');
 assert.equal(i.report.approvalMode,'native');
 assert.equal(i.report.executed,true);
 assert.ok(i.report.audit[0].decisionId);
});

test('verified denial prevents receipts and execution',async t=>{
 let engine;
 const f=fixture(t,{decision:async({id})=>assert.equal(engine.receiveApprovalReceipt(id),false)});
 engine=f.engine;
 const i=await pending(engine);
 await engine.decide(i.id,request('reject',i));
 assert.equal(i.status,'rejected');
 assert.deepEqual(i.nodes.slice(9).map(node=>node.status),['rejected','blocked','blocked','completed']);
 assert.equal(i.nativeApproval.status,'denied');
 assert.equal(i.report.executed,false);
});

test('expired native approval cannot be approved',async t=>{
 const {engine}=fixture(t);
 const i=await pending(engine,{timeout:1});
 await wait(()=>i.status==='timed_out');
 assert.equal(i.nativeApproval.status,'expired');
 assert.deepEqual(i.nodes.slice(9).map(node=>node.status),['timed_out','blocked','blocked','completed']);
 assert.throws(()=>engine.decide(i.id,request('approve',i)),/no longer pending/);
 assert.equal(i.report.executed,false);
});

test('modified proposals get fresh gates and a changed approved proposal fails closed',async t=>{
 const {engine}=fixture(t);
 const i=await pending(engine);
 const old=request('approve',i);
 await engine.decide(i.id,request('modify',i));
 await wait(()=>i.status==='awaiting_approval');
 assert.notEqual(i.nativeApproval.approvalId,old.approvalId);
 assert.throws(()=>engine.decide(i.id,old),/no longer pending/);
 await engine.decide(i.id,request('approve',i));
 i.proposal.value='tampered';
 await wait(()=>i.status==='escalated');
 assert.equal(i.report.executed,false);
});

test('disconnection while approving never switches to local approval',async t=>{
 const {engine}=fixture(t,{decision:async()=>{throw Error('Disconnected');}});
 const i=await pending(engine);
 await assert.rejects(engine.decide(i.id,request('approve',i)),/could not be verified/);
 assert.equal(i.nativeApproval.status,'failed');
 assert.equal(i.report.approvalMode,'native');
 assert.equal(i.report.executed,false);
});

test('PulsePilot restart invalidates a pending native gate',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'pulsepilot-approval-'));
 const db=join(dir,'native.sqlite');
 const f=fixture(t,{db});
 const i=await pending(f.engine);
 f.close();
 const engine=createEngine(db,5,null,null,{},f.native);
 t.after(async()=>{engine.close();await rm(dir,{recursive:true,force:true});});
 const stored=engine.get(i.id);
 assert.equal(stored.status,'escalated');
 assert.equal(stored.nativeApproval.status,'cancelled');
 assert.equal(stored.report.executed,false);
 assert.throws(()=>engine.decide(i.id,request('approve',i)),/no longer pending/);
});

test('native request failure stays closed; an explicitly local demo can still run',async t=>{
 const {engine}=fixture(t,{begin:async()=>{throw Error('Unavailable');}});
 const i=engine.create();
 await wait(()=>i.status==='escalated');
 assert.equal(i.nativeApproval.status,'failed');
 assert.equal(i.report.executed,false);
 const local=await pending(engine,{scenario:'cache',approvalMode:'local'});
 engine.decide(local.id,{action:'approve',proposalId:local.proposal.id});
 await wait(()=>local.status==='resolved');
 assert.equal(local.report.approvalMode,'local');
});

function pausedRuntime(operationId){
 const requests=[];
 const approve={type:'tool.approval_required',id:'approval',created_at:new Date().toISOString(),thread_id:'main',
  tool_calls:[{id:'call',source_event_id:'message'}]};
 const message={type:'model.message',id:'message',thread_id:'main',tool_calls:[{id:'call',function:{arguments:JSON.stringify({operation_id:operationId})},tool_info:{type:'mcp',name:'authorize_synthetic_remediation',server_name:'bridge'}}]};
 const path='/sessions/session/turns/current';
 let resumed=false,lost=false;
 const adapter=createNativeApproval({
  async selectModel(){return 'test/model';},
  async request(url,schema,_signal,body){
   requests.push({url,body});
   let data;
   if(url==='/sessions')data={id:'session'};
   else if(url==='/sessions/session/turns?limit=1')data=lost?[]:[{id:'current'}];
   else if(url==='/sessions/session/turns'||url===path)data={id:'current',session_id:'session',state:{status:resumed?'done':'paused'}};
   else if(url===path+'/events'){
    resumed=true;
    return schema.parse({});
   }else if(url.startsWith(path+'/events?')){
    data=[message,approve];
    if(resumed)data.push({type:'user.tool_approval',id:'decision',created_at:new Date().toISOString(),thread_id:'main',tool_call_id:'call',approval:{status:'allow'}},
     {type:'tool.response',id:'response',thread_id:'main',tool_call_id:'call',content:'Synthetic authorization handoff recorded.'});
    return schema.parse({data,pagination:{}});
   }else throw Error('Unexpected route');
   return schema.parse({data});
  }
 },{name:'bridge',timeoutMs:1000});
 return {adapter,requests,losePending(){lost=true;}};
}
test('paused-turn lifecycle submits one documented event to the same turn',async()=>{
 const id=randomUUID();
 const {adapter,requests}=pausedRuntime(id);
 const pending=await adapter.begin(id,1000);
 assert.equal(pending.lifecycle,'paused-turn');
 assert.deepEqual(await adapter.decide(pending,id,'allow',1000,()=>true).then(({decisionId,toolResponseId})=>({decisionId,toolResponseId})),{decisionId:'decision',toolResponseId:'response'});
 const request=requests.find(item=>item.url.endsWith('/events'));
 assert.equal(request.body.events[0].tool_call_id,'call');
});
test('a restarted runtime that lost its pending turn rejects the native decision',async()=>{
 const id=randomUUID();
 const runtime=pausedRuntime(id);
 const pending=await runtime.adapter.begin(id,1000);
 runtime.losePending();
 await assert.rejects(runtime.adapter.decide(pending,id,'allow',1000,()=>true),/stale/);
 assert.ok(!runtime.requests.some(item=>item.url.endsWith('/events')));
});

test('a TrueForge decision without a gated tool receipt cannot authorize remediation',async t=>{
 const {engine}=fixture(t,{provideReceipt:false});
 const i=await pending(engine);
 await assert.rejects(engine.decide(i.id,request('approve',i)),/could not be verified/);
 assert.equal(i.report.executed,false);
 assert.equal(engine.snapshot().nativeApprovalStatus,'unverified');
});

test('approval that expires during native submission cannot apply a change',async t=>{
 let resolve;
 const held=new Promise(done=>{resolve=done;});
 const {engine}=fixture(t,{provideReceipt:false,decision:({action})=>action==='allow'?held:null});
 const i=await pending(engine,{timeout:1});
 const submitted=engine.decide(i.id,request('approve',i));
 await wait(()=>i.status==='timed_out');
 assert.equal(engine.receiveApprovalReceipt(i.proposal.id),false);
 resolve();
 await assert.rejects(submitted,/could not be verified/);
 assert.equal(i.report.executed,false);
 assert.equal(i.nativeApproval.status,'expired');
});

for(const [name,mode,expected] of [
 ['authenticated','ok','authenticated'],['missing','missing','missing_connector'],['invalid auth configuration','bad_auth','invalid_credentials'],
 ['bridge HTTP 401','mcp_unauthorized','mcp_unauthorized'],['runtime HTTP 401','unauthorized','runtime_unauthorized'],
 ['network unavailable','mcp_unreachable','network_failure'],['incompatible runtime','protocol_error','incompatible_runtime']
]){
 test(`connector diagnosis: ${name}`,async()=>{
  const attempts=[];
  const adapter=createNativeApproval({
   async request(path,schema){
    attempts.push(path);
    if(path==='/settings/mcp-servers'){
     if(mode==='protocol_error'||mode==='unauthorized')throw Object.assign(Error('private-token-must-not-leak'),{code:mode});
     return schema.parse({data:mode==='missing'?[]:[{name:'bridge',manifest:{auth:{type:mode==='bad_auth'?'dcr':'header'}}}]});
    }
    if(mode!=='ok')throw Object.assign(Error('private-token-must-not-leak'),{code:mode});
    return schema.parse({data:[{name:'authorize_synthetic_remediation'}]});
   }
  },{name:'bridge',timeoutMs:1000});
  const result=await adapter.check();
  assert.equal(result.state,expected);
  assert.ok(!JSON.stringify(result).includes('private-token'));
  assert.ok(attempts.every(path=>!path.includes('/sessions')));
 });
}
