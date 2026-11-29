export const services = ['checkout-api','authentication-service','payment-service','database','cache-service','notification-service'];
export const baseline = { p50: 62, p95: 180, p99: 260, error: 0.3, requests: 1248, cpu: 42, memory: 54, connections: 34, hit: 97 };
export const scenarios = [
 ['checkout','Checkout API failure','checkout-api','CRITICAL','A deployment changed the checkout database endpoint to an invalid host.','ECONNREFUSED at db-primary-v2:5432','DB_HOST','db-primary','db-primary-v2','Roll back checkout configuration',{p95:2400,error:28,requests:915}],
 ['database','Database pool exhaustion','database','CRITICAL','The connection pool limit was lowered below peak demand.','POOL_TIMEOUT: connection limit reached','POOL_LIMIT','80','24','Restore connection pool limit',{p95:1870,error:17,connections:100}],
 ['memory','Service memory leak','authentication-service','HIGH','A new release retains expired session objects.','Heap retained by session cache','SESSION_CACHE','bounded','unbounded','Restore bounded session cache',{p95:1350,memory:98,cpu:86,error:9}],
 ['cache','Cache connectivity failure','cache-service','HIGH','A cache endpoint change caused cache misses and origin load.','CACHE_CONNECT_TIMEOUT','CACHE_HOST','cache-primary','cache-staging','Restore cache endpoint',{p95:980,hit:5,cpu:72,error:4}],
 ['payment','Payment service timeout','payment-service','CRITICAL','The downstream routing configuration points to a slow synthetic region.','UPSTREAM_TIMEOUT after 3000ms','PAYMENT_REGION','primary','secondary','Restore primary payment route',{p95:3000,error:22,requests:820}]
].map(([id,title,service,severity,cause,error,key,good,bad,fix,metrics])=>({id,title,service,severity,cause,error,key,good,bad,fix,metrics,alternatives:['Transient traffic surge','Unrelated upstream outage']}));
export function evidence(s, now){
 const at=(delta)=>new Date(now+delta).toISOString();
 return {
 logs:[
 {id:'LOG-01',time:at(-240000),level:'INFO',service:s.service,message:'Release deployed · build 2026.11.29'},
 {id:'LOG-02',time:at(-1500),level:'ERROR',service:s.service,message:s.error},
 {id:'LOG-03',time:at(-1000),level:'ERROR',service:s.service,message:s.error},
 {id:'LOG-04',time:at(0),level:'WARN',service:s.service,message:'Service-level objective breached'}
 ],
 configuration:{id:'CFG-01',key:s.key,previous:s.good,current:s.bad,deployedAt:at(-240000)},
 metrics:{id:'MET-01',baseline,incident:{...baseline,p50:Math.round(s.metrics.p95*.35),p99:Math.round(s.metrics.p95*1.45),...s.metrics}}
 };
}
