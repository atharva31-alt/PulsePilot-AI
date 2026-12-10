import {useEffect,useRef,useState,type FormEvent} from 'react'
import {Activity,Box,Cloud,GitFork,Globe,Triangle} from 'lucide-react'
import {CartesianGrid,Line,LineChart,ResponsiveContainer,Tooltip,XAxis,YAxis} from 'recharts'
import {Badge,Empty,Modal,Panel} from './ui'
import {date,format} from './model'

type Check={id:string,outcome:string,httpStatus:number|null,responseMs:number,checkedAt:string,diagnostics?:{
 phase?:string,dnsMethod?:string,dnsDurationMs?:number,httpDurationMs?:number,dnsErrorCode?:string,systemDnsErrorCode?:string,errorCode?:string
}}
type Settings={name:string,url:string,description:string,interval:number,timeoutMs:number,statusMin:number,statusMax:number,threshold:number,latencyMs:number}
type Service=Settings&{id:string,paused:boolean,checking:boolean,checks:number,successes:number,failures:number,responses?:number,responseTotal:number,lastSuccess?:string,lastFailure?:string,last?:Check,history:Check[]}
type Incident={id:string,serviceId:string,service:string,category:string,openedAt:string,closedAt?:string,evidence:Check[],recovery?:Check,analysis?:{mode:string,observations:string,possibleCauses?:string[],recommendations:string[],missing:string[],references?:string[]}}
type State={services:Service[],incidents:Incident[]}
const defaults:Settings={name:'',url:'',description:'',interval:60,timeoutMs:5000,statusMin:200,statusMax:399,threshold:3,latencyMs:0}
const planned=[
 ['GitHub',GitFork,'Repository and deployment information'],['Vercel',Triangle,'Hosting and deployment logs'],
 ['AWS',Cloud,'Cloud infrastructure'],['Prometheus',Activity,'Application metrics'],['Docker',Box,'Container health and logs']
] as const
const resultLabel=(outcome:string)=>outcome==='dns_failure'?'DNS resolution failed':outcome==='blocked_destination'?'Security-blocked destination':outcome==='unexpected_status'?'HTTP status mismatch':outcome==='tls_failure'?'TLS connection failed':format(outcome)
const checkExplanations:Record<string,string>={
 dns_failure:'The monitoring machine could not resolve this hostname. Other networks may still be able to reach it.',
 blocked_destination:'The monitor blocked a destination that does not meet public network safety requirements.',
 timeout:'This monitor did not finish its check before the deadline.',
 connection_refused:'The monitoring connection was refused before an HTTP response arrived.',
 tls_failure:'The monitor could not establish a verified HTTPS connection.',
 unexpected_status:'The endpoint responded with an HTTP status outside the configured range.',
 healthy:'The endpoint responded within the configured status and timing limits.'
}
function CheckDiagnostics({check}:{check:Check}){
 const d=check.diagnostics
 return <div className="check-diagnostics">
  <p>{checkExplanations[check.outcome]||'This result describes a check from the monitoring machine.'}</p>
  {d&&<p className="muted">{[
   d.phase&&'Phase '+d.phase,d.dnsMethod&&'DNS '+d.dnsMethod,d.dnsDurationMs!=null&&'DNS '+d.dnsDurationMs+' ms',
   d.httpDurationMs!=null&&'HTTP '+d.httpDurationMs+' ms',d.systemDnsErrorCode&&'System DNS '+d.systemDnsErrorCode,
   d.dnsErrorCode&&'DNS error '+d.dnsErrorCode,d.errorCode&&'Network '+d.errorCode
  ].filter(item=>item!==false&&!!item).join(' · ')}</p>}
 </div>
}
const displayStatus=(s:Service)=>s.paused?'Paused':s.checks===0?'Pending first check':
 s.last?.outcome==='healthy'?'Healthy':s.failures>=s.threshold&&!['dns_failure','blocked_destination','unexpected_status'].includes(s.last?.outcome||'')?'Unavailable to monitor':'Degraded'
const percentage=(ok:number,total:number)=>total?(100*ok/total).toFixed(1)+'%':'—'
const time=(value?:string)=>value?date(value):'—'
const numberFields=[
 ['interval','Monitoring interval (seconds)',30,86400],['timeoutMs','Timeout (milliseconds)',1000,15000],
 ['statusMin','Minimum HTTP status',200,599],['statusMax','Maximum HTTP status',200,599],
 ['threshold','Failures before incident',1,10],['latencyMs','Slow response limit (ms, 0 disables)',0,15000]
] as const

