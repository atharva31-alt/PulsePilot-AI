import {z} from 'zod';
import {parseArgs} from 'node:util';
import {createTrueForgeAdapter} from '../server/trueforge.js';
import {approvalPath,nativeApprovalSettings} from '../server/native-approval.js';

try{process.loadEnvFile();}catch(error){if(error.code!=='ENOENT')throw error;}
const {values:{rotate}}=parseArgs({options:{rotate:{type:'boolean'}}});
const settings=nativeApprovalSettings();
if(!settings)throw Error('Enable TRUEFORGE_NATIVE_APPROVAL before registering the connector');
const origin=new URL(process.env.TRUEFORGE_APPROVAL_MCP_ORIGIN||'http://127.0.0.1:'+(process.env.PORT||5173));
const cloudOrigin=process.env.PULSE_CLOUD==='true'&&origin.protocol==='http:'&&origin.port==='5174'&&(
 origin.hostname==='pulsepilot'||/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.railway\.internal$/.test(origin.hostname)
);
if((!cloudOrigin&&!['127.0.0.1','localhost','[::1]'].includes(origin.hostname))||origin.username||origin.password||origin.pathname!=='/'||
   origin.search||origin.hash||!['http:','https:'].includes(origin.protocol))
 throw Error('The Phase 3 MCP bridge origin must be loopback or the private Compose or Railway bridge');
const transport=createTrueForgeAdapter().approvalTransport;
try{
 const url=new URL(approvalPath,origin).href;
 const signal=AbortSignal.timeout(5000);
 if(rotate){
  const {data}=await transport.request('/settings/mcp-servers',z.object({data:z.array(z.object({name:z.string(),manifest:z.object({url:z.string().optional(),type:z.string()})}))}),signal);
  if(!data.some(entry=>entry.name===settings.name&&entry.manifest.type==='remote'&&entry.manifest.url===url))
   throw Error('Connector name and URL must match before rotation');
 }
 await transport.request('/settings/mcp-servers',z.unknown(),signal,{
  manifest:{
   type:'remote',name:settings.name,url,
   description:'Gated authorization handoff for a sandbox-tested PulsePilot synthetic remediation.',
   auth:{type:'header',headers:{Authorization:'Bearer '+settings.secret}}
  }
 },rotate?'PUT':'POST');
 console.log((rotate?'Rotated credentials for ':'Registered TrueForge connector ')+settings.name);
}catch{
 console.error('Could not register the connector. Check the TrueForge URL, credentials, outbound allowlist, and whether the connector name already exists.');
 process.exitCode=1;
}
