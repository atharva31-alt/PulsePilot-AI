import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const script=fileURLToPath(new URL('../scripts/railway-trueforge-bootstrap.mjs',import.meta.url));
const exec=promisify(execFile);
const legacy={name:'gemini-3-1-flash-lite',model_id:'gemini-3.1-flash-lite',properties:{context_length:8192}};
const next={name:'gemini-3-5-flash-lite',model_id:'gemini-3.5-flash-lite',properties:{}};

async function fixture(t,models){
 let manifest=models&&{
  type:'google-gemini',base_url:'https://generativelanguage.googleapis.com/v1beta',
  auth:{api_key:'old-***REDACTED***-key'},models
 };
 const writes=[];
 const handler=createServer(async(req,res)=>{
  assert.equal(req.url,'/api/v1/settings/model-providers');
  if(req.method==='PUT'||req.method==='POST'){
   let data='';
   for await(const chunk of req)data+=chunk;
   const body=JSON.parse(data);
   writes.push({method:req.method,body});
   manifest={...body.manifest,auth:{api_key:'old-***REDACTED***-key'}};
  }
  const provider=manifest&&{name:'google-gemini',manifest};
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({data:req.method==='GET'?(provider?[provider]:[]):provider}));
 }).listen(0,'127.0.0.1');
 await once(handler,'listening');
 t.after(()=>new Promise(resolve=>handler.close(resolve)));
 const run=(env={})=>exec(process.execPath,[script,'gemini'],{
  env:{...process.env,TF_BOOTSTRAP_MODEL_ID:next.model_id,TF_BOOTSTRAP_MODEL_NAME:'',
   TF_BOOTSTRAP_GEMINI_KEY:'fixture-key',PORT:String(handler.address().port),...env}
 });
 return {run,writes};
}

test('Gemini bootstrap appends a model, preserves the credential and makes reruns read-only',async t=>{
 const {run,writes}=await fixture(t,[legacy]);
 for(let n=0;n<2;n++)assert.equal((await run()).stdout.trim(),'TRUEFORGE_MODEL=google-gemini/'+next.name);
 assert.deepEqual(writes,[{method:'PUT',body:{manifest:{
  type:'google-gemini',base_url:'https://generativelanguage.googleapis.com/v1beta',
  auth:{api_key:'***REDACTED***'},models:[legacy,next]
 }}}]);
});

test('Gemini bootstrap reuses existing aliases and rejects conflicting aliases without writing',async t=>{
 const {run,writes}=await fixture(t,[legacy,{...next,name:'existing-alias'}]);
 assert.equal((await run()).stdout.trim(),'TRUEFORGE_MODEL=google-gemini/existing-alias');
 await assert.rejects(run({TF_BOOTSTRAP_MODEL_NAME:legacy.name}),/alias already belongs/);
 assert.deepEqual(writes,[]);
});

test('Gemini bootstrap still creates a missing provider with the supplied key',async t=>{
 const {run,writes}=await fixture(t,null);
 await run();
 assert.deepEqual(writes,[{method:'POST',body:{manifest:{type:'google-gemini',auth:{api_key:'fixture-key'},models:[next]}}}]);
});

test('memory migration updates the same immutable ID, keeps its manifest and skips redundant PUTs',async t=>{
 const id='existing-memory-agent';
 const manifest={model:{name:'google-gemini/gemini-3-1-flash-lite',params:{temperature:0.2}},
  config:{memory:{enabled:true}},mcp_servers:[],skills:[],instructions:'Keep these instructions.'};
 const agent={id,name:'pulsepilot-incident-memory',description:'Keep this description.',manifest};
 const writes=[];
 const handler=createServer(async(req,res)=>{
  if(req.method==='PUT'){
   let data='';
   for await(const chunk of req)data+=chunk;
   writes.push({url:req.url,body:JSON.parse(data)});
   agent.manifest=writes.at(-1).body.manifest;
  }
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({data:req.url.endsWith('/models')?[{name:'google-gemini/'+next.name}]:agent}));
 }).listen(0,'127.0.0.1');
 await once(handler,'listening');
 t.after(()=>new Promise(resolve=>handler.close(resolve)));
 const env={...process.env,PORT:String(handler.address().port),TF_BOOTSTRAP_MEMORY_AGENT_ID:id,
  TF_BOOTSTRAP_MODEL_ID:next.model_id,TF_BOOTSTRAP_MODEL_NAME:''};
 for(let n=0;n<2;n++){
  const {stdout}=await exec(process.execPath,[script,'migrate-memory-model'],{env});
  assert.match(stdout,/TRUEFORGE_MEMORY_AGENT_ID=existing-memory-agent/);
 }
 assert.deepEqual(writes,[{url:'/api/v1/agents/'+id,body:{manifest:{
  ...manifest,model:{...manifest.model,name:'google-gemini/'+next.name}
 }}}]);
});
