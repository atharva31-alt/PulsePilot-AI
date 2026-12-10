import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createPublicDemo,publicDemoConfig} from '../server/public-demo.js';
import {checkWebsite} from '../server/monitor-http.js';

const origin='https://demo.example.com';
const target='https://pulse-demo-fixture.invalid/';
const launch={scenario:'checkout',speed:.05,failure:'none',timeout:60,approvalMode:'local'};
const password='test-fixture-only';
const basic='Basic '+Buffer.from('operator:'+password).toString('base64');

async function until(check){
 for(let n=0;n<100;n++){
  const result=await check().catch(()=>null);
  if(result)return result;
  await delay(50);
 }
 throw Error('Timed out waiting for demo test');
}

async function server(t,publicMode=true){
 const probe=createServer().listen(0,'127.0.0.1');
 await once(probe,'listening');
 const {port}=probe.address();
 await new Promise(resolve=>probe.close(resolve));
 const base='http://127.0.0.1:'+port;
 const directory=await mkdtemp(join(tmpdir(),'pulse-public-test-'));
 const dbPath=join(directory,'admin.sqlite');
 const db=new DatabaseSync(dbPath);
 db.exec("CREATE TABLE private_marker(value TEXT); INSERT INTO private_marker VALUES('retained');");
 db.close();
 const child=spawn(process.execPath,['server/index.js'],{env:{...process.env,PORT:String(port),HOST:'127.0.0.1',
  NODE_ENV:'test',PULSE_CLOUD:'true',PULSE_DB:dbPath,PULSE_PUBLIC_DEMO:String(publicMode),PULSE_PUBLIC_ORIGIN:origin,
  PULSE_PUBLIC_MONITOR_URLS:target,TRUEFORGE_ENABLED:'false',TRUEFORGE_INVESTIGATION:'false',TRUEFORGE_NATIVE_APPROVAL:'false',
  PULSE_DASHBOARD_USER:'operator',PULSE_DASHBOARD_PASSWORD_SHA256:createHash('sha256').update(password).digest('hex')
 },stdio:'ignore'});
 const closed=once(child,'close');
 t.after(async()=>{
  child.kill();
  await closed;
  const persisted=new DatabaseSync(dbPath,{readOnly:true});
  assert.equal(persisted.prepare('SELECT value FROM private_marker').get().value,'retained');
  if(publicMode)assert.equal(persisted.prepare("SELECT name FROM sqlite_master WHERE name='incidents'").get(),undefined);
  persisted.close();
  await rm(directory,{recursive:true,force:true});
 });
 await until(async()=>(await fetch(base+'/healthz')).ok);
 return (path,{headers,...options}={})=>fetch(base+path,{...options,headers:{'X-Forwarded-Proto':'https',...headers}});
}

