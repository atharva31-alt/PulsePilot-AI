import {randomBytes,randomUUID} from 'node:crypto';
import {monitorUrl,checkWebsite} from './monitor-http.js';

const cookie='__Host-pulse_demo';

export function publicDemoConfig(env){
 if(env.PULSE_PUBLIC_DEMO!=='true')return null;
 if(env.PULSE_CLOUD!=='true')throw Error('PULSE_PUBLIC_DEMO requires PULSE_CLOUD=true');
 const origin=new URL(env.PULSE_PUBLIC_ORIGIN);
 if(origin.protocol!=='https:'||env.PULSE_PUBLIC_ORIGIN!==origin.origin)throw Error('Set PULSE_PUBLIC_ORIGIN to the exact HTTPS origin');
 const targets=new Set((env.PULSE_PUBLIC_MONITOR_URLS||'').split(',').map(v=>v.trim()).filter(Boolean).map(value=>{
  const url=monitorUrl(value);
  if(url.protocol!=='https:'||url.search)throw Error('Public monitoring requires HTTPS URLs without query strings');
  return url.href;
 }));
 if(targets.size>8)throw Error('Configure at most eight public monitoring URLs');
 const rpm=Number(env.PULSE_PUBLIC_MODEL_RPM??12);
 if(!Number.isInteger(rpm)||rpm<1||rpm>12)throw Error('PULSE_PUBLIC_MODEL_RPM must be an integer from 1 to 12');
 const existing=JSON.parse(env.TRUEFORGE_MODEL_RPM_LIMITS||'{}');
 const cap=(n,limit)=>Number.isInteger(n)&&n>0?Math.min(n,limit):limit;
 const ceiling=cap(existing['*'],rpm);
 const modelLimits=Object.fromEntries(Object.entries(existing).map(([name,n])=>[name,cap(n,ceiling)]));
 modelLimits['*']=ceiling;
 return {origin:origin.origin,targets,modelLimits};
}

function rateError(message){
 return Object.assign(Error(message),{status:429});
}

function windowLimit(max,ms,now){
 const times=[];
 return ()=>{
  const time=now();
  while(times.length&&times[0]<=time-ms)times.shift();
  if(times.length>=max)return false;
  times.push(time);
  return true;
 };
}

export function createPublicDemo(config,makeWorkspace,{
 now=Date.now,idleMs=600000,lifetimeMs=1800000,maxSessions=24,maxActive=4
}={}){
 const sessions=new Map();
 const closing=new Set();
 const admissions=windowLimit(20,60000,now);
 const requests=windowLimit(300,60000,now);
 const mutations=windowLimit(90,60000,now);
 const exports=windowLimit(30,60000,now);
 const launches=windowLimit(12,600000,now);
 const checks=windowLimit(20,60000,now);
 let activeChecks=0;
 let closed=false;

 function retire(id,workspace){
  sessions.delete(id);
  for(const stream of workspace.streams)stream.end('event: workspace-expired\ndata: {}\n\n');
  workspace.engine.reset();
  workspace.engine.close();
  const cleanup=workspace.monitoring.close();
  closing.add(cleanup);
  void cleanup.then(()=>closing.delete(cleanup),()=>closing.delete(cleanup));
 }
 function sweep(){
  const time=now();
  for(const [id,workspace] of sessions){
   if(workspace.expires<=time||workspace.touched+idleMs<=time)retire(id,workspace);
  }
 }
 const timer=setInterval(sweep,15000);
 timer.unref();

 function allowed(url){return config.targets.has(url.href);}
 async function check(service,options){
  if(activeChecks>=2||!checks())throw rateError('Public monitoring is busy. Try again shortly.');
  activeChecks++;
  try{return await checkWebsite(service,{...options,allowUrl:allowed});}
  finally{activeChecks--;}
 }

 return {
  async close(){
   closed=true;clearInterval(timer);
   for(const [id,workspace] of sessions)retire(id,workspace);
   await Promise.allSettled(closing);
  },
  receiveApprovalReceipt(operationId){
   return [...sessions.values()].some(workspace=>workspace.expires>now()&&workspace.touched+idleMs>now()&&workspace.engine.receiveApprovalReceipt(operationId));
  },
  admitIncident(workspace){
   if(workspace.incidents>=5)throw rateError('This demo workspace has reached its five-incident limit.');
   if(workspace.engine.hasActiveIncident())throw rateError('Finish your current incident before starting another.');
   if([...sessions.values()].filter(item=>item.engine.hasActiveIncident()).length>=maxActive||!launches())
    throw rateError('The demo is handling other incidents. Try again in a few minutes.');
  },
  middleware(req,res,next){
   res.set('Cache-Control','no-store');
   if(req.method==='POST'&&req.get('Origin')!==config.origin)return res.status(403).json({error:'Invalid demo origin'});
   if(/^\/(?:reset|trueforge)(?:\/|$)/i.test(req.path))return res.status(403).json({error:'Available only in protected deployments'});
   if(closed||!requests())return res.set('Retry-After','60').status(429).json({error:'Public demo request limit reached. Try again shortly.'});
   sweep();
   const cookies=(req.get('Cookie')||'').split(';').map(value=>value.trim()).filter(value=>value.startsWith(cookie+'='));
   let workspace=cookies.length===1?sessions.get(cookies[0].slice(cookie.length+1)):undefined;
   if(!workspace){
    if(req.method!=='GET'||req.path!=='/state')return res.status(401).json({error:'Demo workspace expired. Refresh to start a new workspace.'});
    if(sessions.size+closing.size>=maxSessions||!admissions())
     return res.set('Retry-After','60').status(429).json({error:'Public demo workspace limit reached. Try again shortly.'});
    const id=randomBytes(32).toString('base64url');
    workspace={...makeWorkspace({allowed,check}),token:randomUUID(),touched:now(),expires:now()+lifetimeMs,
     streams:new Set(),incidents:0,rate:windowLimit(60,60000,now),mutations:windowLimit(15,60000,now)};
    sessions.set(id,workspace);
    res.cookie(cookie,id,{secure:true,httpOnly:true,sameSite:'strict',path:'/',maxAge:lifetimeMs});
   }
   if(!workspace.rate())return res.set('Retry-After','60').status(429).json({error:'This workspace is sending requests too quickly.'});
   if(req.method==='POST'&&(!workspace.mutations()||!mutations()))
    return res.set('Retry-After','60').status(429).json({error:'Demo write limit reached. Try again shortly.'});
   if(req.path.endsWith('/report/pdf')&&!exports())
    return res.set('Retry-After','60').status(429).json({error:'Demo PDF export limit reached. Try again shortly.'});
   workspace.touched=now();
   res.locals.workspace=workspace;
   next();
  }
 };
}
