export function executionMode(investigation){
 if(investigation?.mode==='trueforge')return 'ai_driven';
 if(investigation?.mode==='hybrid')return 'hybrid';
 return 'deterministic';
}
export function compileReport(i, summary){
 return {
  id:i.id,title:i.title,summary,status:i.status,severity:i.severity,service:i.service,
  detectedAt:i.createdAt,closedAt:i.closedAt,root:i.root,evidence:i.evidence,
  approvalMode:i.approvalMode||'local',nativeApproval:i.nativeApproval,
  memoryRead:i.memoryRead,memoryWrite:i.memoryWrite,
  proposal:i.proposal,executed:!!i.applied,rolledBack:!!i.rolledBack,audit:i.audit,
  sandbox:i.sandbox,before:i.evidence.metrics.incident,after:i.current,
  recovery:i.recovery||null,timeline:i.timeline,
  executionMode:executionMode(i.investigation),investigation:i.investigation,
  remainingRisks:i.status==='resolved'?'Monitor for recurrence after the next deployment.':'The service remains affected and requires manual review.',
  lessons:i.root?.source==='TrueForge'?'Review the cited evidence and remaining uncertainties before the next deployment.':`Validate ${i.scenario.key} before deploying.`,
  nextSteps:['Add a configuration validation check to CI','Review the synthetic service metrics after the next deployment']
 };
}
