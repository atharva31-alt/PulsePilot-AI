export function orchestrate(stage, input){
 if(stage==='Alert received') return {summary:'Synthetic service alert received',references:['MET-01'],alert:input};
 if(stage==='Investigation planning') return {summary:'Run log and metrics analysis in parallel, then inspect the deployment',references:[],assignments:['Log Detective','Metrics Analyst','Root Cause']};
 if(stage==='Report and memory update') return {summary:'Incident report and historical signature saved',references:['LOG-02','CFG-01','MET-01']};
 return {summary:'Aligned the alert and configuration change with the first recurring error',references:['LOG-02','CFG-01','MET-01']};
}