function CheckHistory({checks}:{checks:Check[]}){
 return checks.length?<div className="table-wrap"><table><thead><tr><th>Checked</th><th>Result</th><th>HTTP</th><th>Duration</th></tr></thead><tbody>
 {checks.map(check=><tr key={check.id}><td>{time(check.checkedAt)}</td><td><details><summary>{resultLabel(check.outcome)}</summary><CheckDiagnostics check={check}/></details></td><td>{check.httpStatus??'—'}</td><td>{check.responseMs} ms</td></tr>)}
 </tbody></table></div>:<Empty title="No observations yet"/>
}
function Incidents({incidents}:{incidents:Incident[]}){
 return <Panel title="Monitoring incidents"><div className="panel-body">{!incidents.length&&<Empty title="No monitoring incidents"/>}
 {incidents.map(i=><details className="memory-record" key={i.id}><summary><span><strong>{i.service} · {resultLabel(i.category)}</strong><small>{i.id} · {time(i.openedAt)}</small></span><Badge value={i.closedAt?'resolved':'active'}/></summary>
  {i.closedAt&&<p>Recovery observed {time(i.closedAt)} · HTTP {i.recovery?.httpStatus??'—'}</p>}
  <a className="button secondary small" href={'/api/monitoring/incidents/'+i.id+'/report'} download>Download JSON report</a>
  <h3>External observations</h3><CheckHistory checks={i.evidence}/>
  {i.analysis?<><p><strong>{i.analysis.mode}</strong> · {i.analysis.observations}</p>
   <p>Unavailable evidence · {i.analysis.missing.join(', ')}</p>
   {!!i.analysis.possibleCauses?.length&&<p>Possible causes · {i.analysis.possibleCauses.join(' · ')}</p>}
   <ul>{i.analysis.recommendations.map(item=><li key={item}>{item}</li>)}</ul>
   {i.analysis.references?.length&&<p>Evidence · <code>{i.analysis.references.join(', ')}</code></p>}
  </>:<p>Internal logs, deployments, and infrastructure evidence are unavailable.</p>}
 </details>)}</div></Panel>
}

