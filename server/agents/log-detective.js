export function triage(logs, fallback){
 const errors=logs.filter(log=>log.level==='ERROR');
 return {summary:errors.length ? `${errors.length} matching errors: ${errors[0].message}` : 'No matching error records',references:errors.map(log=>log.id),fallback,errors};
}
