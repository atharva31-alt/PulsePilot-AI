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
 const content=JSON.stringify({facts:[{fact:note.text},{fact:note.text},{fact:'unrelated'}, {fact:expired.text,invalid_at:'2026-12-05'}]});
 assert.deepEqual(inspectMemoryEvents(events('memory_search',args,content),'memory_search',args).keys,[note.key]);
});

test('missing provider capability falls back before creating a session',async()=>{
 const calls=[];
 const memory=createNativeMemory({async request(path){calls.push(path);return {data:{}};}},'agent-1');
 assert.deepEqual(await memory('memory_search',{query:'checkout'},500),{status:'unavailable',reason:'provider_unavailable'});
 assert.deepEqual(calls,['/capabilities']);
});
