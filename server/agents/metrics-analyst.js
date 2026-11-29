export function analyze(metrics){
 const {baseline,incident}=metrics;
 return {summary:`P95 rose from ${baseline.p95} ms to ${incident.p95} ms. Error rate reached ${incident.error}%.`,references:[metrics.id],baseline,incident};
}
