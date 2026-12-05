import {setTimeout as delay} from 'node:timers/promises';

export function createModelScheduler(limits,{windowMs=60000,now=Date.now}={}){
 const entries=new Map();
 const cooldowns=new Map();
 const limit=name=>limits[name]??limits['*'];
 function cool(name,ms){
  cooldowns.set(name,Math.max(cooldowns.get(name)||0,now()+ms));
 }
 function cooling(name){return Math.max(0,(cooldowns.get(name)||0)-now());}
 async function reserve(name,units,signal,{immediate=false}={}){
  const start=now();
  const cap=limit(name);
  if(cap&&units>cap)throw Object.assign(Error('Model limit is below iteration allowance'),{code:immediate?'quota_unavailable':'rate_limited'});
  while(true){
   signal.throwIfAborted();
   const rows=(entries.get(name)||[]).filter(row=>row.active||row.at+windowMs>now());
   const used=rows.reduce((sum,row)=>sum+row.units,0);
   if(!cooling(name)&&(!cap||used+units<=cap)){
    const row={at:now(),active:true,units};
    if(cap)entries.set(name,[...rows,row]);
    return {waitMs:Math.max(0,now()-start),metered:!!cap,settle(observed){
     row.active=false;
     row.at=now();
     if(Number.isInteger(observed)&&observed>=0)row.units=Math.max(0,observed);
    }};
   }
   if(immediate)throw Object.assign(Error('No immediate quota for assessment recovery'),{code:'quota_unavailable'});
   const earliest=rows.filter(row=>!row.active).reduce((time,row)=>Math.min(time,row.at+windowMs),Infinity);
   await delay(Math.min(windowMs,cooling(name)||Math.max(1,Math.min(250,earliest-now()))),undefined,{signal});
  }
 }
 return {reserve,cool,cooling};
}