export function Monitoring({publicMonitorUrls,page,token,go,id}:{publicMonitorUrls?:string[],page:string,token:string,go:(path:string)=>void,id:string|null}){
 const [data,setData]=useState<State>()
 const [error,setError]=useState('')
 const [notice,setNotice]=useState('')
 const [edit,setEdit]=useState<{id?:string,values:Settings}>()
 const [remove,setRemove]=useState<Service>()
 const [busy,setBusy]=useState(false)
 const [formError,setFormError]=useState('')
 const pendingRefresh=useRef<AbortController>(null)
 const mutation=useRef(false)
 async function refresh(){
  pendingRefresh.current?.abort()
  const controller=new AbortController()
  pendingRefresh.current=controller
  const {signal}=controller
  try{
   const response=await fetch('/api/monitoring',{signal})
   if(!response.ok)throw Error('Could not load monitoring data.')
   const snapshot=await response.json()
   if(!signal?.aborted){setData(snapshot);setError('')}
  }catch(e){if(!signal.aborted)setError(e instanceof Error?e.message:'Could not load monitoring data.')}
  finally{if(pendingRefresh.current===controller)pendingRefresh.current=null}
 }
 useEffect(()=>{
  void refresh()
  const timer=setInterval(()=>{if(!pendingRefresh.current&&!mutation.current)void refresh()},5000)
  return ()=>{clearInterval(timer);pendingRefresh.current?.abort()}
 },[])
 async function write(path:string,payload:unknown){
  const response=await fetch('/api/monitoring'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Pulse-Token':token},body:JSON.stringify(payload)})
  const output=await response.json()
  if(!response.ok)throw Error(output.details?'Check the URL, status range and monitoring settings.':format(output.error||'Request failed'))
  return output
 }
 async function act(service:Service,action:string){
  if(mutation.current)return
  mutation.current=true
  setBusy(true);setNotice('')
  try{
   const result=await write('/'+service.id,{action})
   setRemove(undefined)
   setNotice(action==='check'?'Check completed · '+resultLabel(result.outcome):'Service '+({pause:'paused',resume:'resumed',remove:'removed'}[action]||'updated'))
   if(action==='remove'&&id)go('Connected Services')
   await refresh()
  }catch(e){setNotice(e instanceof Error?e.message:'Request failed')}
  finally{mutation.current=false;setBusy(false)}
 }
 async function submit(event:FormEvent){
  event.preventDefault()
  if(!edit||mutation.current)return
  mutation.current=true
  setFormError('');setBusy(true)
  try{
   const result=await write(edit.id?'/'+edit.id:'',edit.id?{action:'edit',service:edit.values}:edit.values)
   setNotice(edit.id?'Service settings saved':result.last?'Service registered · first check '+resultLabel(result.last.outcome):'Service registered · first check pending')
   setEdit(undefined);await refresh()
  }catch(e){setFormError(e instanceof Error?e.message:'Request failed')}
  finally{mutation.current=false;setBusy(false)}
 }
 const start=(service?:Service)=>{
  const values=service?Object.fromEntries(Object.keys(defaults).map(key=>[key,service[key as keyof Settings]])) as Settings:defaults
  setFormError('');setEdit({id:service?.id,values})
 }
 const selected=data?.services.find(s=>s.id===id)
 if(!data)return <Panel title="Monitoring data"><Empty title={error||'Loading connected services…'} action={error&&<button className="button secondary" onClick={()=>void refresh()}>Retry</button>}/></Panel>
 const {services,incidents}=data
 const checked=services.reduce((sum,s)=>sum+s.checks,0),successful=services.reduce((sum,s)=>sum+s.successes,0)
 const timed=services.reduce((sum,s)=>sum+(s.responses||0),0)
 const metrics=[
  ['Connected services',services.length],['Healthy',services.filter(s=>displayStatus(s)==='Healthy').length],
  ['Unavailable to monitor',services.filter(s=>displayStatus(s)==='Unavailable to monitor').length],['Degraded',services.filter(s=>displayStatus(s)==='Degraded').length],
  ['Active incidents',incidents.filter(i=>!i.closedAt).length],['Average response',timed?Math.round(services.reduce((sum,s)=>sum+s.responseTotal,0)/timed)+' ms':'—'],
  ['Observed uptime',percentage(successful,checked)]
 ]
 return <>
 {page==='Connected Services'&&publicMonitorUrls&&<div className="annotation"><span>{publicMonitorUrls.length?'Public monitoring checks only these URLs, at intervals of at least five minutes.':'Public monitoring targets are not configured.'}</span>{publicMonitorUrls.map(url=><code key={url}>{url}</code>)}</div>}
 {error&&<p role="alert">{error}</p>}{notice&&<div role="status" className="annotation">{notice}</div>}
 {page==='Live Overview'&&<>
  <div className="stat-grid">{metrics.map(([label,value])=><article key={label} className="stat panel"><div className="stat-top">{label}</div><strong>{value}</strong></article>)}</div>
  <p className="muted">Observed uptime is the share of recorded checks that passed their configured expectations.</p>
  <Panel title="Recent monitoring activity" action={<button className="button secondary small" onClick={()=>go('Connected Services')}>Manage services</button>}>
   <CheckHistory checks={services.flatMap(s=>s.history).sort((a,b)=>b.checkedAt.localeCompare(a.checkedAt)).slice(0,8)}/>
  </Panel><Incidents incidents={incidents.slice(0,5)}/>
 </>}
 {page==='Monitoring Incidents'&&<Incidents incidents={incidents}/>}
 {page==='Connected Services'&&<>
  {selected?<><Panel title={selected.name} action={<button className="text-button" onClick={()=>go('Connected Services')}>All services</button>}>
   <div className="panel-body"><p className="monitor-url">{selected.url}</p>{selected.description&&<p>{selected.description}</p>}
   <div className="facts">{[['Status',displayStatus(selected)],['Observed uptime',percentage(selected.successes,selected.checks)],
    ['Consecutive failures',selected.failures],['Last success',time(selected.lastSuccess)],['Last failure',time(selected.lastFailure)],
    ['Latest check',time(selected.last?.checkedAt)]].map(([name,value])=><div key={name}><small>{name}</small><strong>{value}</strong></div>)}</div>
   <p className="muted">Observed uptime · {selected.successes} passed out of {selected.checks} recorded checks.</p>
   {selected.last&&<CheckDiagnostics check={selected.last}/>}
   <div className="actions">
    <button className="button primary" disabled={busy||selected.checking} onClick={()=>void act(selected,'check')}>Run health check</button>
    <button className="button secondary" disabled={busy||selected.checking} onClick={()=>void act(selected,selected.paused?'resume':'pause')}>{selected.paused?'Resume':'Pause'}</button>
    <button className="button secondary" disabled={busy||selected.checking} onClick={()=>start(selected)}>Edit settings</button>
    <button className="button secondary danger" disabled={busy||selected.checking} onClick={()=>setRemove(selected)}>Remove service</button>
   </div></div></Panel>
   <Panel title="Observed response time">{selected.history.filter(c=>c.httpStatus!=null).length>=2?
    <div className="chart"><ResponsiveContainer width="100%" height="100%"><LineChart data={[...selected.history].reverse().filter(c=>c.httpStatus!=null)}>
      <CartesianGrid stroke="var(--grid)" vertical={false}/><XAxis dataKey="checkedAt" tickFormatter={value=>new Date(value).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})} tick={{fill:'var(--muted)',fontSize:11}} minTickGap={25}/><YAxis unit=" ms" width={62} tick={{fill:'var(--muted)',fontSize:11}}/>
      <Tooltip labelFormatter={value=>time(String(value))} contentStyle={{background:'var(--panel)',borderColor:'var(--border)',color:'var(--text)'}}/><Line dataKey="responseMs" name="Response time (ms)" stroke="var(--chart-primary)" strokeWidth={2} isAnimationActive={false}/></LineChart></ResponsiveContainer></div>:
    <Empty title="Waiting for response measurements">Two HTTP responses are needed to show a trend.</Empty>}</Panel>
   <Panel title="Availability history"><CheckHistory checks={selected.history}/></Panel>
   <Incidents incidents={incidents.filter(i=>i.serviceId===selected.id)}/>
  </>:<>
   <Panel title="Website monitoring" action={services.length?<button className="button primary small" disabled={!token} onClick={()=>start()}>Connect service</button>:undefined}>
    {services.length?<div className="panel-body monitor-grid">{services.map(s=><button className="record monitor-card" key={s.id} onClick={()=>{setNotice('');go('Connected Services?id='+s.id)}}>
     <Globe size={20}/><div><strong>{s.name}</strong><p className="monitor-url">{s.url}</p><small>{percentage(s.successes,s.checks)} observed uptime</small></div><small>{displayStatus(s)}</small>
    </button>)}</div>:<Empty title="Connect your first website"
     action={<button className="button primary" disabled={!token} onClick={()=>start()}>Connect your first service</button>}>
     Monitor a public website and see availability incidents as they happen.
    </Empty>}
   </Panel>
   <Panel title="Infrastructure integrations"><div className="panel-body monitor-grid">{planned.map(([name,Icon,description])=><div className="record monitor-card" key={name}><Icon size={20}/><div><strong>{name}</strong><p>{description}</p></div><span className="micro-label">Planned</span></div>)}</div></Panel>
  </>}
 </>}
 {edit&&<Modal title={edit.id?'Edit service':'Connect service'} close={()=>{if(!busy)setEdit(undefined)}}><form className="monitor-form" onSubmit={submit}>
  <label className="field">Service name<input data-dialog-focus required maxLength={80} value={edit.values.name} onChange={e=>setEdit({...edit,values:{...edit.values,name:e.target.value}})}/></label>
  <label className="field">Website URL<input required type="url" maxLength={1000} placeholder="https://example.com" readOnly={!!edit.id} value={edit.values.url} onChange={e=>setEdit({...edit,values:{...edit.values,url:e.target.value}})}/></label>
  <label className="field">Description (optional)<textarea maxLength={240} value={edit.values.description} onChange={e=>setEdit({...edit,values:{...edit.values,description:e.target.value}})}/></label>
  <details><summary>Monitoring settings</summary><div className="monitor-grid">{numberFields.map(([key,label,min,max])=><label className="field" key={key}>{label}<input type="number" required min={min} max={max} value={edit.values[key]} onChange={e=>setEdit({...edit,values:{...edit.values,[key]:e.target.valueAsNumber}})}/></label>)}</div></details>
  {formError&&<p role="alert" className="red">{formError}</p>}
  <div className="actions end"><button type="button" className="button secondary" disabled={busy} onClick={()=>setEdit(undefined)}>Cancel</button><button className="button primary" disabled={busy} type="submit">{busy?'Checking…':edit.id?'Save settings':'Connect service'}</button></div>
 </form></Modal>}
 {remove&&<Modal title="Remove service" close={()=>setRemove(undefined)}><p>Remove {remove.name} and its monitoring history?</p><div className="actions end"><button data-dialog-focus className="button secondary" disabled={busy} onClick={()=>setRemove(undefined)}>Cancel</button><button className="button secondary danger" disabled={busy} onClick={()=>void act(remove,'remove')}>Remove service</button></div></Modal>}
 </>
}
