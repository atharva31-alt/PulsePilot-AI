export type Metrics={p50:number,p95:number,p99:number,error:number,requests:number,cpu:number,memory:number,connections:number,hit:number}
export type Log={id:string,time:string,level:string,service:string,message:string}
export type Timing={id:string,time:string,message:string,level:string}
export type Proposal={id:string,summary:string,service:string,risk:string,impact:string,eta:string,rollback:string,references:string[],candidate:number,key?:string,value?:string,source?:string,reason?:string,cautions?:string}
export type Decision={action:string,time:string,note?:string,proposalId:string,source?:ApprovalMode,approvalId?:string,toolCallId?:string,decisionId?:string,decidedAt?:string,receiptAt?:string}
export type ApprovalMode='native'|'local'
export type NativeApproval={status:string,approvalId?:string,toolCallId?:string,sessionId?:string,turnId?:string,requestedAt?:string,decisionId?:string,decidedAt?:string,model?:string,requestSchedulerWaitMs?:number,decisionSchedulerWaitMs?:number}
export const approvalLabel=(mode?:ApprovalMode)=>mode==='native'?'TrueForge-native approval':'Local demo approval'
export type TestRun={proposal:Proposal,tests:{name:string,passed:boolean}[],before:Metrics,after:Metrics,passed:boolean,sideEffects:string,rollbackReady:boolean}
export type MemoryTrace={status:string,timings?:{totalMs?:number,budgetMs?:number,quotaWaitMs?:number,turnMs?:number,beforeToolMs?:number,providerToolMs?:number,afterToolMs?:number,validationMs?:number,matchMs?:number},phase?:string,factCount?:number,activeFactCount?:number,source?:string,reason?:string,key?:string,eventId?:string,sessionId?:string,turnId?:string,timestamp?:string,includedInAssessment?:boolean,related?:{incidentId:string,priorOutcome:string,createdAt?:string,key?:string,finding?:{diagnosis:string,setting:string}}[]}
export type Memory={id:string,nativeMemory?:MemoryTrace,createdAt?:string,title:string,service:string,severity:string,seeded:boolean,cause:string,successfulFix:string,outcome:string,lessons:string,score?:number,influence?:string}
export type Diagnosis={summary:string,confidence?:number,references:string[],evidence?:{id:string,observation:string,supports:boolean}[],alternatives:{cause:string,confidence?:number,evidence:string}[],memory:Memory[],modelNote?:string,modelStatus?:string,certainty?:string,limitations?:string[],model?:string}
export type AgentNode={id:number,title:string,agent:string,status:string,start?:number,duration?:number,input?:unknown,output?:{summary?:string,references?:string[]},tools:unknown[],source?:string,model?:string,error?:string}
export type ModelAttempt={model:string,state:string,elapsedMs:number,schedulerWaitMs?:number,observedIterations?:number}
export type ModelCall={contextInspection?:{included:{id:string,source:string}[],excluded:{id:string,source:string}[],memoryIds:string[],estimatedTokens:number,bytes:number,budget:number,preparationMs:number},nativeCompaction?:{eventId:string,threadId:string,durationMs:number}[],stage:string,status:string,timeoutMs:number,budgetAtStartMs:number,remainingMs?:number,elapsedMs?:number,turnElapsedMs?:number,runtimeTurnMs?:number,phase?:string,validationIssue?:string,cancelTrigger?:string,cancelRequest?:string,runtimeCancellationReason?:string,sessionId?:string,turnId?:string,thinkingLevel?:string,thinkingBudget?:number,promptBytes?:number,discoveryMs?:number,sessionCreationMs?:number,turnCreationMs?:number,responseFormat?:string,attempts?:ModelAttempt[],fallbackReason?:string,observedIterations?:number,usage?:{total_input_tokens?:number,total_output_tokens?:number,total_reasoning_tokens?:number}}
export type Delegation={threadId:string,parentThreadId:string,toolCallId:string,sessionId?:string,turnId?:string,name:string,task:string,status:string,durationMs?:number,failure?:string,finding?:{summary:string,references:string[]}}
export type Investigation={mode:'pending'|'trueforge'|'hybrid'|'fallback'|'deterministic',model?:string,fallbackReason?:string,modelCalls?:ModelCall[],delegations?:Delegation[],delegationFallback?:string,approvalWaitMs:number,workflowMs?:number,reportReadyMs?:number,decisions:{stage:string,model:string,sessionId:string,turnId:string,output:unknown}[]}
export const investigationMode=(run?:Investigation)=>!run||run.mode==='deterministic'?'Deterministic simulation':run.mode==='pending'?'Connecting to TrueForge':run.mode==='fallback'?'Deterministic fallback':run.mode==='hybrid'?'Hybrid · AI and deterministic stages':'AI-driven investigation'
export type Incident={id:string,memoryRead?:MemoryTrace,memoryWrite?:MemoryTrace,title:string,scenario:{id:string,cause:string},service:string,severity:string,status:string,createdAt:string,restoredAt?:string,closedAt?:string,detectedAfterMs:number,current:Metrics,evidence:{logs:Log[],configuration:Record<string,string>,metrics:{baseline:Metrics,incident:Metrics}},nodes:AgentNode[],timeline:Timing[],root?:Diagnosis,investigation?:Investigation,proposal?:Proposal,sandbox:TestRun[],deadline?:number,audit:Decision[],approvalMode?:ApprovalMode,nativeApproval?:NativeApproval,report?:{summary:string,remainingRisks:string,lessons:string,nextSteps:string[],before:Metrics,after:Metrics,executed:boolean,rolledBack:boolean,modelSummary?:string,modelSummaryStatus?:string,modelRemainingRisks?:string,modelReferences?:string[],model?:string},recovery?:{summary:string,passed:boolean}}
export type Snapshot={nativeMemoryStatus?:string,incidents:Incident[],services:{name:string,status:string,metrics:Metrics,uptime:number}[],memory:Memory[],baseline:Metrics,latest?:string,scenarios:{id:string,title:string,service:string,severity:string}[],token?:string,modelEnabled?:boolean,trueForgeInvestigationEnabled?:boolean,nativeApprovalStatus?:'disabled'|'unverified'|'verified',nativeSubagentsStatus?:'disabled'|'unverified'|'verified'}
export const format=(value:string)=>value.replaceAll('_',' ').replace(/^./,letter=>letter.toUpperCase())
export const clock=(value:string)=>new Date(value).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})
export const date=(value:string)=>new Date(value).toLocaleString()
const metricLabel:Record<keyof Metrics,[string,string]>={
 requests:['Requests / sec',' rps'],error:['Error rate','%'],p95:['P95 latency',' ms'],p50:['P50 latency',' ms'],p99:['P99 latency',' ms'],cpu:['CPU utilization','%'],memory:['Memory usage','%'],connections:['Database connections',''],hit:['Cache hit rate','%']
}
export const metricKeys=Object.keys(metricLabel) as (keyof Metrics)[]
export const metricName=(key:keyof Metrics)=>metricLabel[key][0]
export const metricValue=(key:keyof Metrics,value:number)=>value.toLocaleString()+metricLabel[key][1]
export function download(filename:string,data:unknown){
 const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}))
 const link=document.createElement('a')
 link.href=url;link.download=filename;link.click()
 setTimeout(()=>URL.revokeObjectURL(url),500)
}
