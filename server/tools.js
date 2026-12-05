import {z} from 'zod';
import {operationBinding} from './native-approval.js';
import {verify} from './agents/recovery.js';
import {applyConfiguration} from './agents/fix-test.js';
const empty=z.object({}).strict();
const metrics=z.object({p50:z.number(),p95:z.number(),p99:z.number(),error:z.number(),requests:z.number(),cpu:z.number(),memory:z.number(),connections:z.number(),hit:z.number()});
const log=z.object({id:z.string(),time:z.iso.datetime(),level:z.enum(['ERROR','WARN','INFO']),service:z.string(),message:z.string()});
const list=z.array(log);
const configuration=z.object({id:z.string(),key:z.string(),previous:z.string(),current:z.string(),deployedAt:z.iso.datetime()});
const telemetry=z.object({id:z.string(),baseline:metrics,incident:metrics});
const applied=z.object({metrics,configuration:z.string()});
const health=z.object({summary:z.string(),references:z.array(z.string()),passed:z.boolean(),metrics});
export const registry={
 get_alert:[empty,z.object({service:z.string(),severity:z.enum(['HIGH','CRITICAL'])}),(i)=>({service:i.service,severity:i.severity})],
 search_logs:[z.object({query:z.string(),errorsOnly:z.boolean().default(false),after:z.iso.datetime().optional()}).strict(),list,(i,a)=>{if(i.failure==='tool')throw Error('Synthetic log index unavailable');return i.evidence.logs.filter(l=>l.message.includes(a.query)&&(!a.errorsOnly||l.level==='ERROR')&&(!a.after||l.time>=a.after));}],
 read_log_file:[empty,list,i=>i.evidence.logs.slice(-2)],
 get_metrics:[empty,telemetry,i=>i.evidence.metrics],
 inspect_config:[empty,configuration,i=>i.evidence.configuration],
 apply_remediation:[z.object({proposalId:z.string()}).strict(),applied,(i,a)=>{authorize(i,a);if(i.approvalMode==='native'&&i.nativeApproval.binding!==operationBinding(i))throw Error('Native approval does not match operation');if(i.status!=='remediating'||i.applied)throw Error('Remediation cannot execute in this state'); const applied=applyConfiguration(i.proposal,i.evidence.configuration);i.applied=true;i.snapshot={metrics:{...i.current},configuration:i.liveConfiguration};i.liveConfiguration=applied.current;i.current=i.failure==='remediation'?{...i.current}:{...i.evidence.metrics.baseline};if(i.failure!=='remediation')i.restoredAt=new Date().toISOString();return {metrics:i.current,configuration:i.liveConfiguration};}],
 verify_recovery:[empty,health,i=>verify(i.current)],
 rollback_remediation:[z.object({proposalId:z.string()}).strict(),applied.extend({intact:z.boolean()}),(i,a)=>{authorize(i,a);if(!i.snapshot||!i.applied||i.rolledBack||i.status!=='remediating')throw Error('No eligible snapshot');i.rolledBack=true;delete i.restoredAt;i.current={...i.snapshot.metrics};i.liveConfiguration=i.snapshot.configuration;return {metrics:i.current,configuration:i.liveConfiguration,intact:i.liveConfiguration===i.snapshot.configuration&&Object.entries(i.snapshot.metrics).every(([key,value])=>i.current[key]===value)};}]
};
function authorize(i,a){
 const decision=i.audit.at(-1);
 if(i.approvalMode==='native'){
  const request=i.nativeApproval;
  if(request?.status!=='approved'||!request.receiptAt||!request.decisionId||decision?.source!=='native'||
     decision?.decisionId!==request.decisionId||decision?.approvalId!==request.approvalId||request.proposalId!==a.proposalId)
   throw Error('Verified native TrueForge approval required');
 }
 if(decision?.action!=='approve'||decision.proposalId!==a.proposalId||i.proposal?.id!==a.proposalId||!i.sandbox.at(-1)?.passed||i.sandbox.at(-1)?.proposal.id!==a.proposalId)throw Error('Approved, passing proposal required');
}
export function execute(i,node,name,input={}){
 const start=Date.now();
 const call={name,input,timestamp:new Date(start).toISOString()};
 node.tools.push(call);
 try{
 const [args,result,run]=registry[name];
 const output=result.parse(run(i,args.parse(input)));
 Object.assign(call,{status:'ok',output,duration:Date.now()-start});
 return output;
 }catch(error){Object.assign(call,{status:'error',error:error.message,duration:Date.now()-start});throw error;}
}
