// Active time excludes approval waits. Keep recovery and the local report available when AI runs out of time.
export function reasoningBudget(stage,activeMs,{
 callMs=30000,deadlineMs=120000,localReserveMs=14000,reportReserveMs=15000
}={}){
 const remainingMs=Math.max(0,deadlineMs-activeMs);
 const reserveMs=stage==='report'?1000:localReserveMs+reportReserveMs;
 // Leave one second for the adapter's best-effort cancellation before the next stage.
 const timeoutMs=Math.max(0,Math.min(callMs,remainingMs-reserveMs-(stage==='report'?0:1000)));
 return {remainingMs,timeoutMs};
}
