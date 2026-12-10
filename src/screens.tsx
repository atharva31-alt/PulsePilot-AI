import {useState} from 'react'
import {TrueForgeRuntime} from './trueforge-settings'
import {ArrowDownToLine,Check,ChevronRight,Clipboard,FileText,FlaskConical,GitBranch,RotateCcw,Search,ShieldCheck,X} from 'lucide-react'
import {Badge,Chart,Countdown,Empty,Modal,Panel,Timeline} from './ui'
import {approvalLabel,clock,date,download,format,investigationMode,metricKeys,metricName,metricValue,type Incident,type Proposal,type Log,type Metrics,type Snapshot} from './model'

export function IncidentList({state,open,launch}:{state:Snapshot,open:(id:string)=>void,launch:()=>void}){
 const [severity,setSeverity]=useState('All severities')
 const [query,setQuery]=useState('')
 const list=state.incidents.filter(i=>(severity==='All severities'||i.severity===severity)&&[i.id,i.title,i.service].join(' ').toLowerCase().includes(query.toLowerCase()))
 return <Panel title="Incident records" action={<span className="micro-label">{list.length} results</span>}>
  <div className="filters"><label className="search-input"><Search size={16}/><input aria-label="Search incidents" placeholder="Search incidents…" value={query} onChange={e=>setQuery(e.target.value)}/></label><select aria-label="Severity" value={severity} onChange={e=>setSeverity(e.target.value)}><option>All severities</option><option>CRITICAL</option><option>HIGH</option></select></div>
  {!list.length?<Empty title="No matching incidents" action={<button onClick={launch} className="button secondary">Simulate an incident</button>}/>:<div className="table-wrap"><table><thead><tr><th>Incident</th><th>Severity</th><th>Status</th><th>Detected</th></tr></thead><tbody>{list.map(i=><tr key={i.id}><td><button className="table-link" onClick={()=>open(i.id)}>{i.title}<small>{i.id} · {i.service}</small></button></td><td><Badge value={i.severity}/></td><td><Badge value={i.status}/></td><td>{date(i.createdAt)}</td></tr>)}</tbody></table></div>}
 </Panel>
}
export function Logs({logs,notify}:{logs:Log[],notify:(text:string)=>void}){
 const [search,setSearch]=useState('')
 const [level,setLevel]=useState('All levels')
 const [service,setService]=useState('All services')
 const [after,setAfter]=useState('')
 const [before,setBefore]=useState('')
 const filtered=logs.filter(l=>(level==='All levels'||level===l.level)&&(service==='All services'||service===l.service)&&(!after||Date.parse(l.time)>=Date.parse(after))&&(!before||Date.parse(l.time)<=Date.parse(before))&&JSON.stringify(l).toLowerCase().includes(search.toLowerCase()))
 return <Panel title="Log explorer" action={<button className="button secondary small" onClick={()=>download('pulsepilot-logs.json',filtered)}><ArrowDownToLine size={15}/>Export JSON</button>}>
  <div className="filters"><label className="search-input"><Search size={16}/><input aria-label="Search logs" placeholder="Search log records…" value={search} onChange={e=>setSearch(e.target.value)}/></label>
   <select value={level} onChange={e=>setLevel(e.target.value)} aria-label="Log level"><option>All levels</option>{['ERROR','WARN','INFO'].map(l=><option key={l}>{l}</option>)}</select>
   <select value={service} onChange={e=>setService(e.target.value)} aria-label="Log service"><option>All services</option>{[...new Set(logs.map(l=>l.service))].map(s=><option key={s}>{s}</option>)}</select>
   <label className="inline muted">From <input type="datetime-local" value={after} onChange={e=>setAfter(e.target.value)}/></label><label className="inline muted">To <input type="datetime-local" value={before} onChange={e=>setBefore(e.target.value)}/></label>
  </div>
  {!filtered.length?<Empty title="No matching log records">Start a simulation or adjust the filters.</Empty>:<div className="log-list">{filtered.map((l,i)=><details className={l.level==='ERROR'?'log error':'log'} key={l.time+l.id+i}><summary><code>{l.id}</code><small>{clock(l.time)}</small><Badge value={l.level}/><strong>{l.message}</strong><small>{l.service}</small></summary><pre>{JSON.stringify(l,null,2)}</pre><button className="button secondary small" onClick={()=>navigator.clipboard.writeText(JSON.stringify(l,null,2)).then(()=>notify('Log copied')).catch(()=>notify('Clipboard unavailable'))}><Clipboard size={14}/>Copy record</button></details>)}</div>}
 </Panel>
}
export function MetricExplorer({baseline,incident,service}:{baseline:Metrics,incident?:Incident,service?:string}){
 const [metric,setMetric]=useState<keyof Metrics>('p95')
 const [compare,setCompare]=useState(true)
 return <Panel title={service?service+' telemetry':'Metric explorer'} action={<label className="inline muted"><input type="checkbox" checked={compare} onChange={e=>setCompare(e.target.checked)}/>Compare incident phases</label>}>
  <div className="filters metric-filters">{metricKeys.map(key=><button className={'button secondary small '+(key===metric?'selected':'')} key={key} onClick={()=>setMetric(key)}>{metricName(key)}</button>)}</div>
  <div className="metric-caption"><strong>{metricValue(metric,(incident?.current||baseline)[metric])}</strong><span className="muted">{metricName(metric)} · Synthetic</span></div>
  <Chart baseline={baseline} metrics={incident?.current||baseline} incident={incident} metric={metric} compare={compare}/>
  {incident&&<div className="annotation"><GitBranch size={16}/><span>Deployment · {date(incident.evidence.configuration.deployedAt)} · <code>{incident.evidence.configuration.id}</code></span><span>Alert · {date(incident.createdAt)}</span></div>}
 </Panel>
}
export function Observability({state,initial,notify}:{state:Snapshot,initial:string,notify:(text:string)=>void}){
 const [service,setService]=useState(initial)
 const incidents=state.incidents.filter(i=>!service||i.service===service)
 return <><div className="view-toolbar"><label className="inline muted">Service <select value={service} onChange={e=>setService(e.target.value)}><option value="">All services</option>{state.services.map(s=><option key={s.name}>{s.name}</option>)}</select></label></div>
  <MetricExplorer baseline={state.baseline} incident={incidents[0]} service={service}/>
  <Logs logs={incidents.flatMap(i=>i.evidence.logs)} notify={notify}/>
 </>
}
export function Hypotheses({incident,evidence}:{incident:Incident,evidence:(id:string)=>void}){
 const root=incident.root
 return <Panel title="Root cause assessment" action={root&&<span className="micro-label">{root.confidence!=null?root.confidence+'% confidence':format(root.certainty||'unassessed')}</span>}>{!root?<Empty title="Diagnosis in progress"/>:<div className="panel-body">
  <strong>{root.summary}</strong>
  {root.modelStatus&&<div className="annotation"><strong>{root.modelStatus}</strong>{root.modelNote&&<span>{root.modelNote}</span>}</div>}
  <div className="tags">{root.references.map(id=><button className="button secondary small" key={id} onClick={()=>evidence(id)}>{id}</button>)}</div>
  {root.evidence?.map(item=><div className="record" key={item.id}><div><strong>{item.supports?'Supporting evidence':'Contradictory evidence'}</strong><p>{item.observation}</p></div><button className="button secondary small" onClick={()=>evidence(item.id)}>{item.id}</button></div>)}
  {root.limitations?.map(limitation=><p key={limitation}>{limitation}</p>)}
  {root.alternatives.map(a=><div className="record" key={a.cause}><div><strong>{a.cause}</strong><p>{a.evidence}</p></div><span>{a.confidence!=null&&`${a.confidence}%`}</span></div>)}
  {root.memory.map(m=><div className="record" key={m.id}><div><strong>{m.title} · {m.id}</strong><p>{m.influence}</p></div><span>{m.score}% match</span></div>)}
 </div>}</Panel>
}
export function Audit({incident}:{incident:Incident}){
 return <Panel title="Approval audit trail">{!incident.audit.length?<Empty title="No decisions recorded"/>:<div className="panel-body">{incident.audit.map((a,n)=><div className="record" key={n}><div><strong>{format(a.action)} · {approvalLabel(a.source)}</strong><p>{a.note||a.proposalId}</p>{a.approvalId&&<p>Approval <code>{a.approvalId}</code></p>}{a.decisionId&&<p>Decision <code>{a.decisionId}</code> · {a.decidedAt&&date(a.decidedAt)}</p>}</div><small>{date(a.time)}</small></div>)}</div>}</Panel>
}
export function Sandbox({incident}:{incident?:Incident}){
 if(!incident)return <Panel title="Isolated synthetic environment"><Empty title="No sandbox runs">A proposed remediation is required to start testing.</Empty></Panel>
 const running=incident.nodes[8].status==='running'
 return <Panel title="Isolated synthetic environment" action={<FlaskConical size={18} className="muted"/>}>
  {running&&<div className="annotation"><FlaskConical size={16}/>Running sandbox checks…</div>}
  {incident.status==='escalated'&&incident.sandbox.length>0&&incident.sandbox.every(run=>!run.passed)&&
   <div className="annotation"><strong>Remediation blocked</strong><span>Every candidate failed sandbox validation. Approval was never requested.</span></div>}
  {!incident.sandbox.length&&!running&&<Empty title="No completed sandbox tests"/>}
  <div className="panel-body">{incident.sandbox.map(run=><section className="test-run" key={run.proposal.id}>
   <div className="record"><div><small className="muted">Candidate {run.proposal.candidate+1}</small><h3>{run.proposal.summary}</h3></div><Badge value={run.passed?'Passed':'failed'}/></div>
   {run.tests.map(test=><div className="test-case" key={test.name}>{test.passed?<Check size={16} className="green"/>:<X size={16} className="red"/>}{test.name}</div>)}
   <div className="annotation"><span>P95 {run.before.p95} → {run.after.p95} ms</span><span>Error rate {run.before.error}% → {run.after.error}%</span></div>
   <p>{run.sideEffects} Risk is {run.proposal.risk.toLowerCase()}. Rollback {run.rollbackReady?'snapshot verified':'snapshot invalid'}.</p>
  </section>)}</div>
 </Panel>
}
export function Approvals({incidents,decide}:{incidents:Incident[],decide:(i:Incident,action:string,note:string)=>Promise<void>}){
 const [notes,setNotes]=useState<Record<string,string>>({})
 const [busy,setBusy]=useState(false)
 const [confirm,setConfirm]=useState<{id:string,proposalId:string}>()
 const pending=incidents.filter((i):i is Incident&{proposal:Proposal,deadline:number}=>i.status==='awaiting_approval'&&!!i.proposal&&!!i.deadline)
 const target=confirm&&pending.find(i=>i.id===confirm.id&&i.proposal.id===confirm.proposalId)
 const audits=incidents.filter(i=>i.audit.length)
 const submitting=incidents.filter(i=>i.status==='approving')
 return <>
  {submitting.map(i=><Panel key={i.id} title={i.title}><div className="panel-body" role="status">Verifying native decision · {i.nativeApproval?.approvalId}</div></Panel>)}
  {!pending.length&&!submitting.length&&<Panel title="Pending approvals"><Empty title="You're all caught up">Tested proposals appear here when an operator decision is required.</Empty></Panel>}
  {pending.map(i=><Panel key={i.id} title={i.proposal.summary} action={<Countdown deadline={i.deadline}/>}>
   <div className="panel-body"><div className="inline"><Badge value={i.severity}/><code>{i.service}</code><span className="micro-label">Risk: {i.proposal.risk}</span></div>
    <p><strong>{approvalLabel(i.approvalMode)}</strong>{i.nativeApproval?.approvalId&&<> · Pending · <code>{i.nativeApproval.approvalId}</code>{i.nativeApproval.requestedAt&&<> · {date(i.nativeApproval.requestedAt)}</>}</>}</p>
    {i.proposal.key&&<p>Configuration <code>{i.proposal.key}</code> · <code>{i.evidence.configuration.current}</code> → <code>{i.proposal.value}</code></p>}
    <p>{i.root?.summary}</p>{i.proposal.source&&<div className="annotation"><strong>TrueForge recommendation</strong><span>{i.proposal.reason} {i.proposal.cautions}</span></div>}<div className="facts"><div><small>Expected impact</small><strong>{i.proposal.impact}</strong></div><div><small>Rollback policy</small><strong>{i.proposal.rollback}</strong></div><div><small>Estimated recovery</small><strong>{i.proposal.eta}</strong></div></div>
    <div className="tags">{i.proposal.references.map(id=><span key={id} className="micro-label">{id}</span>)}<details><summary>Supporting evidence</summary><pre>{JSON.stringify({configuration:i.evidence.configuration,metrics:i.evidence.metrics},null,2)}</pre></details></div>
    <p className="green">{i.sandbox.at(-1)?.tests.filter(t=>t.passed).length} sandbox checks passed</p>
    <label className="field">Operator note<textarea placeholder="Add a decision note (optional)" value={notes[i.id]||''} maxLength={500} onChange={e=>setNotes({...notes,[i.id]:e.target.value})}/></label>
    <div className="actions approval-actions">{[['approve','Approve remediation'],['reject','Reject'],['modify','Request Modification']].map(([action,text])=><button key={action} className={'button '+(action==='approve'?'primary':action==='reject'?'secondary danger':'secondary')} disabled={busy} onClick={async()=>{if(action==='approve'){setConfirm({id:i.id,proposalId:i.proposal.id});return}setBusy(true);try{await decide(i,action,notes[i.id]||'')}finally{setBusy(false)}}}>{text}</button>)}</div>
   </div>
  </Panel>)}
  {target&&<Modal title="Confirm simulated remediation" close={()=>setConfirm(undefined)}>
   <p>{target.proposal.summary}</p><p className="muted"><code>{target.service}</code> · {approvalLabel(target.approvalMode)}</p>
   <div className="actions end"><button data-dialog-focus className="button secondary" onClick={()=>setConfirm(undefined)}>Cancel</button><button className="button primary" disabled={busy} onClick={async()=>{setConfirm(undefined);setBusy(true);try{await decide(target,'approve',notes[target.id]||'')}finally{setBusy(false)}}}>Confirm approval</button></div>
  </Modal>}
  {pending.map(i=><Sandbox key={i.id} incident={i}/>)}
  {audits.map(i=><div key={i.id} className="audit-block"><h3>{i.id} · {i.title}</h3><Audit incident={i}/></div>)}
 </>
}
export function Detail({incident,baseline,notify,go}:{incident:Incident,baseline:Metrics,notify:(text:string)=>void,go:(page:string)=>void}){
 const [tab,setTab]=useState('Overview')
 const [reference,setReference]=useState('')
 const evidence=(id:string)=>{setReference(id);setTab(id.startsWith('LOG')?'Logs':id.startsWith('MET')?'Metrics':'Overview')}
 return <>
  <Panel title={incident.title} action={<div className="inline"><Badge value={incident.severity}/><Badge value={incident.status}/></div>}>
   <div className="panel-body"><div className="facts"><div><small>Incident</small><strong>{incident.id}</strong></div><div><small>Affected service</small><strong>{incident.service}</strong></div><div><small>Detected</small><strong>{date(incident.createdAt)}</strong></div><div><small>Duration</small><strong>{Math.max(0,Math.round(((incident.closedAt?Date.parse(incident.closedAt):Date.now())-Date.parse(incident.createdAt))/1000))} s</strong></div></div><p>{incident.evidence.logs.at(-1)?.message} for {incident.service}.</p><div className="inline"><progress max={incident.nodes.length} value={incident.nodes.filter(n=>n.status==='completed').length}/><span className="muted">{incident.nodes.filter(n=>n.status==='completed').length}/{incident.nodes.length} stages complete</span></div></div>
   <nav className="tabs" aria-label="Incident sections">{['Overview','Logs','Metrics','Root Cause','Remediation','Activity'].map(x=><button key={x} aria-current={tab===x?'page':undefined} onClick={()=>{setReference('');setTab(x)}}>{x}</button>)}</nav>
  </Panel>
  {reference&&<div className="annotation">Selected evidence <code>{reference}</code></div>}
  {tab==='Overview'&&<div className="dual"><Panel title="Configuration evidence"><div className="panel-body"><pre>{JSON.stringify(incident.evidence.configuration,null,2)}</pre></div></Panel><Panel title="Agent assignments"><div className="panel-body">{[...new Set(incident.nodes.map(n=>n.agent))].map(agent=><div className="record" key={agent}><strong>{agent}</strong><small>{incident.nodes.filter(n=>n.agent===agent&&n.status==='completed').length} complete</small></div>)}<button className="button secondary" onClick={()=>go('Live Agent Workflow?id='+incident.id)}>Inspect workflow</button></div></Panel></div>}
  {tab==='Logs'&&<Logs logs={reference?incident.evidence.logs.filter(l=>l.id===reference):incident.evidence.logs} notify={notify}/>}
  {tab==='Metrics'&&<MetricExplorer baseline={baseline} incident={incident}/>}
  {tab==='Root Cause'&&<Hypotheses incident={incident} evidence={evidence}/>}
  {tab==='Remediation'&&<>{incident.report&&<Panel title="Remediation outcome"><div className="panel-body"><p>{incident.report.summary}</p><RemediationOutcome incident={incident}/></div></Panel>}<Sandbox incident={incident}/><Audit incident={incident}/><div className="actions">{incident.status==='awaiting_approval'&&<button className="button primary" onClick={()=>go('Approval Center')}>Review approval</button>}{incident.report&&<button className="button secondary" onClick={()=>go('Reports?id='+incident.id)}>View incident report</button>}</div></>}
  {tab==='Activity'&&<Panel title="Incident timeline"><Timeline events={incident.timeline}/></Panel>}
 </>
}
export function MemoryEvidence({incident}:{incident:Incident}){
 const {memoryRead:read,memoryWrite:write}=incident
 if(!read&&!write)return null
 return <Panel title="Incident memory"><div className="panel-body">
  {read&&<div className="record"><div><strong>{read.source} · {format(read.status)}</strong>
   {read.reason&&<p>{format(read.reason)}</p>}
   {read.factCount!=null&&<p>Search returned {read.factCount} facts · {read.activeFactCount} active</p>}
   {read.timings&&<details><summary>Retrieval timing</summary>
    <p>{[
     ['Total',read.timings.totalMs],['Budget',read.timings.budgetMs],['Quota wait',read.timings.quotaWaitMs],
     ['Turn',read.timings.turnMs],['Before memory tool',read.timings.beforeToolMs],['Provider tool',read.timings.providerToolMs],
     ['After memory tool',read.timings.afterToolMs],['Validation',read.timings.validationMs],['Signature matching',read.timings.matchMs]
    ].filter(([,ms])=>ms!=null).map(([label,ms])=>`${label} ${ms} ms`).join(' · ')}</p>
   </details>}
   {read.timestamp&&<p>Retrieved {date(read.timestamp)} · <code>{read.eventId}</code></p>}
   {read.includedInAssessment&&<p>Provided to the Orchestrator as historical context.</p>}
   {read.related?.map(item=><p key={item.incidentId}><code>{item.incidentId}</code> · {format(item.priorOutcome)}{item.finding&&` · ${item.finding.diagnosis} · ${item.finding.setting}`}</p>)}
  </div></div>}
  {write&&<div className="record"><div><strong>Native write · {format(write.status)}</strong>{write.reconciled&&<p>Verified from a persisted tool receipt after timeout.</p>}<p>{write.reason&&format(write.reason)} {write.timestamp&&date(write.timestamp)} <code>{write.key}</code></p>{write.timings&&<p>Budget {write.timings.budgetMs??'—'} ms · elapsed {write.timings.totalMs??'—'} ms · queued {write.timings.quotaWaitMs??'—'} ms · provider tool {write.timings.providerToolMs??'—'} ms</p>}</div></div>}
 </div></Panel>
}
export function MemoryScreen({state,initial}:{state:Snapshot,initial:string}){
 const [query,setQuery]=useState(initial)
 const records=state.memory.filter(m=>[m.title,m.service,m.id,m.cause].join(' ').toLowerCase().includes(query.toLowerCase()))
 const recent=state.incidents.find(i=>i.memoryRead||i.memoryWrite)
 return <><Panel title="Historical incident signatures" action={<div className="inline"><span className="micro-label">{state.nativeMemoryStatus==='verified'?'TrueForge verified · SQLite history':'Local SQLite'}</span><span className="micro-label">{records.length} records</span></div>}>
  <div className="filters"><label className="search-input"><Search size={16}/><input aria-label="Search memory" placeholder="Search by incident, service or cause…" value={query} onChange={e=>setQuery(e.target.value)}/></label></div>
  <div className="panel-body">{!records.length&&<Empty title="No matching historical incidents"/>}{records.map(m=><details className="memory-record" key={m.id}><summary><span><strong>{m.title}</strong><small>{m.id} · {m.service} · {m.seeded?'Seeded synthetic incident':'Simulation run'}{m.createdAt&&' · '+date(m.createdAt)}</small></span><Badge value={m.outcome}/></summary><p>{m.cause||'Cause was not determined'}</p><p>{m.successfulFix||'No successful fix recorded'}</p><p>{m.lessons}</p>{m.nativeMemory&&<p>TrueForge write · {format(m.nativeMemory.status)}{m.nativeMemory.reason&&' · '+format(m.nativeMemory.reason)} {m.nativeMemory.timestamp&&date(m.nativeMemory.timestamp)} <code>{m.nativeMemory.key}</code></p>}<details><summary>Stored evidence and decisions</summary><pre>{JSON.stringify(m,null,2)}</pre></details></details>)}</div>
 </Panel>{recent&&<MemoryEvidence incident={recent}/>}</>
}
function RemediationOutcome({incident}:{incident:Incident}){
 const {report,recovery}=incident
 if(!report)return null
 return <>
  <p>{report.executed?'Remediation was applied in the synthetic environment.':'No remediation was applied.'}</p>
  {recovery?.first&&<p>Verification after applying the change · P95 {recovery.first.metrics.p95} ms · Error rate {recovery.first.metrics.error}%</p>}
  {recovery?.summary&&<p>{recovery.summary}</p>}
  <p>P95 {report.before.p95} → {report.after.p95} ms · Error rate {report.before.error}% → {report.after.error}%</p>
 </>
}
export function Reports({incident}:{incident?:Incident}){
 if(!incident?.report)return <Panel title="Incident reports"><Empty title="No report available">Reports are generated when an incident reaches its final state.</Empty></Panel>
 const {report}=incident
 const endpoint='/api/incidents/'+incident.id+'/report/'
 return <div className="print-report"><MemoryEvidence incident={incident}/><Panel title={incident.title} action={<div className="actions"><a className="button secondary small" href={endpoint+'json'} download>JSON</a><button className="button secondary small" onClick={()=>window.print()}>Print</button><a className="button primary small" href={endpoint+'pdf'} download><ArrowDownToLine size={15}/>PDF</a></div>}>
  <div className="panel-body"><div className="inline"><FileText size={18}/><code>{incident.id}</code><Badge value={incident.severity}/><Badge value={incident.status}/></div><p>{report.summary}</p>
  {incident.investigation&&<p>{investigationMode(incident.investigation)} · {((incident.investigation.reportReadyMs??incident.investigation.workflowMs??0)/1000).toFixed(1)} s active · {(incident.investigation.approvalWaitMs/1000).toFixed(1)} s awaiting approval</p>}
  {report.modelSummary&&<><h3>TrueForge summary · {report.model}</h3><p>{report.modelSummary}</p><p>{report.modelRemainingRisks}</p><p>Evidence {report.modelReferences?.join(', ')}</p></>}
  {report.modelSummaryStatus==='pending'&&<p role="status">Generating TrueForge report summary…</p>}
  {report.modelSummaryStatus==='deterministic_fallback'&&<p>Report summary · deterministic fallback</p>}
  {incident.root&&<><h3>Probable root cause</h3><p>{incident.root.summary} ({incident.root.confidence!=null?incident.root.confidence+'% confidence':format(incident.root.certainty||'unassessed')})</p></>}
  <h3>Recovery and remediation</h3><p>{incident.proposal?.summary||'No proposal recorded'}</p><RemediationOutcome incident={incident}/>
  {incident.root?.modelNote&&<div className="annotation"><strong>Optional Ollama briefing</strong><span>{incident.root.modelNote}</span></div>}
  <h3>Lessons and next steps</h3><p>{report.remainingRisks} {report.lessons}</p><ul>{report.nextSteps.map(step=><li key={step}>{step}</li>)}</ul>
  <details><summary>Evidence records</summary><pre>{JSON.stringify(incident.evidence,null,2)}</pre></details></div>
 </Panel><Audit incident={incident}/><Sandbox incident={incident}/><Panel title="Incident timeline"><Timeline events={incident.timeline}/></Panel></div>
}

