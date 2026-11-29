import {useState} from 'react'
import {Activity,ArrowDownRight,ArrowUpRight,Bot,ChevronDown,ChevronRight,CircleAlert,Clock3,GitBranch,Radio,ShieldCheck,TriangleAlert,Zap} from 'lucide-react'
import {Badge,Chart,Empty,Panel,serviceIcons,Stat,Timeline} from './ui'
import {date,metricValue,type Snapshot} from './model'

export function Overview({state,go,open}:{state:Snapshot,go:(page:string)=>void,open:(id:string)=>void}){
 const [range,setRange]=useState(60)
 const [tab,setTab]=useState('Services')
 const {incidents,services,baseline,memory}=state
 const active=incidents.filter(i=>['investigating','awaiting_approval','remediating'].includes(i.status))
 const latest=incidents[0]
 const metricIncident=incidents.find(i=>services.find(s=>s.name===i.service)?.status!=='Operational')||latest
 const live=metricIncident?.current||baseline
 const resolved=incidents.filter(i=>i.status==='resolved')
 const down=services.filter(s=>s.status!=='Operational')
 const nodes=active.flatMap(i=>i.nodes.filter(n=>n.status==='running'))
 const approval=incidents.filter(i=>i.status==='awaiting_approval').length
 const mttd=incidents.length?(incidents.reduce((sum,i)=>sum+i.detectedAfterMs,0)/incidents.length/1000).toFixed(1)+' s':'—'
 const mttr=resolved.length?Math.round(resolved.reduce((sum,i)=>sum+(Date.parse(i.closedAt||i.createdAt)-Date.parse(i.createdAt)),0)/resolved.length/1000)+' s':'—'
 return <>
  <div className={'health-banner '+(down.length?'health-warning':'')}><div className="health-left"><div className="health-icon">{down.length?<TriangleAlert size={23}/>:<ShieldCheck size={23}/>}</div><div><strong>{down.length?'Service disruption detected':'All systems operational'}</strong><p>{down.length?`${down.length} of ${services.length} services require attention.`:'All monitored services are reporting healthy metrics.'}</p></div></div><div className="health-right"><span className="inline"><i className="status-dot"/>{down.length?'Monitoring incident':'Live monitoring'}</span><span className="health-divider"/><button className="text-button" onClick={()=>go('Observability')}>View telemetry <ChevronRight size={15}/></button></div></div>
  <div className="stat-grid">
   <Stat label="Active incidents" value={String(active.length).padStart(2,'0')} small={`${active.filter(i=>i.severity==='CRITICAL').length} critical`} icon={CircleAlert} tone={active.length?'amber':'green'} variant={3}/>
   <Stat label="Resolved incidents" value={String(resolved.length+memory.filter(i=>i.seeded&&i.outcome==='resolved').length).padStart(2,'0')} small={resolved.length?`+${resolved.length} this session`:'Synthetic history'} icon={ShieldCheck} tone="green" variant={7}/>
   <Stat label="Pending approvals" value={String(approval).padStart(2,'0')} small={approval?'Operator decision needed':'No action required'} icon={Clock3} tone="amber" variant={12}/>
   <Stat label="Active agents" value={<>{String(new Set(nodes.map(n=>n.agent)).size).padStart(2,'0')} <span>/ 06</span></>} small={nodes.length?'Executing workflow':'Ready to investigate'} icon={Bot} tone="lime" variant={17}/>
  </div>
  <div className="overview-grid">
   <Panel title="Traffic & performance" className="traffic-panel" action={<label className="select-wrap"><select aria-label="Chart time range" value={range} onChange={e=>setRange(Number(e.target.value))}><option value={15}>Last 15 min</option><option value={60}>Last 60 min</option><option value={360}>Last 6 hours</option><option value={1440}>Last 24 hours</option></select><ChevronDown size={14}/></label>}>
    <div className="traffic-summary"><div><small>Requests / sec</small><strong>{live.requests.toLocaleString()}</strong><span className={live.requests<baseline.requests?'amber':'green'}>{live.requests<baseline.requests?<ArrowDownRight size={14}/>:<ArrowUpRight size={14}/>} Baseline {baseline.requests.toLocaleString()}</span></div><div><small>Error rate</small><strong>{live.error.toFixed(1)}<sup>%</sup></strong><span className={live.error>baseline.error?'amber':'green'}>{live.error>baseline.error?<ArrowUpRight size={14}/>:<ArrowDownRight size={14}/>} Baseline {baseline.error}%</span></div><div><small>P95 latency</small><strong>{live.p95.toLocaleString()}<sup>ms</sup></strong><span className={live.p95>baseline.p95?'amber':'green'}>{live.p95>baseline.p95?<ArrowUpRight size={14}/>:<ArrowDownRight size={14}/>} Baseline {baseline.p95} ms</span></div></div>
    <Chart metrics={live} baseline={baseline} incident={metricIncident} secondary range={range}/>
    <div className="chart-foot"><span><i/>Request throughput</span><span><i/>Error rate</span><small>ENV / SYNTHETIC</small></div>
   </Panel>
   <Panel title="Service health" className="service-panel" action={<span className="micro-label">{services.length-down.length}/{services.length} healthy</span>}>
    <div className="service-list">{services.map((s,index)=>{const Icon=serviceIcons[index];return <button key={s.name} onClick={()=>go('Observability?service='+s.name)} className="service-row"><span className="service-icon"><Icon size={15}/></span><span><strong>{s.name}</strong><small>{s.metrics.p95.toLocaleString()} ms p95</small></span><Badge value={s.status}/></button>})}</div>
    <button className="service-footer" onClick={()=>setTab(tab==='Services'?'Dependencies':'Services')}><GitBranch size={15}/>{tab==='Services'?'View dependency topology':'Hide dependency topology'}<ChevronRight size={14}/></button>
    {tab==='Dependencies'&&<div className="dependency"><strong>checkout-api</strong><ul>{services.slice(1).map(s=><li key={s.name}><button onClick={()=>go('Observability?service='+s.name)}>{s.name}</button></li>)}</ul></div>}
   </Panel>
  </div>
  <div className="overview-grid lower-grid">
   <Panel title="Recent incidents" action={<button className="text-button" onClick={()=>go('Incidents')}>View all <ChevronRight size={15}/></button>}>
    <div className="table-wrap"><table><thead><tr><th>Incident</th><th>Severity</th><th>Status</th><th>Detected</th></tr></thead><tbody>
    {incidents.slice(0,5).map(i=><tr key={i.id}><td><button className="table-link" onClick={()=>open(i.id)}>{i.title}<small>{i.id} · {i.service}</small></button></td><td><Badge value={i.severity}/></td><td><Badge value={i.status}/></td><td className="muted">{date(i.createdAt)}</td></tr>)}
    {!incidents.length&&memory.filter(i=>i.seeded).slice(0,3).map(i=><tr key={i.id}><td><button className="table-link" onClick={()=>go('Incident Memory?search='+i.id)}>{i.title}<small>{i.id} · {i.service}</small></button></td><td><Badge value={i.severity}/></td><td><Badge value={i.outcome}/></td><td className="muted">Synthetic history</td></tr>)}
    </tbody></table></div>
   </Panel>
   <Panel title="Live agent activity" action={<span className="micro-label"><i className="status-dot"/> Live</span>}>
    {latest?<Timeline events={latest.timeline.slice(-5)} compact/>:<Empty title="Agents on standby">Start a simulation to follow agent activity here.</Empty>}
    <button className="service-footer" onClick={()=>go('Live Agent Workflow')}><Radio size={15}/>Open live workflow<ChevronRight size={14}/></button>
   </Panel>
  </div>
  <div className="stat-grid secondary-stats">
   <Stat label="Mean time to detect" value={mttd} small="Current session" icon={Zap}/>
   <Stat label="Mean time to resolve" value={mttr} small="Resolved in this session" icon={Clock3}/>
   <Stat label="Service uptime" value={(services.reduce((sum,service)=>sum+service.uptime,0)/services.length).toFixed(2)+'%'} small="Last hour · synthetic" icon={ShieldCheck}/>
   <Stat label="Compute utilization" value={metricValue('cpu',live.cpu)} small={metricValue('memory',live.memory)+' memory used'} icon={Activity}/>
  </div>
 </>
}
