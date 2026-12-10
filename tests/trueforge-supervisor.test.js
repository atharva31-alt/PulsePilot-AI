import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';

const supervisor=fileURLToPath(new URL('../scripts/railway-trueforge-supervisor.mjs',import.meta.url));
const serverFixture=`
const fs=require('node:fs');
const http=require('node:http');
fs.writeFileSync('server.pid',String(process.pid));
const server=http.createServer((req,res)=>res.end('ok')).listen(Number(process.env.PORT),process.env.HOST);
process.on('SIGTERM',()=>{fs.writeFileSync('server.stopped','yes');server.close();});
`;
const controllerFixture=`
const fs=require('node:fs');
fetch(process.env.SERVER_URL+'/healthz').then(r=>{
 if(!r.ok)process.exit(2);
 fs.writeFileSync('controller.pid',String(process.pid));
 setTimeout(()=>console.log(JSON.stringify({message:'Controller started'})),750);
});
setInterval(()=>{},1000);
process.on('SIGTERM',()=>{fs.writeFileSync('controller.stopped','yes');process.exit(0);});
`;

async function freePort(){
 const socket=createServer().listen(0,'127.0.0.1');
 await once(socket,'listening');
 const {port}=socket.address();
 await new Promise(resolve=>socket.close(resolve));
 return port;
}

async function until(check){
 for(let n=0;n<100;n++){
  const result=await check().catch(()=>null);
  if(result)return result;
  await delay(50);
 }
 throw Error('Timed out waiting for the supervised fixture');
}

async function fixture(t){
 const cwd=await mkdtemp(join(tmpdir(),'pulse-supervisor-'));
 const dist=join(cwd,'node_modules','@truefoundry','trueforge','dist');
 await mkdir(dist,{recursive:true});
 await Promise.all([writeFile(join(dist,'main.js'),serverFixture),writeFile(join(dist,'controller-main.js'),controllerFixture)]);
 const port=await freePort();
 let internal=await freePort();
 if(internal===port)internal=await freePort();
 const runtime=spawn(process.execPath,[supervisor],{
  cwd,env:{...process.env,STANDALONE:'false',HOST:'127.0.0.1',PORT:String(port),TF_INTERNAL_PORT:String(internal),TF_STARTUP_TIMEOUT_MS:'8000',GRACEFUL_TIMEOUT_SECONDS:'1'},
  stdio:['ignore','ignore','pipe']
 });
 const closed=once(runtime,'close');
 t.after(async()=>{
  if(runtime.exitCode===null)runtime.kill('SIGTERM');
  await closed;
  await rm(cwd,{recursive:true,force:true});
 });
 const endpoint='http://127.0.0.1:'+port+'/healthz';
 const pid=async name=>Number(await readFile(join(cwd,name+'.pid'),'utf8'));
 const check=async()=>(await fetch(endpoint)).ok;
 return {cwd,runtime,closed,endpoint,pid,check};
}

test('supervised service waits for the controller and drains both processes on SIGTERM',{skip:process.platform==='win32'},async t=>{
 const run=await fixture(t);
 await until(()=>run.pid('controller'));
 await assert.rejects(fetch(run.endpoint));
 await until(run.check);
 run.runtime.kill('SIGTERM');
 assert.deepEqual(await run.closed,[0,null]);
 for(const name of ['server','controller'])assert.equal(await readFile(join(run.cwd,name+'.stopped'),'utf8'),'yes');
});

for(const name of ['server','controller']){
 test('supervised service stops when the '+name+' exits',{skip:process.platform==='win32'},async t=>{
  const run=await fixture(t);
  await until(run.check);
  process.kill(await run.pid(name),'SIGKILL');
  assert.deepEqual(await run.closed,[1,null]);
  const sibling=name==='server'?'controller':'server';
  assert.equal(await readFile(join(run.cwd,sibling+'.stopped'),'utf8'),'yes');
 });
}
