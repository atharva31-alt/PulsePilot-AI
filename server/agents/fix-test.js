const strategies=['direct','staged','snapshot'];

export function propose(scenario,candidate,id){
 const strategy=strategies[candidate];
 const plan=strategy==='direct'
  ?'Restore the previous setting and reload the synthetic configuration.'
  :strategy==='staged'
   ?'Apply the last healthy value to a synthetic canary, verify its health, then promote it.'
   :'Replace the synthetic configuration record from the last healthy deployment snapshot.';
 return {id,summary:candidate===0?scenario.fix:`${scenario.fix} · ${strategy} restore`,candidate,strategy,plan,service:scenario.service,key:scenario.key,value:scenario.good,risk:'Low',impact:plan,rollback:'Restore the pre-remediation synthetic snapshot and verify its integrity.',eta:'10 seconds at quick speed',references:['CFG-01','MET-01']};
}

export function applyConfiguration(proposal,configuration){
 switch(proposal.strategy||strategies[proposal.candidate]){
  case 'direct':return {...configuration,current:proposal.value};
  case 'staged':{
   const canary={...configuration,current:proposal.value};
   if(canary.current!==configuration.previous)throw Error('Canary configuration does not match the healthy setting');
   return {...configuration,current:canary.current};
  }
  case 'snapshot':return {...configuration,current:configuration.previous};
  default:throw Error('Unknown configuration strategy');
 }
}

export function sandbox(proposal,scenario,evidence,fail){
 const config={...evidence.configuration};
 const isolated=fail?config:applyConfiguration(proposal,config);
 const after=isolated.current===scenario.good?{...evidence.metrics.baseline}:{...evidence.metrics.incident};
 const tests=[
  {name:'Configuration matches last healthy release',passed:isolated.current===scenario.good},
  {name:'P95 latency stays below 300 ms',passed:after.p95<300},
  {name:'Error rate stays below 1%',passed:after.error<1},
  {name:'Rollback snapshot preserves the starting configuration',passed:evidence.configuration.current===scenario.bad}
 ];
 return {proposal,tests,before:evidence.metrics.incident,after,passed:tests.every(test=>test.passed),sideEffects:'A synthetic configuration reload may briefly delay requests.',rollbackReady:tests.at(-1).passed};
}