export type Preferences={speed:number,timeout:number,failure:string}
export function Settings({publicDemo,preferences,setPreferences,theme,toggleTheme,reset,guide,token,investigationEnabled,nativeApprovalStatus,nativeSubagentsStatus,nativeMemoryStatus}:{publicDemo?:boolean,preferences:Preferences,setPreferences:(p:Preferences)=>void,theme:string,toggleTheme:()=>void,reset:()=>void,guide:()=>void,token:string,investigationEnabled:boolean,nativeApprovalStatus?:Snapshot['nativeApprovalStatus'],nativeSubagentsStatus?:Snapshot['nativeSubagentsStatus'],nativeMemoryStatus?:Snapshot['nativeMemoryStatus']}){
 return <div className="dual settings-grid"><Panel title="Simulation settings"><div className="panel-body settings">
  <label className="field">Simulation speed<select value={preferences.speed} onChange={e=>setPreferences({...preferences,speed:Number(e.target.value)})}><option value="0.45">Accelerated · 4 seconds</option><option value="1">Quick · ~10 seconds</option><option value="26">Presentation · ~3 minutes</option></select></label>
  <label className="field">Approval timeout (seconds)<input type="number" min="1" max="3600" value={preferences.timeout} onChange={e=>setPreferences({...preferences,timeout:Number(e.target.value)})}/></label>
  <label className="field">Failure injection<select value={preferences.failure} onChange={e=>setPreferences({...preferences,failure:e.target.value})}><option value="none">No failure</option><option value="tool">Log tool unavailable</option><option value="candidate">First sandbox candidate fails</option><option value="sandbox">All sandbox candidates fail</option><option value="remediation">Post-remediation verification fails</option></select></label>
  <div className="actions"><button className="button secondary" onClick={toggleTheme}>Switch to {theme==='dark'?'light':'dark'} mode</button><button className="button secondary" onClick={guide}>Demo guide <ChevronRight size={15}/></button></div>
  {!publicDemo&&<button className="button secondary danger" onClick={reset}><RotateCcw size={15}/>Reset demo</button>}
 </div></Panel><Panel title="TrueForge integration" action={<ShieldCheck size={17} className="muted"/>}>{publicDemo?<div className="panel-body"><p>Runtime administration is available in protected mode. Incident Memory is private to this demo workspace.</p></div>:<TrueForgeRuntime token={token} investigationEnabled={investigationEnabled} nativeEnabled={!!nativeApprovalStatus&&nativeApprovalStatus!=='disabled'}/>}<div className="panel-body">
 <div className="record"><strong>Tool Approval</strong><span className="micro-label">{nativeApprovalStatus==='verified'?'TrueForge verified':nativeApprovalStatus==='unverified'?'Native enabled · awaiting verification':'Local demo'}</span></div>
 <div className="record"><strong>Sub-Agents</strong><span className="micro-label">{nativeSubagentsStatus==='verified'?'TrueForge verified':nativeSubagentsStatus==='unverified'?'Awaiting native execution':'Local workflow'}</span></div>
 <div className="record"><strong>Memory</strong><span className="micro-label">{nativeMemoryStatus==='verified'?'TrueForge verified':nativeMemoryStatus==='unverified'?'Awaiting native retrieval':'Local SQLite'}</span></div>
 {['Context Engineering','Tool registry and reusable skills','Sandboxed Code Execution'].map(s=><div className="record" key={s}><strong>{s}</strong><span className="micro-label">Local</span></div>)}
 <p className="muted">The other TrueForge-native capabilities are planned for subsequent phases.</p>
 </div></Panel></div>
}