async function visitor(request){
 const response=await request('/api/state');
 assert.equal(response.status,200);
 const setCookie=response.headers.get('Set-Cookie');
 assert.match(setCookie,/^__Host-pulse_demo=/);
 assert.match(setCookie,/HttpOnly/);
 assert.match(setCookie,/Secure/);
 assert.match(setCookie,/SameSite=Strict/);
 assert.match(setCookie,/Path=\//);
 const {token}=await response.json();
 const headers={Cookie:setCookie.split(';')[0]};
 return {
  token,headers,
  get:path=>request(path,{headers}),
  post:(path,body,overrides={})=>request(path,{method:'POST',body:JSON.stringify(body),
   headers:{...headers,Origin:origin,'Content-Type':'application/json','X-Pulse-Token':token,...overrides}}),
  state:async()=>(await request('/api/state',{headers})).json()
 };
}

test('public visitors isolate incidents, approvals, reports, SSE, memory and monitoring',async t=>{
 const request=await server(t);
 assert.equal((await request('/')).status,200);
 assert.equal((await request('/api/events')).status,401);
 assert.equal((await request('/mcp/trueforge-approval')).status,404);
 const a=await visitor(request),b=await visitor(request);
 assert.notEqual(a.token,b.token);
 assert.equal((await a.state()).publicDemo,true);
 assert.equal((await b.post('/api/incidents',launch,{'X-Pulse-Token':a.token})).status,403);
 assert.equal((await b.post('/api/incidents',launch,{Origin:'https://unrelated.example'})).status,403);
 const {id}=await (await a.post('/api/incidents',launch)).json();
 assert.ok(id);
 assert.equal((await a.post('/api/incidents',{...launch,scenario:'cache'})).status,429);
 const incident=await until(async()=>{
  const i=(await a.state()).incidents.find(item=>item.id===id);
  return i?.status==='awaiting_approval'&&i;
 });
 const decision={action:'approve',proposalId:incident.proposal.id};
 assert.equal((await b.post('/api/incidents/'+id+'/approval',decision)).status,409);
 assert.equal((await a.state()).incidents[0].status,'awaiting_approval');
 assert.equal((await a.post('/api/incidents/'+id+'/approval',decision)).status,200);
 await until(async()=>(await a.state()).incidents[0].status==='resolved');
 assert.equal((await a.get('/api/incidents/'+id+'/report/json')).status,200);
 for(const ext of ['json','pdf'])assert.equal((await b.get('/api/incidents/'+id+'/report/'+ext)).status,404);
 assert.equal((await b.state()).incidents.length,0);
 assert.ok((await a.state()).memory.some(item=>item.id===id));
 assert.ok(!(await b.state()).memory.some(item=>item.id===id));

 const readers=[];
 try{
  for(const [client,expected] of [[a,true],[b,false]]){
   const response=await client.get('/api/events');
   const reader=response.body.getReader();
   readers.push(reader);
   let frame='';
   while(!frame.includes('\n\n'))frame+=Buffer.from((await reader.read()).value).toString();
   assert.equal(frame.includes(id),expected);
  }
  const another=await a.get('/api/events');
  readers.push(another.body.getReader());
  assert.equal((await a.get('/api/events')).status,429);
 }finally{await Promise.all(readers.map(reader=>reader.cancel()));}

 const monitor={name:'Test site',url:target,interval:30,threshold:1,timeoutMs:1000};
 assert.equal((await a.post('/api/monitoring',{...monitor,url:'https://127.0.0.1/'})).status,409);
 const service=await (await a.post('/api/monitoring',monitor)).json();
 assert.ok(service.id);
 assert.equal(service.interval,300);
 assert.equal((await a.post('/api/monitoring/'+service.id,{action:'check'})).status,409);
 assert.equal((await b.post('/api/monitoring/'+service.id,{action:'remove'})).status,409);
 const monitoring=await (await a.get('/api/monitoring')).json();
 assert.equal(monitoring.incidents.length,1);
 assert.equal((await b.get('/api/monitoring/incidents/'+monitoring.incidents[0].id+'/report')).status,404);
 assert.deepEqual(await (await b.get('/api/monitoring')).json(),{services:[],incidents:[]});

 for(const path of ['/api/reset','/api/trueforge/test','/api/trueforge/approval-check'])
  assert.equal((await a.post(path,{})).status,403);
 for(let n=0;n<75;n++)if((await b.get('/api/state')).status===429)return;
 assert.fail('Per-workspace request cap did not apply');
});

test('protected mode still requires Basic Auth and admits the operator',async t=>{
 const request=await server(t,false);
 assert.equal((await request('/api/state')).status,401);
 const response=await request('/api/state',{headers:{Authorization:basic}});
 assert.equal(response.status,200);
 assert.equal((await response.json()).publicDemo,undefined);
});

test('public quota caps preserve lower provider ceilings and redirects stay inside the allowlist',async()=>{
 const config=publicDemoConfig({PULSE_PUBLIC_DEMO:'true',PULSE_CLOUD:'true',PULSE_PUBLIC_ORIGIN:origin,
  TRUEFORGE_MODEL_RPM_LIMITS:'{"*":4,"google-gemini/a":9,"google-gemini/b":2}'});
 assert.deepEqual(config.modelLimits,{'*':4,'google-gemini/a':4,'google-gemini/b':2});
 let calls=0;
 const observation=await checkWebsite({url:target,timeoutMs:1000,statusMin:200,statusMax:399},{
  allowUrl:url=>url.href===target,
  resolve:async()=>['8.8.8.8'],
  request:async()=>{calls++;return {status:302,location:'https://other.example/'};}
 });
 assert.equal(calls,1);
 assert.equal(observation.outcome,'blocked_destination');
});

test('expired workspaces release their resources and the global active cap applies across workspaces',async()=>{
 let time=0,disposals=0;
 const demo=createPublicDemo({origin,targets:new Set()},()=>({
  engine:{reset(){},close(){disposals++;},hasActiveIncident:()=>true},
  monitoring:{async close(){}}
 }),{now:()=>time,idleMs:100,maxSessions:2,maxActive:1});
 function state(cookie){
  const response={locals:{},set(){return this;},status(value){this.code=value;return this;},json(){return this;},cookie(_key,value){this.id=value;}};
  demo.middleware({method:'GET',path:'/state',get:name=>name==='Cookie'?cookie:undefined},response,()=>{});
  return response;
 }
 try{
  const first=state(),second=state();
  assert.ok(first.locals.workspace&&second.locals.workspace);
  assert.equal(state().code,429);
  assert.throws(()=>demo.admitIncident({...second.locals.workspace,engine:{hasActiveIncident:()=>false}}),/handling other incidents/);
  time=101;
  assert.equal(state('__Host-pulse_demo='+first.id).code,429);
  await Promise.resolve();
  assert.ok(state('__Host-pulse_demo='+first.id).locals.workspace);
  assert.equal(disposals,2);
 }finally{await demo.close();}
});
