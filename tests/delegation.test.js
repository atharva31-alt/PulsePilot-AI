import assert from 'node:assert/strict';
import {test} from 'node:test';
import {inspectDelegation,logDelegation} from '../server/native-delegation.js';

const spec=logDelegation([{id:'LOG-03',message:'Connection refused'}]);
function events(){
 return [
  {type:'model.message',thread_id:'main',tool_calls:[{id:'call',tool_info:{type:'truefoundry-system',name:'create_sub_agent'},function:{arguments:JSON.stringify({name:'Log Detective',input:spec.payload})}}]},
  {type:'thread.created',id:'created',thread_id:'child',title:'Log Detective',created_at:'2026-01-01T00:00:00Z',parent:{thread_id:'main',tool_call_id:'call'}},
  {type:'thread.done',id:'done',thread_id:'child',created_at:'2026-01-01T00:00:01Z',parent:{thread_id:'main',tool_call_id:'call'},state:{status:'done',output:{thread_id:'child',content:JSON.stringify({summary:'Connection error',references:['LOG-03']})}}}
 ];
}
test('native child is bound to the same turn’s parent tool call and log evidence',()=>{
 const result=inspectDelegation(events(),spec);
 assert.equal(result.status,'completed');
 assert.equal(result.parentThreadId,'main');
 assert.equal(result.toolCallId,'call');
 assert.equal(result.durationMs,1000);
});
test('unassociated, incomplete, child error and invalid evidence remain unverified',()=>{
 const wrong=events();wrong[1].parent.tool_call_id='unrelated';
 assert.throws(()=>inspectDelegation(wrong,spec),/unverified_parent_call/);
 assert.equal(inspectDelegation(events().slice(0,2),spec).status,'running');
 const error=events();error[2].state={status:'error'};
 assert.equal(inspectDelegation(error,spec).failure,'child_runtime_error');
 const bad=events();bad[2].state.output.content='{"summary":"invented","references":["FAKE"]}';
 assert.equal(inspectDelegation(bad,spec).failure,'invalid_child_finding');
});

test('delegated JSON accepts the documented text-block form and one JSON fence',()=>{
 const trail=events();
 const output=trail[2].state.output;
 output.content=[{type:'text',text:'```json\n'+output.content+'\n```'}];
 assert.deepEqual(inspectDelegation(trail,spec).finding,{summary:'Connection error',references:['LOG-03']});
 output.content=[{type:'text',text:'```json\n{"summary":"Made up","references":["FAKE"]}\n```'}];
 assert.equal(inspectDelegation(trail,spec).validationIssue,'unknown_evidence');
 output.content='Preface '+JSON.stringify({summary:'Connection error',references:['LOG-03']});
 assert.equal(inspectDelegation(trail,spec).validationIssue,'invalid_json');
 output.content=JSON.stringify({summary:'Connection error',references:['LOG-03'],extra:true});
 assert.equal(inspectDelegation(trail,spec).validationIssue,'invalid_shape');
});
