import {spawn} from 'node:child_process';
import {createServer,connect} from 'node:net';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';

function integer(name,fallback,min,max){
 const value=Number(process.env[name]??fallback);
 if(!Number.isInteger(value)||value<min||value>max)throw Error('Invalid '+name);
 return value;
}

if(process.env.STANDALONE!=='false')throw Error('Supervised TrueForge requires STANDALONE=false');
const port=integer('PORT',8790,1,65535);
const internalPort=integer('TF_INTERNAL_PORT',18790,1,65535);
if(port===internalPort)throw Error('TrueForge public service and loopback ports must differ');
const serverHeap=integer('TF_SERVER_HEAP_MB',448,128,768);
const controllerHeap=integer('TF_CONTROLLER_HEAP_MB',128,64,384);
const startupMs=integer('TF_STARTUP_TIMEOUT_MS',90000,1000,240000);
const graceSeconds=integer('GRACEFUL_TIMEOUT_SECONDS',30,1,90);
const internalUrl='http://127.0.0.1:'+internalPort;
const abort=new AbortController();
const children=[];
const sockets=new Set();
let listener;
let stopping=false;

function stop(code,message){
 if(stopping)return;
 stopping=true;
 process.exitCode=code;
 console[code?'error':'log'](message);
 abort.abort();
 listener?.close();
 for(const child of children){
  if(!child.done)child.process.kill('SIGTERM');
 }
 const force=setTimeout(()=>{
  for(const child of children){
   if(!child.done)child.process.kill('SIGKILL');
  }
  for(const socket of sockets)socket.destroy();
 },(graceSeconds+2)*1000);
 void Promise.all(children.map(child=>child.closed)).then(()=>{
  clearTimeout(force);
  for(const socket of sockets)socket.destroy();
 });
}

function start(name,entry,heap,env,captureReady){
 const runtime=spawn(process.execPath,[
  '--max-old-space-size='+heap,'node_modules/@truefoundry/trueforge/dist/'+entry
 ],{env,stdio:['ignore',captureReady?'pipe':'inherit','inherit']});
 const child={process:runtime,done:false,closed:null};
 child.closed=new Promise(resolve=>runtime.once('close',()=>{
  child.done=true;
  resolve();
 }));
 children.push(child);
 runtime.once('error',error=>stop(1,'TrueForge '+name+' failed to start · '+error.code));
 runtime.once('exit',(code,signal)=>stop(1,'TrueForge '+name+' exited · '+(signal??code)));
 return runtime;
}

async function serverHealthy(){
 try{
  const response=await fetch(internalUrl+'/healthz',{
   signal:AbortSignal.any([abort.signal,AbortSignal.timeout(2000)]),redirect:'error'
  });
  await response.body?.cancel();
  return response.ok;
 }catch{return false;}
}

for(const signal of ['SIGTERM','SIGINT']){
 process.on(signal,()=>stop(0,'Stopping the supervised TrueForge service'));
}

try{
 const started=Date.now();
 const startup=setTimeout(()=>stop(1,'TrueForge startup did not become healthy before its deadline'),startupMs);
 abort.signal.addEventListener('abort',()=>clearTimeout(startup),{once:true});

 start('server','main.js',serverHeap,{
  ...process.env,HOST:'127.0.0.1',PORT:String(internalPort)
 });
 while(!await serverHealthy()){
  await delay(250,undefined,{signal:abort.signal});
 }

 // v0.188.0 has no controller health listener. Its structured startup record
 // is emitted after the control loops start. Keep controller logs readable.
 const controller=start('controller','controller-main.js',controllerHeap,{
  ...process.env,SERVER_URL:internalUrl,LOG_LEVEL:'info',NODE_ENV:'production'
 },true);
 const lines=createInterface({input:controller.stdout});
 await new Promise(resolve=>{
  abort.signal.addEventListener('abort',resolve,{once:true});
  lines.on('line',line=>{
   console.log(line);
   try{
    if(JSON.parse(line).message==='Controller started')resolve();
   }catch{}
  });
 });
 abort.signal.throwIfAborted();

 // A byte stream keeps the upstream API, SSE, and any upgrades intact.
 listener=createServer({pauseOnConnect:true},client=>{
  if(stopping){client.destroy();return;}
  const upstream=connect(internalPort,'127.0.0.1');
  for(const socket of [client,upstream]){
   sockets.add(socket);
   socket.once('close',()=>sockets.delete(socket));
  }
  client.on('error',()=>upstream.destroy());
  upstream.on('error',()=>client.destroy());
  client.on('close',()=>upstream.destroy());
  upstream.on('close',()=>client.destroy());
  client.pipe(upstream).pipe(client);
 });
 listener.on('error',error=>stop(1,'TrueForge service listener failed · '+error.code));
 await new Promise(resolve=>{
  abort.signal.addEventListener('abort',resolve,{once:true});
  listener.listen(port,process.env.HOST||'::',resolve);
 });
 abort.signal.throwIfAborted();
 clearTimeout(startup);
 console.log('TrueForge server and controller ready after '+(Date.now()-started)+' ms');

 let failures=0;
 while(!stopping){
  await delay(3000,undefined,{signal:abort.signal});
  failures=await serverHealthy()?0:failures+1;
  if(failures>=3)stop(1,'TrueForge server failed three consecutive health probes');
 }
}catch(error){
 if(!stopping)stop(1,'TrueForge supervisor failed · '+error.message);
}
