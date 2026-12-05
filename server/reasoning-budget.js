// Active time excludes approval waits. Model calls leave room for local safety checks and reporting.
const stageWeights={plan:1,assess:1,conclude:1.5,report:1};
export function reasoningBudget(stage,activeMs,{
 callMs=30000,stageTimeouts={},deadlineMs=120000,localReserveMs=14000,reportReserveMs=24000
}={}){
 const remainingMs=Math.max(0,deadlineMs-activeMs);
 const assessmentReserveMs=stage==='plan'?Math.min(20000,stageTimeouts.assess??callMs):0;
 const reserveMs=1000+(stage==='report'?0:localReserveMs+reportReserveMs+assessmentReserveMs);
 const stageLimitMs=stageTimeouts[stage]??Math.min(60000,Math.floor(callMs*(stageWeights[stage]??1)));
 const timeoutMs=Math.max(0,Math.min(stageLimitMs,remainingMs-reserveMs));
 return {remainingMs,timeoutMs};
}

// Use the pre-assessment reserve for an optional memory read as well as for planning.
export function memorySearchBudget(activeMs,options={}){
 return reasoningBudget('plan',activeMs,{...options,stageTimeouts:{
  ...options.stageTimeouts,plan:options.memorySearchTimeoutMs??20000
 }});
}
