import http from 'node:http';
import https from 'node:https';
import {BlockList,isIP} from 'node:net';
import {Resolver} from 'node:dns/promises';

const forbidden=new BlockList();
for(const [address,bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]])forbidden.addSubnet(address,bits,'ipv4');
for(const [address,bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]])forbidden.addSubnet(address,bits,'ipv6');
const global6=new BlockList();
global6.addSubnet('2000::',3,'ipv6');

export function publicAddress(address){
 const family=isIP(address);
 return family===4?!forbidden.check(address,'ipv4'):
  family===6&&global6.check(address,'ipv6')&&!forbidden.check(address,'ipv6');
}

function failure(code){return Object.assign(new Error(code),{code});}
function hostname(url){return url.hostname.replace(/^\[|\]$/g,'');}
export function monitorUrl(value){
 let url;
 try{url=new URL(value);}catch{throw failure('invalid_url');}
 const host=hostname(url);
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.port||
  (isIP(host)?!publicAddress(host):!host.includes('.')||/\.(?:local|localhost|internal|home\.arpa)\.?$/i.test(host)))throw failure('blocked_destination');
 url.hash='';
 return url;
}

async function resolvePublic(host,signal){
 const resolver=new Resolver({timeout:1800,tries:1});
 const abort=()=>resolver.cancel();
 signal.addEventListener('abort',abort,{once:true});
 try{
  signal.throwIfAborted();
  const answers=await Promise.allSettled([resolver.resolve4(host),resolver.resolve6(host)]);
  signal.throwIfAborted();
  // Only authoritative absence permits using the other family.
  if(answers.some(answer=>answer.status==='rejected'&&!['ENODATA','ENOTFOUND'].includes(answer.reason.code)))throw failure('dns_failure');
  return answers.flatMap(answer=>answer.status==='fulfilled'?answer.value:[]);
 }finally{signal.removeEventListener('abort',abort);}
}

function requestHeaders(url,address,signal){
 return new Promise((resolve,reject)=>{
  const transport=url.protocol==='https:'?https:http;
  const request=transport.get(url,{
   agent:false,signal,autoSelectFamily:false,maxHeaderSize:8192,
   lookup:(_host,_options,callback)=>callback(null,address,isIP(address))
  },response=>{
   const result={status:response.statusCode,location:response.headers.location};
   // Availability requires headers only. Discard the body without reading it.
   response.destroy();
   resolve(result);
  });
  request.on('error',reject);
 });
}

export async function checkWebsite(service,{resolve=resolvePublic,request=requestHeaders,signal:parent}={}){
 const start=performance.now();
 const timeout=AbortSignal.timeout(service.timeoutMs);
 const signal=parent?AbortSignal.any([timeout,parent]):timeout;
 let status;
 let outcome;
 try{
  let url=monitorUrl(service.url);
  for(let redirects=0;;redirects++){
   signal.throwIfAborted();
   const host=hostname(url);
   const addresses=isIP(host)?[host]:await resolve(host,signal);
   if(!addresses.length)throw failure('dns_failure');
   if(!addresses.every(publicAddress))throw failure('blocked_destination');
   const response=await request(url,addresses[0],signal);
   signal.throwIfAborted();
   status=response.status;
   if([301,302,303,307,308].includes(status)&&response.location){
    if(redirects===3)throw failure('redirect_limit');
    let destination;
    try{destination=new URL(response.location,url);}catch{throw failure('blocked_destination');}
    const next=monitorUrl(destination.href);
    if(url.protocol==='https:'&&next.protocol==='http:')throw failure('blocked_destination');
    url=next;
    continue;
   }
   outcome=status>=service.statusMin&&status<=service.statusMax?(service.latencyMs&&performance.now()-start>service.latencyMs?'slow_response':'healthy'):status>=500?'http_server_error':'unexpected_status';
   break;
  }
 }catch(error){
  const code=error.code||'';
  outcome=signal.aborted?'timeout':['blocked_destination','invalid_url','dns_failure','redirect_limit'].includes(code)?code:
   /CERT|TLS|SSL/.test(code)?'tls_failure':'connection_failure';
 }
 return {outcome,httpStatus:status??null,responseMs:Math.round(performance.now()-start),checkedAt:new Date().toISOString()};
}
