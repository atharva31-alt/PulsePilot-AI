import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {checkWebsite,monitorUrl} from './monitor-http.js';

export const serviceInput=z.strictObject({
 name:z.string().trim().min(1).max(80),url:z.string().trim().max(1000),
 description:z.string().trim().max(240).default(''),interval:z.number().int().min(30).max(86400).default(60),
 timeoutMs:z.number().int().min(1000).max(15000).default(5000),
 statusMin:z.number().int().min(200).max(599).default(200),
 statusMax:z.number().int().min(200).max(599).default(399),
 threshold:z.number().int().min(1).max(10).default(3),
 latencyMs:z.number().int().min(0).max(15000).default(0)
}).refine(s=>s.statusMin<=s.statusMax);
export const serviceAction=z.discriminatedUnion('action',[
 z.strictObject({action:z.literal('edit'),service:serviceInput}),
 z.strictObject({action:z.enum(['pause','resume','check','remove'])})
]);

export function createMonitoring(path,{check=checkWebsite,diagnose,clock=Date.now,auto=true,maxServices=50,minInterval=30,manualCooldownMs=10000,allowUrl=()=>true}={}){
 const db=new DatabaseSync(path);
 db.exec(`PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS monitored_services(id TEXT PRIMARY KEY,data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS monitored_checks(id INTEGER PRIMARY KEY,service_id TEXT NOT NULL,data TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS monitored_checks_service ON monitored_checks(service_id,id);
 CREATE TABLE IF NOT EXISTS monitored_incidents(id TEXT PRIMARY KEY,service_id TEXT NOT NULL,data TEXT NOT NULL)`);
 const active=new Map();
 const analysis=new Set();
 const cancel=new AbortController();
 let closed=false;
 const read=table=>db.prepare(`SELECT data FROM ${table} ORDER BY rowid DESC`).all().map(row=>JSON.parse(row.data));
 const putService=s=>db.prepare('INSERT INTO monitored_services VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(s.id,JSON.stringify(s));
 const putIncident=i=>db.prepare('INSERT INTO monitored_incidents VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(i.id,i.serviceId,JSON.stringify(i));
 const listChecks=id=>db.prepare('SELECT data FROM monitored_checks WHERE service_id=? ORDER BY id DESC LIMIT 100').all(id).map(r=>JSON.parse(r.data));
 const find=id=>{
  const row=db.prepare('SELECT data FROM monitored_services WHERE id=?').get(id);
  if(!row)throw Error('Service not found');
  return JSON.parse(row.data);
 };
 function validated(input){
  const service=serviceInput.parse(input);
  const url=monitorUrl(service.url);
  if(!allowUrl(url))throw Error('This URL is not available to monitor in the public demo');
  return {...service,url:url.href,interval:Math.max(minInterval,service.interval)};
 }
 function add(input){
  if(read('monitored_services').length>=maxServices)throw Error('The workspace supports up to '+maxServices+' monitored services');
  const s={...validated(input),id:randomUUID(),paused:false,nextAt:clock(),failures:0,checks:0,successes:0,responseTotal:0};
  putService(s);
  return s;
 }
 function run(id){
  if(closed)throw Error('Monitoring is stopping');
  if(active.has(id))return active.get(id);
  if(active.size>=3)throw Error('Monitoring is busy. Try again shortly.');
  const s=find(id);
  if(s.lastStart!==undefined&&clock()-s.lastStart<manualCooldownMs)throw Error('Wait '+manualCooldownMs/1000+' seconds between checks');
  s.lastStart=clock();
  s.nextAt=s.lastStart+s.interval*1000;
  putService(s);
  const job=Promise.resolve().then(async()=>{
   const observation=await check(s,{signal:cancel.signal});
   if(closed)return observation;
   const healthy=observation.outcome==='healthy';
   observation.id=randomUUID();
   s.last=observation;
   s.nextAt=clock()+s.interval*1000;
   s.checks++;
   if(observation.httpStatus!=null){
    s.responseTotal+=observation.responseMs;
    s.responses=(s.responses||0)+1;
   }
   s.failures=healthy?0:s.failures+1;
   if(healthy){s.successes++;s.lastSuccess=observation.checkedAt;}else s.lastFailure=observation.checkedAt;
   let incident=read('monitored_incidents').find(i=>i.serviceId===id&&!i.closedAt);
   let opened=false;
   if(incident&&healthy){incident.closedAt=observation.checkedAt;incident.recovery=observation;}
   else if(!incident&&s.failures>=s.threshold){
    incident={id:'MON-'+randomUUID().slice(0,8),serviceId:id,service:s.name,category:observation.outcome,
     openedAt:observation.checkedAt,evidence:[observation,...listChecks(id).slice(0,Math.min(9,s.failures-1))]};
    opened=true;
   }
   db.exec('BEGIN');
   try{
    db.prepare('INSERT INTO monitored_checks(service_id,data) VALUES(?,?)').run(id,JSON.stringify(observation));
    db.prepare('DELETE FROM monitored_checks WHERE service_id=? AND id NOT IN (SELECT id FROM monitored_checks WHERE service_id=? ORDER BY id DESC LIMIT 100)').run(id,id);
    putService(s);
    if(incident)putIncident(incident);
    db.exec('COMMIT');
   }catch(error){db.exec('ROLLBACK');throw error;}
   if(opened&&diagnose&&analysis.size<2){
    const task=Promise.resolve().then(()=>diagnose(incident,cancel.signal)).then(result=>{
     if(closed)return;
     const current=read('monitored_incidents').find(i=>i.id===incident.id);
     if(current)putIncident({...current,analysis:result});
    }).catch(()=>{}).finally(()=>analysis.delete(task));
    analysis.add(task);
   }
   return observation;
  }).finally(()=>active.delete(id));
  active.set(id,job);
  return job;
 }
 function tick(){
  if(closed)return;
  const due=read('monitored_services').filter(s=>!s.paused&&s.nextAt<=clock()).sort((a,b)=>a.nextAt-b.nextAt);
  for(const s of due){
   if(active.size>=3)break;
   if(!active.has(s.id))try{void run(s.id).catch(()=>{});}catch{}
  }
 }
 const timer=auto?setInterval(tick,1000):null;
 timer?.unref();
 function action(id,{action,service}){
  if(action==='check')return run(id);
  if(active.has(id))throw Error('A health check is in progress');
  const s=find(id);
  if(action==='remove'){
   db.exec('BEGIN');
   try{
    for(const table of ['monitored_checks','monitored_incidents'])db.prepare(`DELETE FROM ${table} WHERE service_id=?`).run(id);
    db.prepare('DELETE FROM monitored_services WHERE id=?').run(id);
    db.exec('COMMIT');
   }catch(error){db.exec('ROLLBACK');throw error;}
   return {removed:true};
  }
  if(action==='edit'){
   const next=validated(service);
   const url=next.url;
   // A monitored endpoint is the identity of its historical measurements.
   if(url!==s.url)throw Error('Register a new service to monitor a different URL');
   Object.assign(s,next,{url,nextAt:clock()+next.interval*1000});
  }else{
   s.paused=action==='pause';
   if(!s.paused)s.nextAt=clock()+10000;
  }
  putService(s);
  return s;
 }
 return {add,run,tick,action,incident:id=>{
  const row=db.prepare('SELECT data FROM monitored_incidents WHERE id=?').get(id);
  return row?JSON.parse(row.data):null;
 },snapshot:()=>({
  services:read('monitored_services').map(s=>({...s,latencyMs:s.latencyMs??0,checking:active.has(s.id),history:listChecks(s.id)})),
  incidents:read('monitored_incidents')
 }),async close(){
  closed=true;clearInterval(timer);cancel.abort();
  await Promise.allSettled([...active.values(),...analysis]);
  db.close();
 }};
}
