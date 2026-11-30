import {z} from 'zod';
import {createTrueForgeAdapter} from '../server/trueforge.js';
import {approvalPath,nativeApprovalSettings} from '../server/native-approval.js';

try{process.loadEnvFile();}catch(error){if(error.code!=='ENOENT')throw error;}
const settings=nativeApprovalSettings();
if(!settings)throw Error('Enable TRUEFORGE_NATIVE_APPROVAL before registering the connector');
const origin=new URL(process.env.TRUEFORGE_APPROVAL_MCP_ORIGIN||'http://127.0.0.1:'+(process.env.PORT||5173));
if(!['127.0.0.1','localhost','[::1]'].includes(origin.hostname)||origin.username||origin.password||origin.pathname!=='/'||
   origin.search||origin.hash||!['http:','https:'].includes(origin.protocol))
 throw Error('The Phase 3 MCP bridge origin must be loopback');
const transport=createTrueForgeAdapter().approvalTransport;
try{
 await transport.request('/settings/mcp-servers',z.unknown(),AbortSignal.timeout(5000),{
  manifest:{
   type:'remote',name:settings.name,url:new URL(approvalPath,origin).href,
   description:'Gated authorization handoff for a sandbox-tested PulsePilot synthetic remediation.',
   auth:{type:'header',headers:{Authorization:'Bearer '+settings.secret}}
  }
 });
 console.log('Registered TrueForge connector '+settings.name);
}catch{
 console.error('Could not register the connector. Check the TrueForge URL, credentials, loopback allowlist, and whether the connector name already exists.');
 process.exitCode=1;
}
