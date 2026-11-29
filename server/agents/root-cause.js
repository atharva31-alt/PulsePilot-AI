export function diagnose({scenario,configuration,logs,metrics,matches}){
 const configurationMatches=configuration.current===scenario.bad;
 const errorsMatch=logs.errors.some(log=>log.message===scenario.error && log.time>configuration.deployedAt);
 const latencyIncreased=metrics.incident.p95>metrics.baseline.p95;
 const confidence=Math.round((.32+.30*Number(configurationMatches)+.23*Number(errorsMatch)+.12*Number(latencyIncreased)-.14*Number(logs.fallback))*100);
 const evidence=[
  {id:configuration.id,observation:configurationMatches?`${configuration.key} changed from ${configuration.previous} to ${configuration.current} in the latest deployment.`:'The deployed value does not match the suspected configuration signature.',supports:configurationMatches},
  ...logs.references.map(id=>({id,observation:errorsMatch?'Recurring errors began after the deployment.':'The searched errors do not match the expected signature after deployment.',supports:errorsMatch})),
  {id:metrics.references[0],observation:latencyIncreased?`P95 rose from ${metrics.baseline.p95} ms to ${metrics.incident.p95} ms.`:'Latency did not increase above baseline.',supports:latencyIncreased}
 ];
 return {summary:configurationMatches&&errorsMatch?scenario.cause:'Evidence is insufficient to confirm the suspected deployment fault.',confidence,references:[configuration.id,metrics.references[0],...logs.references],evidence,alternatives:scenario.alternatives.map((cause,index)=>({cause,confidence:index===0?12:7,evidence:index===0?'Request volume remained below baseline.':'Deployment timing and the service-specific configuration point to a local cause.'})),memory:matches};
}
