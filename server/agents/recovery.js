export function verify(metrics){
 return {summary:metrics.p95<300 && metrics.error<1?'Service returned to baseline':'Recovery thresholds were missed',references:['MET-01'],passed:metrics.p95<300 && metrics.error<1,metrics};
}
