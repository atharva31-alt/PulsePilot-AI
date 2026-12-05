import {useEffect,useId,useRef,useState,type ReactNode} from 'react'
import {Activity,ArrowDown,ArrowUp,Check,CircleAlert,Clock3,Database,Layers3,Radio,Server,X} from 'lucide-react'
import {Area,AreaChart,CartesianGrid,ReferenceLine,ResponsiveContainer,Tooltip,XAxis,YAxis} from 'recharts'
import {clock,format,metricName,metricValue,type Incident,type Metrics,type Timing} from './model'

export function Badge({value}:{value:string}){
 const tones:Record<string,string>={Operational:'green',resolved:'green',completed:'green',success:'green',Passed:'green',CRITICAL:'red',Critical:'red',escalated:'red',failed:'red',ERROR:'red',HIGH:'amber',Degraded:'amber',WARN:'amber',awaiting_approval:'amber',waiting:'amber',rejected:'amber',rolled_back:'amber',timed_out:'amber',running:'lime',investigating:'lime',remediating:'lime'}
 return <span className={'badge '+(tones[value]||'neutral')}><i/>{format(value)}</span>
}
export function Panel({title,action,children,className=''}:{title:string,action?:ReactNode,children:ReactNode,className?:string}){
 return <section className={'panel '+className}><div className="panel-head"><h2>{title}</h2>{action}</div>{children}</section>
}
export function Empty({title,children,action}:{title:string,children?:ReactNode,action?:ReactNode}){
 return <div className="empty"><Radio size={24} aria-hidden="true"/><strong>{title}</strong>{children&&<div className="empty-description">{children}</div>}{action&&<div className="empty-action">{action}</div>}</div>
}
export function Modal({title,children,close}:{title:string,children:ReactNode,close:()=>void}){
 const ref=useRef<HTMLDialogElement>(null)
 const id=useId()
 useEffect(()=>{
  const dialog=ref.current
  const opener=document.activeElement
  dialog?.showModal()
  const initial=dialog?.querySelector<HTMLElement>('[data-dialog-focus]')
  initial?.focus()
  return ()=>{
   dialog?.close()
   if(opener instanceof HTMLElement&&opener.isConnected&&document.activeElement===document.body)opener.focus()
  }
 },[])
 return <dialog ref={ref} aria-labelledby={id} onCancel={e=>{e.preventDefault();close()}} onClick={e=>{if(e.target===e.currentTarget)close()}}><div className="modal-body"><header><h2 id={id}>{title}</h2><button aria-label="Close" className="icon-button" onClick={close}><X size={19}/></button></header>{children}</div></dialog>
}
export function Timeline({events,empty='Waiting for the first incident',compact=false}:{events:Timing[],empty?:string,compact?:boolean}){
 if(!events.length)return <Empty title={empty}>Run a scenario to see timestamped agent activity.</Empty>
 return <div className={'timeline '+(compact?'compact':'')}>{[...events].reverse().map(e=><div className="event" key={e.id}><span className={'event-mark '+e.level}>{e.level==='success'?<Check size={13}/>:e.level==='critical'?<CircleAlert size={13}/>:<Activity size={13}/>}</span><div><strong>{e.message}</strong><small>{clock(e.time)}</small></div></div>)}</div>
}
const offsets=[0,-.12,-.08,-.14,.12,.04,.24,.14,.58,.41,.53,.3,.65,.79,.51,.8,.55,.72,.58,.68,.42,.37,.45,.3,.57,.4,.69,.55,.86,.61,.89,.78,.98,.68,.79,.63,1,.82,.96,.88]
export function Chart({metrics,baseline,incident,metric='requests',secondary=false,range=60,compare=false,compact=false}:{metrics:Metrics,baseline:Metrics,incident?:Incident,metric?:keyof Metrics,secondary?:boolean,range?:number,compare?:boolean,compact?:boolean}){
 const id=useId().replaceAll(':','')
 const end=Date.now()
 const start=end-range*60000
 const alert=incident?Date.parse(incident.createdAt):Infinity
 const deployment=incident?Date.parse(incident.evidence.configuration.deployedAt):Infinity
 const restored=incident?.restoredAt?Date.parse(incident.restoredAt):Infinity
 const timeline=[...offsets.map((_,index)=>start+index*(end-start)/(offsets.length-1)),...[deployment,alert,restored].filter(time=>time>=start&&time<=end)]
 const points=[...new Set(timeline)].sort((a,b)=>a-b).map((time,index,all)=>{
  const offset=offsets[index%offsets.length]
  const wave=offsets[(index*3+7)%offsets.length]
  const isImpact=incident&&time>=alert&&time<restored
  const healthy=baseline[metric]*(metric==='requests'?(.61+offset*.31):(.76+offset*.24))
  const value=isImpact?incident.evidence.metrics.incident[metric]:time>=restored?baseline[metric]:healthy
  const syntheticErrors=baseline.error*(.35+wave*.46)+(index===12?.55:index===22?.37:index===33?.43:0)
  const error=isImpact?incident.evidence.metrics.incident.error:time>=restored?baseline.error:syntheticErrors
  const last=index===all.length-1
  return {time,value:Number((last?metrics[metric]:value).toFixed(2)),error:Number((last?metrics.error:error).toFixed(2)),baseline:baseline[metric],incident:incident?.evidence.metrics.incident[metric]}
 })
 const stroke=metric==='error'?'var(--chart-error-primary)':'var(--chart-primary)'
 return <div className={'chart '+(compact?'chart-compact':'')}><ResponsiveContainer width="100%" height="100%"><AreaChart data={points} margin={{top:12,right:secondary?1:12,left:0,bottom:2}}>
  <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={stroke} stopOpacity={.27}/><stop offset="100%" stopColor={stroke} stopOpacity={.015}/></linearGradient></defs>
  <CartesianGrid stroke="var(--grid)" strokeDasharray="3 4" vertical={false}/>
  <XAxis dataKey="time" type="number" domain={[start,end]} tickFormatter={value=>new Date(value).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',hour12:false})} tickCount={6} tick={{fill:'var(--muted)',fontSize:11}} tickLine={false} axisLine={false} tickMargin={11} minTickGap={18}/>
  <YAxis yAxisId="primary" width={43} tick={{fill:'var(--muted)',fontSize:11}} tickLine={false} axisLine={false} tickFormatter={n=>n>=1000?(n/1000).toFixed(1)+'k':String(n)} />
  {secondary&&<YAxis yAxisId="secondary" orientation="right" width={36} tick={{fill:'var(--muted)',fontSize:11}} tickLine={false} axisLine={false} tickFormatter={n=>n+'%'} domain={[0,Math.max(1.2,metrics.error*1.22)]}/>}
  <Tooltip labelFormatter={value=>clock(new Date(Number(value)).toISOString())} contentStyle={{background:'var(--raised)',border:'1px solid var(--border)',borderRadius:9,color:'var(--text)',fontSize:12}} labelStyle={{color:'var(--muted)'}} formatter={(n,name)=>[metricValue(name==='Error rate'?'error':metric,Number(n)),name]}/>
  {compare&&deployment>=start&&deployment<=end&&<ReferenceLine yAxisId="primary" x={deployment} stroke="var(--chart-baseline)" strokeDasharray="4 4" label={{value:'Deploy',position:'insideTopLeft',fill:'var(--muted)',fontSize:10}}/>}
  {compare&&alert>=start&&alert<=end&&<ReferenceLine yAxisId="primary" x={alert} stroke="var(--chart-incident)" strokeDasharray="4 4"/>}
  <Area yAxisId="primary" type="monotone" dataKey="value" name={metricName(metric)} stroke={stroke} strokeWidth={2} fill={'url(#'+id+')'} isAnimationActive={false}/>
  {secondary&&<Area yAxisId="secondary" type="monotone" dataKey="error" name="Error rate" stroke="var(--chart-error)" strokeWidth={1.5} fill="none" isAnimationActive={false}/>}
  {compare&&<Area yAxisId="primary" dataKey="baseline" name="Baseline" stroke="var(--chart-baseline)" strokeDasharray="5 4" fill="none" isAnimationActive={false}/>}
  {compare&&incident&&<Area yAxisId="primary" dataKey="incident" name="Incident level" stroke="var(--chart-incident)" strokeDasharray="5 4" fill="none" isAnimationActive={false}/>}
 </AreaChart></ResponsiveContainer></div>
}
export function Spark({tone='green',variant=0}:{tone?:string,variant?:number}){
 const points=Array.from({length:17},(_,i)=>`${i*4+1},${20-offsets[(i*2+variant)%offsets.length]*12-Math.sin(i*1.7+variant)*3}`).join(' ')
 return <svg className={'spark '+tone} viewBox="0 0 67 24" aria-hidden="true"><polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round"/></svg>
}
export function Stat({label,value,small,icon:Icon,tone='green',trend,variant=0}:{label:string,value:ReactNode,small:string,icon:typeof Activity,tone?:string,trend?:'up'|'down',variant?:number}){
 return <article className="stat panel"><div className="stat-top"><span><Icon size={16}/>{label}</span></div><strong>{value}</strong><div className="stat-bottom"><span className={trend?tone:'muted'}>{trend==='up'?<ArrowUp size={12}/>:trend==='down'?<ArrowDown size={12}/>:null}{small}</span><Spark tone={tone} variant={variant}/></div></article>
}
export const serviceIcons=[Layers3,Server,Activity,Database,Layers3,Radio]
export function Countdown({deadline}:{deadline:number}){
 const [now,setNow]=useState(Date.now)
 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return ()=>clearInterval(timer)},[])
 const remaining=Math.max(0,Math.ceil((deadline-now)/1000))
 return <span className="inline muted countdown"><Clock3 size={15}/>{Math.floor(remaining/60)}:{String(remaining%60).padStart(2,'0')} remaining</span>
}
