const measure=value=>Math.ceil(Buffer.byteLength(JSON.stringify(value))/3);
function compact(record){
 return Object.fromEntries(Object.entries(record).map(([key,value])=>[key,typeof value==='string'?value.slice(0,360):value]));
}

export function assembleContext(observations,historical=[],maxTokens=3200,base={}){
 const start=performance.now();
 const priorities={inspect_config:0,get_metrics:1,search_logs:2,read_log_file:2};
 const rows=observations.flatMap(({tool,records})=>records.map(record=>({source:tool,record})));
 rows.sort((a,b)=>(priorities[a.source]??3)-(priorities[b.source]??3)||
  Number(b.record.level==='ERROR')-Number(a.record.level==='ERROR'));
 const included=[],excluded=[],records=[],history=[];
 const used=new Set();
 for(const {source,record} of rows){
  if(used.has(record.id))continue;
  used.add(record.id);
  const candidate=compact(record);
  if(measure({...base,records:[...records,candidate]})<=maxTokens){
   records.push(candidate);included.push({id:candidate.id,source});
  }else excluded.push({id:record.id,source});
 }
 for(const item of historical.slice(0,4)){
  const {incidentId,service,priorOutcome,finding}=item;
  const candidate={incidentId,service,priorOutcome,finding:finding?{diagnosis:finding.diagnosis,setting:finding.setting}:undefined};
  if(measure({...base,records,historical:[...history,candidate]})<=maxTokens)history.push(candidate);
 }
 const payload={...base,records,...(history.length?{historical:history}:{})};
 return {payload,inspection:{included,excluded,memoryIds:history.map(item=>item.incidentId),estimatedTokens:measure(payload),
  bytes:Buffer.byteLength(JSON.stringify(payload)),budget:maxTokens,preparationMs:performance.now()-start}};
}

export function compactionEvidence(events){
 return events.filter(event=>event.type==='thread.context_compaction_finished'&&
  typeof event.id==='string'&&typeof event.thread_id==='string'&&Number.isInteger(event.duration_ms)&&event.duration_ms>=0)
  .map(event=>({eventId:event.id,threadId:event.thread_id,durationMs:event.duration_ms}));
}
