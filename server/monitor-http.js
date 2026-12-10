import http from 'node:http';
import https from 'node:https';
import {BlockList,isIP} from 'node:net';
import {lookup,Resolver} from 'node:dns/promises';

const forbidden=new BlockList();
for(const [address,bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]])forbidden.addSubnet(address,bits,'ipv4');
for(const [address,bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]])forbidden.addSubnet(address,bits,'ipv6');
// Azure WireServer is a platform endpoint despite its globally routed address.
forbidden.addAddress('168.63.129.16');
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

const temporaryDnsErrors=new Set(['EAI_AGAIN','ECONNREFUSED','ETIMEOUT','ETIMEDOUT','ESERVFAIL','EREFUSED']);
const absentDnsErrors=new Set(['ENODATA','ENOTFOUND']);
const safeCodes=new Set([...temporaryDnsErrors,...absentDnsErrors,'DNS_BUSY','DNS_ERROR','ECONNRESET',
 'EHOSTUNREACH','ENETUNREACH','CERT_HAS_EXPIRED','CERT_NOT_YET_VALID','ERR_TLS_CERT_ALTNAME_INVALID',
 'DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_VERIFY_LEAF_SIGNATURE',
 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY','ERR_SSL_WRONG_VERSION_NUMBER','ABORT_ERR']);

function bounded(promise,signal){
 return new Promise((resolve,reject)=>{
  const abort=()=>{signal.removeEventListener('abort',abort);reject(signal.reason);};
  signal.addEventListener('abort',abort,{once:true});
  // The underlying operation can settle after cancellation. Consume that result.
  promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  if(signal.aborted)abort();
 });
}

async function directLookup(host,signal){
 const resolver=new Resolver({timeout:900,tries:1});
 const abort=()=>resolver.cancel();
 signal.addEventListener('abort',abort,{once:true});
 try{
  signal.throwIfAborted();
  const answers=await Promise.allSettled([resolver.resolve4(host),resolver.resolve6(host)]);
  signal.throwIfAborted();
  const inconclusive=answers.find(answer=>answer.status==='rejected'&&!absentDnsErrors.has(answer.reason.code));
  if(inconclusive)throw inconclusive.reason;
  return answers.flatMap(answer=>answer.status==='fulfilled'?answer.value:[]);
 }finally{signal.removeEventListener('abort',abort);}
}

export function createMonitorResolver({system=lookup,direct=directLookup}={}){
 const pending=new Map();
 return async function resolvePublic(host,signal,diagnostics={}){
  signal.throwIfAborted();
  diagnostics.dnsMethod='system';
  let operation=pending.get(host);
  if(operation?.abandoned){
   diagnostics.dnsErrorCode='DNS_BUSY';
   throw failure('dns_failure');
  }
  if(!operation){
   // getaddrinfo cannot be cancelled once submitted. Keep its slot until it settles.
   if(pending.size>=6){
    diagnostics.dnsErrorCode='DNS_BUSY';
    throw failure('dns_failure');
   }
   operation={promise:Promise.resolve().then(()=>system(host,{all:true,order:'ipv4first'})),abandoned:false};
   pending.set(host,operation);
   const cleanup=()=>pending.delete(host);
   operation.promise.then(cleanup,cleanup);
  }
  try{
   return (await bounded(operation.promise,signal)).map(result=>result.address);
  }catch(error){
   if(signal.aborted){operation.abandoned=true;signal.throwIfAborted();}
   diagnostics.dnsErrorCode=safeCodes.has(error.code)?error.code:'DNS_ERROR';
   if(!temporaryDnsErrors.has(error.code))throw failure('dns_failure');
   diagnostics.systemDnsErrorCode=diagnostics.dnsErrorCode;
   diagnostics.dnsMethod='configured DNS fallback';
   delete diagnostics.dnsErrorCode;
   const fallbackSignal=AbortSignal.any([signal,AbortSignal.timeout(1200)]);
   try{return await bounded(Promise.resolve().then(()=>direct(host,fallbackSignal)),fallbackSignal);}
   catch(fallbackError){
    signal.throwIfAborted();
    diagnostics.dnsErrorCode=fallbackSignal.aborted?'ETIMEOUT':safeCodes.has(fallbackError.code)?fallbackError.code:'DNS_ERROR';
    throw failure('dns_failure');
   }
  }
 };
}

const resolvePublic=createMonitorResolver();

export function requestHeaders(url,address,signal,transport=url.protocol==='https:'?https:http){
 return new Promise((resolve,reject)=>{
  const request=transport.get(url,{
   agent:false,signal,autoSelectFamily:false,family:isIP(address),maxHeaderSize:8192,
   ...(url.protocol==='https:'?{rejectUnauthorized:true}:{}),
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

export async function checkWebsite(service,{resolve=resolvePublic,request=requestHeaders,signal:parent,allowUrl=()=>true}={}){
 const start=performance.now();
 const timeout=AbortSignal.timeout(service.timeoutMs);
 const signal=parent?AbortSignal.any([timeout,parent]):timeout;
 let status;
 let outcome;
 const diagnostics={};
 try{
  let url=monitorUrl(service.url);
  for(let redirects=0;;redirects++){
   signal.throwIfAborted();
   if(!allowUrl(url))throw failure('blocked_destination');
   const host=hostname(url);
   status=undefined;
   diagnostics.phase='dns';
   diagnostics.dnsMethod=isIP(host)?'IP literal':'resolver';
   delete diagnostics.dnsErrorCode;
   delete diagnostics.systemDnsErrorCode;
   const dnsStart=performance.now();
   let addresses;
   try{addresses=isIP(host)?[host]:await bounded(Promise.resolve().then(()=>resolve(host,signal,diagnostics)),signal);}
   finally{diagnostics.dnsDurationMs=(diagnostics.dnsDurationMs||0)+Math.round(performance.now()-dnsStart);}
   signal.throwIfAborted();
   if(!addresses.length){diagnostics.dnsErrorCode='ENODATA';throw failure('dns_failure');}
   if(!addresses.every(publicAddress))throw failure('blocked_destination');
   diagnostics.phase='http';
   const httpStart=performance.now();
   let response;
   try{response=await bounded(Promise.resolve().then(()=>request(url,addresses[0],signal)),signal);}
   finally{diagnostics.httpDurationMs=(diagnostics.httpDurationMs||0)+Math.round(performance.now()-httpStart);}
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
   diagnostics.phase='response';
   outcome=status>=service.statusMin&&status<=service.statusMax?(service.latencyMs&&performance.now()-start>service.latencyMs?'slow_response':'healthy'):status>=500?'http_server_error':'unexpected_status';
   break;
  }
 }catch(error){
  const code=error.code||'';
  if(safeCodes.has(code))diagnostics.errorCode=code;
  if(diagnostics.phase==='dns'&&signal.aborted)diagnostics.dnsErrorCode=parent?.aborted?'ABORT_ERR':'ETIMEOUT';
  outcome=signal.aborted?(parent?.aborted?'cancelled':'timeout'):
   diagnostics.phase==='dns'&&code!=='blocked_destination'?'dns_failure':['blocked_destination','invalid_url','dns_failure','redirect_limit'].includes(code)?code:
   code==='ECONNREFUSED'?'connection_refused':code==='ETIMEDOUT'?'timeout':
   /CERT|TLS|SSL/.test(code)?'tls_failure':'connection_failure';
 }
 return {outcome,httpStatus:status??null,responseMs:Math.round(performance.now()-start),checkedAt:new Date().toISOString(),diagnostics};
}
